// ボードからの書き込み。kyoudou コマンドと同じ書き込み方をする。
//   リーダーの操作（判断・マージ）: kyoudou decide / merge と同じ
//   作業カードを出す・知らせる: kyoudou card new / notice と同じ
//   会議メモ（記録する・直す・やることを作業カードにする）: kyoudou meeting と同じ
// 書き込みはすべて、ログインした本人の権限で行う。

import { L, PROFILE_MARK, PROFILE_ISSUE_MARK } from './board-data.js';
import { GitHubError } from './github.js';

export class ActionError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'ActionError';
    this.status = status;
  }
}

const DECISION_LABELS = [L.wait, L.adopt, L.hold, L.decline, L.combined];

// ラベルの色と説明。kyoudou の ensure_labels と同じ
const LABEL_DEFS = {
  [L.card]: ['0E8A16', '共同作業キットの作業カード'],
  [L.wait]: ['FBCA04', 'リーダーの判断待ち'],
  [L.adopt]: ['1D76DB', 'リーダーが採用した案'],
  [L.hold]: ['C5DEF5', 'いったん保留'],
  [L.decline]: ['BFBFBF', '今回は見送り'],
  [L.combined]: ['D4C5F9', 'ほかのカードに統合'],
  [L.meeting]: ['5B2D8E', '会議メモ（共同作業キット）'],
  [L.board]: ['7C4CC0', '共同作業ボードの設定（メンバーの表示など）'],
};

export const ACTS = {
  adopt: { label: L.adopt, head: () => '採用', done: (n) => `🧭 作業カード #${n} を採用しました。` },
  hold: { label: L.hold, head: () => '保留', done: (n) => `🧭 作業カード #${n} を保留にしました。` },
  decline: { label: L.decline, head: () => '見送り', done: (n) => `🧭 作業カード #${n} を見送りにしました（カードは閉じました）。` },
  combine: { label: L.combined, head: (into) => `#${into} に統合`, done: (n, into) => `🧭 作業カード #${n} を #${into} に統合しました（#${n} は閉じました）。` },
};

// kyoudou の check_secret_text と同じ決まり
const SECRET_RE = /(ghp_|gho_|ghs_|ghu_|github_pat_)[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|xox[abpr]-[A-Za-z0-9-]{10,}/;
export function looksSecret(text) {
  return SECRET_RE.test(String(text || ''));
}

// GitHub に書き込む文では、人の名前は `@名前` の形（コード）で書く。素の @ は GitHub の呼びかけになり、その人が購読扱いになってメールが届くため
// （ボードと AI は、この形でも同じ名前として読む）
export function decisionComment(act, into, reason, login) {
  let s = `<!-- kyoudou:decision ${act}${act === 'combine' ? ' ' + into : ''} -->\n#### 🧭 リーダーの判断: ${ACTS[act].head(into)}\n\n`;
  if (reason) s += reason + '\n';
  return s + `\n<sub>判断: \`@${login}\`（共同作業ボードから）</sub>\n`;
}

export function combineFromComment(from, reason, login) {
  let s = `<!-- kyoudou:decision combine-from ${from} -->\n#### 🧭 リーダーの判断: #${from} の案をこのカードに統合\n\n`;
  if (reason) s += reason + '\n';
  return s + `\n<sub>判断: \`@${login}\`（共同作業ボードから）</sub>\n`;
}

const LOGIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const isDate = (v) => DATE_RE.test(String(v || '')) && !Number.isNaN(Date.parse(String(v) + 'T00:00:00Z'));

// 2026-12-16 → 2026年12月16日（水）
export function jpDate(d) {
  const [y, m, dd] = String(d).split('-').map(Number);
  const w = '日月火水木金土'[new Date(Date.UTC(y, m - 1, dd)).getUTCDay()];
  return `${y}年${m}月${dd}日（${w}）`;
}

function toNum(v) {
  const n = Number(String(v == null ? '' : v).replace(/^#/, ''));
  return Number.isInteger(n) && n > 0 ? n : 0;
}

function repoPath(owner, name) {
  return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
}

async function getCard(client, repo, n) {
  let issue;
  try {
    issue = await client.rest('GET', `${repo}/issues/${n}`);
  } catch (e) {
    if (e instanceof GitHubError && (e.status === 404 || e.status === 410)) throw new ActionError(404, `作業カード #${n} が見つかりません。`);
    throw e;
  }
  if (issue.pull_request) throw new ActionError(400, `#${n} はプルリクエストで、作業カードではありません。`);
  if (!(issue.labels || []).some((l) => (l && l.name) === L.card)) {
    throw new ActionError(400, `#${n} は作業カードではありません（ラベル「${L.card}」が付いていません）。`);
  }
  return issue;
}

async function ensureLabel(client, repo, name) {
  try {
    await client.rest('GET', `${repo}/labels/${encodeURIComponent(name)}`);
    return;
  } catch (e) {
    if (!(e instanceof GitHubError) || e.status !== 404) throw e;
  }
  const [color, description] = LABEL_DEFS[name];
  try {
    await client.rest('POST', `${repo}/labels`, { name, color, description });
  } catch (e) {
    if (!(e instanceof GitHubError) || e.status !== 422) throw e; // 422 = ほかの人が同時に作った
  }
}

export async function decide(client, { owner, name, number, act, into, reason, login }) {
  if (!ACTS[act]) throw new ActionError(400, '判断は 採用・保留・見送り・統合 のどれかです。');
  const n = toNum(number);
  if (!n) throw new ActionError(400, '作業カードの番号が正しくありません。');
  let target = null;
  if (act === 'combine') {
    target = toNum(into);
    if (!target) throw new ActionError(400, '統合先の作業カードを選んでください。');
    if (target === n) throw new ActionError(400, '同じカードには統合できません。');
  }
  const text = String(reason || '').replace(/\r\n?/g, '\n').trim();
  if (text.length > 5000) throw new ActionError(400, '理由が長すぎます（5000文字まで）。');
  if (looksSecret(text)) {
    throw new ActionError(400, '文章の中に、APIキーや鍵のような秘密情報が含まれているようです。取り除いてから、もう一度実行してください。');
  }

  const repo = repoPath(owner, name);
  const issue = await getCard(client, repo, n);
  if (target) await getCard(client, repo, target);

  // 判断のラベルを付け替える（判断系のほかのラベルは外す）
  const label = ACTS[act].label;
  await ensureLabel(client, repo, label);
  const current = (issue.labels || []).map((l) => l.name);
  const next = current.filter((l) => !DECISION_LABELS.includes(l));
  next.push(label);
  await client.rest('PUT', `${repo}/issues/${n}/labels`, { labels: next });

  await client.rest('POST', `${repo}/issues/${n}/comments`, { body: decisionComment(act, target, text, login) });

  const isOpen = issue.state === 'open';
  if ((act === 'adopt' || act === 'hold') && !isOpen) {
    await client.rest('PATCH', `${repo}/issues/${n}`, { state: 'open' });
  }
  if ((act === 'decline' || act === 'combine') && isOpen) {
    await client.rest('PATCH', `${repo}/issues/${n}`, { state: 'closed', state_reason: 'not_planned' });
  }
  if (act === 'combine') {
    await client.rest('POST', `${repo}/issues/${target}/comments`, { body: combineFromComment(n, text, login) });
  }
  return { message: ACTS[act].done(n, target) };
}

// ---------------------------------------------------------------------
// 作業カードを出す（kyoudou card new と同じ形の本文にする）
// ---------------------------------------------------------------------

// "a, b、c" → "a | b | c"（kyoudou の norm_list と同じ）。HTML コメントを壊す文字列は取り除く
export function normList(s) {
  return String(s || '')
    .replace(/<!--|-->/g, '')
    .replace(/[、，|]/g, ',')
    .replace(/　/g, ' ')
    .replace(/[\r\n]/g, '')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean)
    .join(' | ');
}
const listHuman = (s) => (s ? s.split(' | ').join('、') : '（未記入）');
const listCode = (s) => (s ? '`' + s.split(' | ').join('`, `') + '`' : '（未記入）');

function cleanText(s) {
  return String(s || '').replace(/\r\n?/g, '\n').replace(/<!--|-->/g, '').trim();
}

// 完成の目安: 1 行に 1 つ。チェック項目（- [ ]）にそろえる
function checklist(s) {
  return cleanText(s).split('\n').map((l) => l.trim()).filter(Boolean)
    .map((l) => (/^[-*]\s+\[[ xX]\]\s+/.test(l) ? l : '- [ ] ' + l.replace(/^[-*・]\s*/, '')))
    .join('\n');
}

// fromMeeting: 同じリポジトリの会議メモなら番号、ほかのリポジトリの会議メモなら "owner/name#番号"
export function buildCardBody({ want, why, done, areas, files, login, due = '', fromMeeting = 0 }) {
  const a = normList(areas);
  const f = normList(files);
  let s = `<!-- kyoudou:card v1 -->\n<!-- kyoudou:areas ${a} -->\n<!-- kyoudou:files ${f} -->\n`;
  if (isDate(due)) s += `<!-- kyoudou:due ${due} -->\n`;
  const fm = REPO_REF_RE.test(String(fromMeeting)) ? String(fromMeeting) : toNum(fromMeeting);
  if (fm) s += `<!-- kyoudou:from-meeting ${fm} -->\n`;
  s += '\n';
  s += `### やりたいこと\n${cleanText(want)}\n`;
  if (cleanText(why)) s += `\n### 理由・背景\n${cleanText(why)}\n`;
  if (checklist(done)) s += `\n### 完成の目安\n${checklist(done)}\n`;
  if (isDate(due)) s += `\n### 期限\n${jpDate(due)}\n`;
  s += '\n<!-- kyoudou:scope -->\n### 作業範囲\n';
  s += `- 画面・機能: ${listHuman(a)}\n`;
  s += `- ファイル（予定）: ${listCode(f)}\n`;
  s += `\n---\n<sub>🌐 共同作業ボード（Web）から \`@${login}\` が出したカードです</sub>\n`;
  return s;
}

// 作業カード（Issue）を作る。書き込み権限がない人が出すと GitHub はラベルを黙って外すので、付け直してみる
// stage: 段階のラベル（ふつうは「採用待ち」。会議に参加したリーダーがカードにする場合は「採用」）
async function postCard(client, repo, { title, body, assignees, stage = L.wait }) {
  await ensureLabel(client, repo, L.card);
  await ensureLabel(client, repo, stage);
  const issue = await client.rest('POST', `${repo}/issues`, { title, body, labels: [L.card, stage], assignees });
  let note = '';
  let labels = (issue.labels || []).map((l) => l?.name);
  if (!labels.includes(L.card) || !labels.includes(stage)) {
    try {
      const applied = await client.rest('POST', `${repo}/issues/${issue.number}/labels`, { labels: [L.card, stage] });
      labels = applied.map((l) => l?.name);
    } catch {
      // カード自体は作成済みなので、付与できなかったラベルだけを案内する。
    }
    const missing = [L.card, stage].filter((label) => !labels.includes(label));
    if (missing.length) note = `ラベル「${missing.join('」「')}」を付けられませんでした。リーダーに #${issue.number} へのラベル付けを頼んでください。`;
  }
  return { issue, note, stageApplied: labels.includes(L.card) && labels.includes(stage) };
}

function attendedMeeting(meetingBody, login) {
  const m = /<!-- kyoudou:attendees ([^\n]*?) -->/.exec(String(meetingBody || ''));
  return !!login && (m?.[1] || '').split('|').some((name) => name.trim().toLowerCase() === login.toLowerCase());
}

export async function createCard(client, { owner, name, title, want, why, done, areas, files, due, login }) {
  const t = String(title || '').replace(/[\r\n]+/g, ' ').trim();
  if (!t) throw new ActionError(400, '題名（やりたいことを一言で）を書いてください。');
  if (t.length > 200) throw new ActionError(400, '題名が長すぎます（200 文字まで）。');
  if (!cleanText(want)) throw new ActionError(400, '「やりたいこと」を書いてください。');
  if (due && !isDate(due)) throw new ActionError(400, '期限の日付が正しくありません。');
  for (const [label, v, max] of [['やりたいこと', want, 5000], ['理由・背景', why, 5000], ['完成の目安', done, 5000], ['触る画面・機能', areas, 500], ['触るファイル', files, 1000]]) {
    if (String(v || '').length > max) throw new ActionError(400, `「${label}」が長すぎます（${max} 文字まで）。`);
  }
  if ([t, want, why, done, areas, files].some(looksSecret)) {
    throw new ActionError(400, '文章の中に、APIキーや鍵のような秘密情報が含まれているようです。取り除いてから、もう一度出してください。');
  }
  const repo = repoPath(owner, name);
  const { issue, note } = await postCard(client, repo, {
    title: t,
    body: buildCardBody({ want, why, done, areas, files, login, due }),
    assignees: [login],
  });
  return {
    number: issue.number,
    message: `✅ 作業カード #${issue.number}「${t}」を出しました。リーダーが採用するかを決めます（いまは「採用待ち」）。` + (note ? ' ' + note : ''),
  };
}

// ---------------------------------------------------------------------
// 担当者（と、その AI）に知らせる（kyoudou notice と同じ形）
// 相手の AI は、お知らせ箱（kyoudou inbox）でこれを受け取る
// ---------------------------------------------------------------------
export function noticeBody({ from, owner, number, about, message, via = '共同作業ボード（Web）' }) {
  let s = `<!-- kyoudou:notice -->\n#### 📣 \`@${from}\` からのお知らせ\n\n`;
  if (about && about !== number) s += `関係する作業カード: #${about}\n\n`;
  s += cleanText(message) + '\n\n';
  s += owner && owner.toLowerCase() !== String(from).toLowerCase()
    // あて先は `@名前` の形で書く（GitHub のメールにしない。AI とボードには、この名前で届く）
    ? `<sub>あて先: \`@${owner}\`（作業カード #${number} の担当） ・ 送り元: ${via}</sub>\n`
    : `<sub>送り元: ${via}</sub>\n`;
  return s;
}

export async function sendNotice(client, { owner, name, targets, about, message, login }) {
  const list = [...new Set((Array.isArray(targets) ? targets : [targets]).map(toNum).filter(Boolean))];
  if (!list.length) throw new ActionError(400, '知らせる作業カードを選んでください。');
  if (list.length > 5) throw new ActionError(400, '一度に知らせられるのは 5 枚までです。');
  const text = cleanText(message);
  if (!text) throw new ActionError(400, '知らせる内容を書いてください。');
  if (text.length > 2000) throw new ActionError(400, '知らせる内容が長すぎます（2000 文字まで）。');
  if (looksSecret(text)) throw new ActionError(400, '文章の中に、APIキーや鍵のような秘密情報が含まれているようです。取り除いてから、もう一度送ってください。');
  const ab = toNum(about) || null;
  const repo = repoPath(owner, name);
  const cards = [];
  for (const n of list) cards.push(await getCard(client, repo, n)); // 全部そろっているか、先に確かめる
  const sent = [];
  for (const issue of cards) {
    const to = (issue.assignees && issue.assignees[0] && issue.assignees[0].login) || (issue.user && issue.user.login) || '';
    await client.rest('POST', `${repo}/issues/${issue.number}/comments`, {
      body: noticeBody({ from: login, owner: to, number: issue.number, about: ab, message: text }),
    });
    sent.push(to && to.toLowerCase() !== String(login).toLowerCase() ? `#${issue.number}（@${to}）` : `#${issue.number}`);
  }
  return { message: `📣 ${sent.join('、')} に知らせました。相手が AI と作業中なら、AI にも届きます。` };
}

const Q_MERGE = `query($owner: String!, $name: String!, $n: Int!, $head: String!) {
  repository(owner: $owner, name: $name) {
    issue(number: $n) { state labels(first: 30) { nodes { name } } }
    pullRequests(headRefName: $head, states: OPEN, first: 5) { nodes { number title mergeable isDraft } }
  }
}`;

const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function merge(client, { owner, name, number, mainBranch = 'main' }, { sleep = defaultSleep, tries = 6 } = {}) {
  const n = toNum(number);
  if (!n) throw new ActionError(400, '作業カードの番号が正しくありません。');
  let pr = null;
  for (let i = 0; i < tries; i++) {
    let d;
    try {
      d = await client.graphql(Q_MERGE, { owner, name, n, head: `card-${n}` });
    } catch (e) {
      if (e instanceof GitHubError && e.status === 404) throw new ActionError(404, `作業カード #${n} が見つかりません。`);
      throw e;
    }
    const r = d.repository;
    if (!r || !r.issue) throw new ActionError(404, `作業カード #${n} が見つかりません。`);
    const open = (r.pullRequests && r.pullRequests.nodes) || [];
    // 下書きのプルリクエストは、まだ作業の途中なのでマージしない（GitHub もマージさせない）
    pr = open.find((p) => !p.isDraft) || null;
    if (!open.length) throw new ActionError(404, `作業カード #${n} のプルリクエストが見つかりません。`);
    if (!((r.issue.labels && r.issue.labels.nodes) || []).some((l) => l.name === L.adopt)) {
      throw new ActionError(409, `作業カード #${n} はまだ採用されていません。先に「採用」してください。`);
    }
    if (!pr) {
      throw new ActionError(409, `プルリクエスト #${open[0].number} は下書きです（まだ作業の途中です）。担当者が下書きを解除すると、マージできます。`);
    }
    if (pr.mergeable !== 'UNKNOWN') break;
    if (i < tries - 1) await sleep(2000);
  }
  if (pr.mergeable === 'CONFLICTING') {
    throw new ActionError(409, `プルリクエスト #${pr.number} は、${mainBranch} とコンフリクトがあります。担当者に「最新を受け取って（sync）、コンフリクトを解消してください」と伝えてください。`);
  }
  try {
    await client.rest('PUT', `${repoPath(owner, name)}/pulls/${pr.number}/merge`, {
      merge_method: 'squash',
      commit_title: `${pr.title} (#${pr.number})`,
      commit_message: `作業カード #${n}`,
    });
  } catch (e) {
    if (e instanceof GitHubError && e.status !== 401) {
      throw new ActionError(409, `マージできませんでした。GitHub の返事: ${e.message}`);
    }
    throw e;
  }
  return {
    message: `🎉 作業カード #${n}（プルリクエスト #${pr.number}）を ${mainBranch} にマージしました。カードは自動で完了になります。`,
    pr: pr.number,
  };
}

// 共同作業キットの整備（更新・設定）のプルリクエストかどうか。kyoudou setup が、ブランチ kyoudou-… から出す
export function isKitBranch(ref) {
  return /^kyoudou-/.test(String(ref || ''));
}

const Q_KIT_PR = `query($owner: String!, $name: String!, $n: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $n) { number title state isDraft headRefName baseRefName mergeable isCrossRepository }
  }
}`;

// 共同作業キットのプルリクエストをマージする（kyoudou merge --kit と同じ）。作業カードがないので、採用の確かめはしない
export async function mergeKit(client, { owner, name, number, mainBranch = 'main' }, { sleep = defaultSleep, tries = 6 } = {}) {
  const n = toNum(number);
  if (!n) throw new ActionError(400, 'プルリクエストの番号が正しくありません。');
  let pr = null;
  for (let i = 0; i < tries; i++) {
    let d;
    try {
      d = await client.graphql(Q_KIT_PR, { owner, name, n });
    } catch (e) {
      if (e instanceof GitHubError && e.status === 404) throw new ActionError(404, `プルリクエスト #${n} が見つかりません。`);
      throw e;
    }
    pr = d.repository && d.repository.pullRequest;
    if (!pr) throw new ActionError(404, `プルリクエスト #${n} が見つかりません。`);
    if (pr.state !== 'OPEN') throw new ActionError(409, `プルリクエスト #${n} は、もう閉じています。`);
    if (!isKitBranch(pr.headRefName) || pr.isCrossRepository || pr.baseRefName !== mainBranch) {
      throw new ActionError(409, `プルリクエスト #${n} は、共同作業キットの整備のもの（ブランチ kyoudou-… から ${mainBranch} へ）ではありません。作業カードのプルリクエストは、カードの画面からマージします。`);
    }
    if (pr.isDraft) throw new ActionError(409, `プルリクエスト #${n} は下書きです。GitHub で下書きを解除してから、マージしてください。`);
    if (pr.mergeable !== 'UNKNOWN') break;
    if (i < tries - 1) await sleep(2000);
  }
  if (pr.mergeable === 'CONFLICTING') {
    throw new ActionError(409, `プルリクエスト #${n} は、${mainBranch} とコンフリクトがあります。リーダーのパソコンの ${mainBranch} で、キットを更新して setup をやり直してください（このプルリクエストは閉じてかまいません）。`);
  }
  try {
    await client.rest('PUT', `${repoPath(owner, name)}/pulls/${n}/merge`, {
      merge_method: 'squash',
      commit_title: `${pr.title} (#${n})`,
      commit_message: '共同作業キット',
    });
  } catch (e) {
    if (e instanceof GitHubError && e.status !== 401) {
      throw new ActionError(409, `マージできませんでした。GitHub の返事: ${e.message}`);
    }
    throw e;
  }
  return {
    message: `🎉 共同作業キットのプルリクエスト #${n} を ${mainBranch} にマージしました。メンバーのパソコンには、次に main の最新の変更を受け取ったとき（新しい作業を始めるときなど）に入ります。`,
    pr: n,
  };
}

// ---------------------------------------------------------------------
// 会議メモ（ラベル「会議メモ」の Issue）。kyoudou meeting と同じ形の本文にする
//   本文の見出し: ### 議題 / ### 話したこと / ### 決まったこと / ### 次までにやること
//   やることの行: - [ ] やること（担当: ユーザー名、期限: 2026-12-20）→ #作業カードの番号
//     会議メモはプロジェクトのリポジトリに共通なので、作業カードをほかのリポジトリに出したときは → owner/name#番号
//   ボード（kit/.kyoudou/board/index.html の parseMeeting）も同じ決まりで読む
// ---------------------------------------------------------------------
const MEETING_SECTIONS = ['議題', '話したこと', '決まったこと', '次までにやること'];

// 1 行の文章にする（改行・HTML コメントを取り除く）
function oneLine(s) {
  return String(s || '').replace(/<!--|-->/g, '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
}
// 自由に書く欄。見出し（#）と区切り線（---）は、本文の区切りとまぎれないように全角にする
function freeText(s) {
  return cleanText(s).replace(/^(\s*)(#+)/gm, (m, sp, h) => sp + '＃'.repeat(h.length)).replace(/^\s*-{3,}\s*$/gm, '－－－');
}

const ACT_CARD_RE = /\s*→\s*(?:([A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}))?#(\d+)\s*$/;
const REPO_REF_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}#\d+$/;

export function parseAct(raw) {
  const x = { text: String(raw || ''), done: false, assignee: '', due: '', card: null, cardRepo: '' };
  let s = String(raw || '');
  let m;
  if ((m = /^\[( |x|X)\]\s+([\s\S]*)$/.exec(s))) { x.done = m[1] !== ' '; s = m[2]; }
  if ((m = ACT_CARD_RE.exec(s))) { x.card = Number(m[2]); x.cardRepo = m[1] || ''; s = s.slice(0, m.index); }
  if ((m = /\s*[（(]([^（）()]*)[）)]\s*$/.exec(s)) && /担当|期限/.test(m[1])) {
    const w = /担当\s*[:：]\s*@?([A-Za-z0-9][A-Za-z0-9-]*)/.exec(m[1]);
    const d = /期限\s*[:：]\s*(\d{4}-\d{2}-\d{2})/.exec(m[1]);
    if (w) x.assignee = w[1];
    if (d) x.due = d[1];
    s = s.slice(0, m.index);
  }
  x.text = s.trim();
  return x;
}

export function actLine(a) {
  const meta = [];
  if (a.assignee) meta.push(`担当: ${a.assignee}`);
  if (a.due) meta.push(`期限: ${a.due}`);
  return `- [${a.done ? 'x' : ' '}] ${a.text}${meta.length ? '（' + meta.join('、') + '）' : ''}${a.card ? ' → ' + (a.cardRepo || '') + '#' + a.card : ''}`;
}

// 「次までにやること」の行を、本文の何行目かと一緒に返す
export function meetingActionLines(body) {
  const lines = String(body || '').replace(/\r/g, '').split('\n');
  const out = [];
  let sec = null;
  lines.forEach((line, idx) => {
    const h = /^#{2,4}\s+(.+?)\s*$/.exec(line);
    if (h) { sec = h[1].trim(); return; }
    if (/^\s*-{3,}\s*$/.test(line)) { sec = null; return; }
    if (sec !== '次までにやること') return;
    const m = /^\s*[-*]\s+(.*)$/.exec(line);
    if (m && m[1].trim() && m[1].trim() !== '（なし）') out.push({ line: idx, act: parseAct(m[1]) });
  });
  return { lines, acts: out };
}

export function buildMeetingBody({ date, attendees = [], agenda, notes, decisions = [], actions = [], login, edited = false, via = '共同作業ボード（Web）' }) {
  let s = `<!-- kyoudou:meeting v1 -->\n<!-- kyoudou:date ${date} -->\n<!-- kyoudou:attendees ${attendees.join(' | ')} -->\n\n`;
  s += `**日付**: ${jpDate(date)} ／ **参加**: ${attendees.length ? attendees.join('、') : '（未記入）'}\n\n`;
  s += `### 議題\n${freeText(agenda) || '（なし）'}\n\n`;
  s += `### 話したこと\n${freeText(notes) || '（なし）'}\n\n`;
  s += `### 決まったこと\n${decisions.length ? decisions.map((d) => '- ' + d).join('\n') : '（なし）'}\n\n`;
  s += `### 次までにやること\n${actions.length ? actions.map(actLine).join('\n') : '（なし）'}\n`;
  s += `\n---\n<sub>📝 会議メモ ・ ${via}${edited ? 'で `@' + login + '` が直しました' : 'から `@' + login + '` が書きました'}</sub>\n`;
  return s;
}

function cleanMeeting(input) {
  const title = oneLine(input.title);
  if (!title) throw new ActionError(400, '会議の名前を書いてください。');
  if (title.length > 120) throw new ActionError(400, '会議の名前が長すぎます（120 文字まで）。');
  const date = String(input.date || '').trim();
  if (!isDate(date)) throw new ActionError(400, '会議の日付が正しくありません。');
  const attendees = [...new Set((Array.isArray(input.attendees) ? input.attendees : []).map((x) => String(x || '').trim().replace(/^@/, '')).filter(Boolean))];
  if (attendees.length > 40) throw new ActionError(400, '参加者が多すぎます（40 人まで）。');
  const badLogin = attendees.find((x) => !LOGIN_RE.test(x));
  if (badLogin) throw new ActionError(400, `参加者「${badLogin}」は GitHub のユーザー名として正しくありません。`);
  const agenda = String(input.agenda || '');
  const notes = String(input.notes || '');
  if (agenda.length > 5000) throw new ActionError(400, '「議題」が長すぎます（5000 文字まで）。');
  if (notes.length > 20000) throw new ActionError(400, '「話したこと」が長すぎます（20000 文字まで）。');
  const decisions = (Array.isArray(input.decisions) ? input.decisions : []).map(oneLine).filter(Boolean);
  if (decisions.length > 50) throw new ActionError(400, '「決まったこと」が多すぎます（50 件まで）。');
  if (decisions.some((d) => d.length > 300)) throw new ActionError(400, '「決まったこと」の 1 件が長すぎます（300 文字まで）。');
  const actions = (Array.isArray(input.actions) ? input.actions : []).map((a) => {
    a = a || {};
    const text = oneLine(a.text).replace(ACT_CARD_RE, '');
    const assignee = String(a.assignee || '').trim().replace(/^@/, '');
    const due = String(a.due || '').trim();
    if (assignee && !LOGIN_RE.test(assignee)) throw new ActionError(400, `担当「${assignee}」は GitHub のユーザー名として正しくありません。`);
    if (due && !isDate(due)) throw new ActionError(400, `「${text}」の期限の日付が正しくありません。`);
    const card = toNum(a.card) || null;
    const cardRepo = card && /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/.test(String(a.cardRepo || '')) ? String(a.cardRepo) : '';
    return { text, assignee, due, card, cardRepo, done: !!a.done };
  }).filter((a) => a.text);
  if (actions.length > 50) throw new ActionError(400, '「次までにやること」が多すぎます（50 件まで）。');
  if (actions.some((a) => a.text.length > 200)) throw new ActionError(400, '「次までにやること」の 1 件が長すぎます（200 文字まで）。');
  if ([title, agenda, notes, ...decisions, ...actions.map((a) => a.text)].some(looksSecret)) {
    throw new ActionError(400, '文章の中に、APIキーや鍵のような秘密情報が含まれているようです。取り除いてから、もう一度保存してください。');
  }
  return { title, date, attendees, agenda, notes, decisions, actions };
}

async function getMeeting(client, repo, n) {
  let issue;
  try {
    issue = await client.rest('GET', `${repo}/issues/${n}`);
  } catch (e) {
    if (e instanceof GitHubError && (e.status === 404 || e.status === 410)) throw new ActionError(404, `会議メモ #${n} が見つかりません。`);
    throw e;
  }
  if (issue.pull_request || !(issue.labels || []).some((l) => (l && l.name) === L.meeting)) {
    throw new ActionError(400, `#${n} は会議メモではありません（ラベル「${L.meeting}」が付いていません）。`);
  }
  return issue;
}

// 会議メモを記録する（number なし）・直す（number あり）。base は読み込んだときの更新日時で、ほかの人が先に更新していたら、処理を中断する
export async function saveMeeting(client, { owner, name, login, number, base, ...input }) {
  const m = cleanMeeting(input);
  const repo = repoPath(owner, name);
  const n = toNum(number);
  if (n) {
    const issue = await getMeeting(client, repo, n);
    if (base && issue.updated_at && issue.updated_at !== base) {
      throw new ActionError(409, `会議メモ #${n} は、あなたが開いたあとに、ほかの人（または別の画面）が直しています。書いた内容を手元に控えてから「再読み込み」を押し、もう一度直してください。`);
    }
    await client.rest('PATCH', `${repo}/issues/${n}`, { title: m.title, body: buildMeetingBody({ ...m, login, edited: true }) });
    return { number: n, message: `📝 会議メモ #${n}「${m.title}」を保存しました。` };
  }
  await ensureLabel(client, repo, L.meeting);
  const issue = await client.rest('POST', `${repo}/issues`, { title: m.title, body: buildMeetingBody({ ...m, login }), labels: [L.meeting] });
  let note = '';
  if (!(issue.labels || []).some((l) => (l && l.name) === L.meeting)) {
    try {
      await client.rest('POST', `${repo}/issues/${issue.number}/labels`, { labels: [L.meeting] });
    } catch {
      note = ` ただし、ラベルを付ける権限がなかったため、まだ共同作業ボードには出ません。リーダーに #${issue.number} へ「${L.meeting}」のラベルを付けてもらってください。`;
    }
  }
  return { number: issue.number, message: `📝 会議メモ #${issue.number}「${m.title}」を記録しました。` + note };
}

// 会議メモのやることの行に「→ #番号」（ほかのリポジトリなら「→ owner/name#番号」）を書き足す。
// 書き足す直前に読み直し、書いたあとも確かめる（ほかの人が同じ会議メモを同時に直していても、片方の書き足しが消えないように）
async function linkActionToCard(client, repo, n, index, text, num, cardRepo = '') {
  const same = (a) => a.card === num && (a.cardRepo || '').toLowerCase() === cardRepo.toLowerCase();
  for (let i = 0; i < 3; i++) {
    const cur = await client.rest('GET', `${repo}/issues/${n}`);
    const { lines, acts } = meetingActionLines(cur.body);
    let hit = acts[index] && acts[index].act.text === text ? acts[index] : null;
    if (!hit) hit = acts.find((x) => x.act.text === text && (!x.act.card || same(x.act)));
    if (!hit) return false;
    if (same(hit.act)) return true;
    if (hit.act.card) return false;
    lines[hit.line] = lines[hit.line].replace(/\s+$/, '') + ` → ${cardRepo}#${num}`;
    await client.rest('PATCH', `${repo}/issues/${n}`, { body: lines.join('\n') });
    const after = await client.rest('GET', `${repo}/issues/${n}`);
    if (meetingActionLines(after.body).acts.some((x) => x.act.text === text && same(x.act))) return true;
  }
  return false;
}

// 会議メモの「次までにやること」の 1 件（index は 0 から）を、作業カードにする。
// 会議メモのその行には「→ #番号」を書き足し、担当がほかの人ならその人（と、その AI）に知らせる。
// to（{ owner, name }）を渡すと、会議メモとは別のリポジトリに作業カードを出す（会議メモはプロジェクトのリポジトリに共通）
// canAdopt: ログインした人が、作業カードを出す先のリーダーとして採用できるか
export async function meetingToCard(client, { owner, name, login, meeting, index, text, to = null, canAdopt = false }) {
  const n = toNum(meeting);
  if (!n) throw new ActionError(400, '会議メモの番号が正しくありません。');
  const i = Number(index);
  if (!Number.isInteger(i) || i < 0) throw new ActionError(400, 'やることの番号が正しくありません。');
  const repo = repoPath(owner, name);
  const issue = await getMeeting(client, repo, n);
  const { acts } = meetingActionLines(issue.body);
  let hit = acts[i];
  if (text != null && (!hit || hit.act.text !== oneLine(text))) {
    hit = acts.find((x) => x.act.text === oneLine(text)); // 行の順番が変わっていたら、文で探す
  }
  if (!hit) throw new ActionError(409, `会議メモ #${n} が直されていて、そのやることが見つかりませんでした。「再読み込み」を押してから、もう一度ためしてください。`);
  const a = hit.act;
  if (a.card) throw new ActionError(409, `そのやることは、すでに作業カード ${a.cardRepo || ''}#${a.card} になっています。`);
  // 作業カードを出す先。会議メモと同じリポジトリなら、番号だけで指せる
  const other = to && `${to.owner}/${to.name}`.toLowerCase() !== `${owner}/${name}`.toLowerCase() ? to : null;
  const cardRepo = other ? `${other.owner}/${other.name}` : '';
  const target = other ? repoPath(other.owner, other.name) : repo;
  const meetRef = other ? `${owner}/${name}#${n}` : `#${n}`;
  if (!a.text) throw new ActionError(400, 'やることの文が空です。');
  if (looksSecret(a.text)) throw new ActionError(400, 'やることの文に、APIキーや鍵のような秘密情報が含まれているようです。');
  const title = a.text.length > 200 ? a.text.slice(0, 199) + '…' : a.text;
  const meetDate = (/<!-- kyoudou:date (\d{4}-\d{2}-\d{2}) -->/.exec(issue.body || '') || [])[1] || '';
  const body = buildCardBody({
    want: a.text,
    why: `会議メモ ${meetRef}「${issue.title}」${meetDate ? '（' + jpDate(meetDate) + '）' : ''}で決まった「次までにやること」です。`,
    login, due: a.due, fromMeeting: other ? meetRef : n,
  });
  // 担当にできる人か、先に確かめる（作ってから担当を付けると、失敗したときにカードが二重にできることがある）
  let who = a.assignee || login;
  let fallback = false;
  if (who.toLowerCase() !== String(login).toLowerCase()) {
    try {
      await client.rest('GET', `${target}/assignees/${encodeURIComponent(who)}`); // 担当にできるなら 204
    } catch (e) {
      if (!(e instanceof GitHubError) || e.status !== 404) throw e;
      fallback = true;
    }
  }
  const adopt = canAdopt && attendedMeeting(issue.body, login);
  const made = await postCard(client, target, { title, body, assignees: [fallback ? login : who], stage: adopt ? L.adopt : L.wait });
  const adopted = adopt && made.stageApplied;
  if (fallback) {
    made.note = `@${who} を担当にできなかったため、あなたを担当にしました（その人がリポジトリのメンバーか、名前が正しいかを確かめてください）。` + (made.note ? ' ' + made.note : '');
    who = login;
  }
  const num = made.issue.number;
  if (adopted) {
    await client.rest('POST', `${target}/issues/${num}/comments`, {
      body: `<!-- kyoudou:decision adopt -->\n<!-- kyoudou:by-meeting ${meetRef} -->\n#### 🧭 採用から始めます（会議で決まったやること）\n\n` +
        `会議メモ ${meetRef}「${oneLine(issue.title)}」${meetDate ? '（' + jpDate(meetDate) + '）' : ''}で決まった「次までにやること」です。` +
        `会議に参加したリーダー（\`@${login}\`）がカードにしたため、「採用」から始めます。\n`,
    }).catch(() => {
      made.note = [made.note, '採用済みですが、採用の記録を書き込めませんでした。'].filter(Boolean).join(' ');
    });
  }
  // 会議メモのその行に「→ #番号」を書き足す（ほかの行には触らない）
  const linked = await linkActionToCard(client, repo, n, acts.indexOf(hit), a.text, num, cardRepo);
  if (!linked) made.note = `会議メモ #${n} に「→ ${cardRepo}#${num}」を書き足せませんでした（同じときに、ほかの人が会議メモを直したかもしれません）。会議メモを開いて「直す」から確かめてください。` + (made.note ? ' ' + made.note : '');
  const assignedOther = !fallback && who.toLowerCase() !== String(login).toLowerCase();
  if (assignedOther) {
    await client.rest('POST', `${target}/issues/${num}/comments`, {
      body: noticeBody({
        from: login, owner: who, number: num,
        message: `会議メモ ${meetRef}「${issue.title}」で決まった「次までにやること」を作業カードにしました。この作業の担当は \`@${who}\` さんです。${a.due ? '期限は ' + jpDate(a.due) + ' です。' : ''}` +
          (adopted ? '会議に参加したリーダーがカードにしたため、「採用」から始めます。' : ''),
      }),
    });
  }
  return {
    number: num,
    repo: cardRepo || `${owner}/${name}`,
    message: `✅ 会議のやること「${title}」を${other ? 'リポジトリ ' + cardRepo + ' の' : ''}作業カード #${num} にしました（担当 @${who}・` +
      (adopted ? '採用）。' : made.stageApplied ? '採用待ち）。' : 'ラベルの確認が必要）。') +
      (assignedOther ? ' 担当者と、その AI にも知らせました。' : '') + (made.note ? ' ' + made.note : ''),
  };
}

// ---------------------------------------------------------------------
// メンバーの表示（名前・色）
// 共同作業ボードの Issue（閉じたもの）に、本人が 1 つのコメントで残す。だれのものかは、コメントを書いた人で決まる
// ---------------------------------------------------------------------

export function cleanDisplayName(s) {
  return Array.from(String(s || '').replace(/[\u0000-\u001f\u007f<>`*_#[\]|\\]/g, ' ').replace(/\s+/g, ' ').trim()).slice(0, 20).join('');
}

// アイコンの文字（2 文字まで）。空のときは、ボードが表示名から決める（プロジェクトの中でかぶる人がいれば、2 文字にする）
export function cleanIconMark(s) {
  return Array.from(String(s || '').replace(/[\u0000-\u001f\u007f<>`*_#[\]|\\]/g, '').replace(/\s+/g, '')).slice(0, 2).join('');
}

export function profileBody({ displayName, color, mark = '' }) {
  return [PROFILE_MARK, `**表示名**: ${displayName}`, `**色**: ${color}`, `**アイコン**: ${mark}`, '',
    '<sub>🌐 共同作業ボードで、この人の名前とアイコン（色と文字）として使います（共同作業ボードの左下から変えられます）。</sub>'].join('\n');
}

async function profileIssue(client, repo) {
  const found = await client.rest('GET', `${repo}/issues?labels=${encodeURIComponent(L.board)}&state=all&per_page=30`);
  const hit = (Array.isArray(found) ? found : []).filter((i) => !i.pull_request && String(i.body || '').includes(PROFILE_ISSUE_MARK))
    .sort((x, y) => x.number - y.number)[0];
  if (hit) return hit.number;
  await ensureLabel(client, repo, L.board);
  const body = [PROFILE_ISSUE_MARK, '共同作業ボードの、メンバーの表示（名前とアイコンの色）を残す場所です。', '',
    '一人ひとりが、共同作業ボードの左下から自分の表示を変えると、ここに自分のコメントとして残ります。この Issue は閉じたままでかまいません。'].join('\n');
  const issue = await client.rest('POST', `${repo}/issues`, { title: '共同作業ボードのメンバーの表示', body, labels: [L.board] });
  if (!(issue.labels || []).some((l) => (l && l.name) === L.board)) {
    throw new ActionError(403, 'このリポジトリにラベルを付ける権限がないため、表示を残せませんでした。リーダーに、あなたの権限を確かめてもらってください。');
  }
  try { await client.rest('PATCH', `${repo}/issues/${issue.number}`, { state: 'closed' }); } catch { /* 開いたままでも読める */ }
  return issue.number;
}

export async function saveProfile(client, { owner, name, login, displayName, color, mark }) {
  const repo = repoPath(owner, name);
  const dn = cleanDisplayName(displayName);
  const mk = cleanIconMark(mark);
  const col = String(color || '').toLowerCase();
  if (col && !/^#[0-9a-f]{6}$/.test(col)) throw new ActionError(400, '色の指定が正しくありません。');
  const n = await profileIssue(client, repo);
  const comments = await client.rest('GET', `${repo}/issues/${n}/comments?per_page=100`);
  const mine = (Array.isArray(comments) ? comments : []).find((c) => c && c.user && String(c.user.login).toLowerCase() === String(login).toLowerCase()
    && String(c.body || '').includes(PROFILE_MARK));
  const body = profileBody({ displayName: dn, color: col, mark: mk });
  if (mine) await client.rest('PATCH', `${repo}/issues/comments/${mine.id}`, { body });
  else await client.rest('POST', `${repo}/issues/${n}/comments`, { body });
  return { message: dn || col || mk ? `表示を「${dn || '@' + login}」にしました。` : '表示を元に戻しました。', displayName: dn, color: col, mark: mk };
}

// ---------------------------------------------------------------------
// メンバーを招待する（リーダー。GitHub の「共同作業者」に招待する）
// 共同作業ボードの GitHub App に、リポジトリの Administration（書き込み）の権限が要る
// ---------------------------------------------------------------------
// ---------------------------------------------------------------------
// リーダーを変える（kyoudou member leader と同じ）。main の .kyoudou/config の leader= を GitHub の上で直す。
// main に直接書き込めない（保護されている）ときは、ブランチを作ってプルリクエストにする
// ---------------------------------------------------------------------
function b64ToText(b64) {
  const bin = atob(String(b64 || '').replace(/\s+/g, ''));
  return new TextDecoder().decode(Uint8Array.from(bin, (ch) => ch.charCodeAt(0)));
}
function textToB64(text) {
  let bin = '';
  for (const b of new TextEncoder().encode(text)) bin += String.fromCharCode(b);
  return btoa(bin);
}
// 設定の文の「キー=値」を差し替える（なければ末尾に足す）
export function setConfigLine(text, key, value) {
  const t = String(text || '').replace(/\r/g, '').replace(/\n+$/, '');
  let done = false;
  const out = (t ? t.split('\n') : []).map((l) => (l.startsWith(key + '=') ? (done = true, `${key}=${value}`) : l));
  if (!done) out.push(`${key}=${value}`);
  return out.join('\n') + '\n';
}

export async function setLeaders(client, { owner, name, mainBranch, current, leaders, login, userId }) {
  const repo = repoPath(owner, name);
  const want = [];
  for (const raw of Array.isArray(leaders) ? leaders : String(leaders || '').split(',')) {
    const l = String(raw || '').trim().replace(/^@/, '');
    if (!l) continue;
    if (!LOGIN_RE.test(l)) throw new ActionError(400, `GitHub のユーザー名ではありません: ${l}`);
    if (!want.some((x) => x.toLowerCase() === l.toLowerCase())) want.push(l);
  }
  if (!want.length) throw new ActionError(400, 'リーダーを 1 人以上にしてください。');
  if (want.length > 5) throw new ActionError(400, 'リーダーは 5 人までにしてください。');
  const cur = (current || []).map((x) => x.toLowerCase()).sort().join(',');
  if (want.map((x) => x.toLowerCase()).sort().join(',') === cur) return { message: `リーダーは、すでに ${want.map((x) => '@' + x).join('、')} です。`, changed: false };
  // リーダーにできるのは、リポジトリに書き込めるメンバーだけ
  const bad = [];
  for (const l of want) {
    let p = '';
    try { p = String(((await client.rest('GET', `${repo}/collaborators/${encodeURIComponent(l)}/permission`)) || {}).permission || ''); } catch (e) {
      if (!(e instanceof GitHubError) || (e.status !== 404 && e.status !== 403)) throw e;
    }
    if (!['admin', 'maintain', 'write'].includes(p.toLowerCase())) bad.push(l);
  }
  if (bad.length) throw new ActionError(400, `リーダーにできるのは、このリポジトリのファイルを変えられるメンバー（「コードは見るだけ」でない人）だけです: ${bad.map((x) => '@' + x).join('、')}（まだメンバーでなければ、先に招待して、承認してもらってください）。`);
  const value = want.join(',');
  const msg = `リーダーを ${want.join('、')} に変える（共同作業ボードから）`;
  const path = `${repo}/contents/.kyoudou/config`;
  const f = await client.rest('GET', `${path}?ref=${encodeURIComponent(mainBranch)}`);
  const content = textToB64(setConfigLine(b64ToText(f && f.content), 'leader', value));
  // コミットの名前とメールは、GitHub のユーザー名と noreply のアドレスにする（何も渡さないと、プロフィールの名前（本名のことがある）で残るため）
  const who = login && userId ? { name: String(login), email: `${userId}+${login}@users.noreply.github.com` } : null;
  const ident = who ? { author: who, committer: who } : {};
  try {
    await client.rest('PUT', path, { message: msg, content, sha: f.sha, branch: mainBranch, ...ident });
    return { message: `🧭 リーダーを ${want.map((x) => '@' + x).join('、')} にしました。`, changed: true };
  } catch (e) {
    if (!(e instanceof GitHubError)) throw e;
    if (e.status === 403 && /not accessible by integration/i.test(e.message)) {
      throw new ActionError(403, '共同作業ボードの GitHub App に、ファイルの書き込み（Contents）の権限がありません。AI に「リーダーを〇〇に変えてください」と頼んでください。');
    }
    if (![403, 409, 422].includes(e.status)) throw e;
  }
  // main が保護されていて直接書き込めない: ブランチを作って、プルリクエストにする
  const ref = await client.rest('GET', `${repo}/git/ref/heads/${encodeURIComponent(mainBranch)}`);
  const branch = `kyoudou-config-${Date.now()}`;
  await client.rest('POST', `${repo}/git/refs`, { ref: `refs/heads/${branch}`, sha: ref.object.sha });
  await client.rest('PUT', path, { message: msg, content, sha: f.sha, branch, ...ident });
  const pr = await client.rest('POST', `${repo}/pulls`, {
    title: msg, head: branch, base: mainBranch,
    body: `共同作業キットの設定（.kyoudou/config）の leader を \`${value}\` にします。${mainBranch} に直接書き込めなかったため、プルリクエストにしました。マージすると変わります。`,
  });
  return { message: `🧭 ${mainBranch} に直接書き込めなかったため、リーダーを変えるプルリクエスト #${pr.number} を出しました。マージすると変わります。`, changed: false, pr: pr.number };
}

export async function inviteMember(client, { owner, name, who }) {
  const login = String(who || '').trim().replace(/^@/, '');
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/.test(login)) throw new ActionError(400, 'GitHub のユーザー名（英数字とハイフン）を入れてください。');
  let res;
  try {
    res = await client.rest('PUT', `${repoPath(owner, name)}/collaborators/${encodeURIComponent(login)}`, {});
  } catch (e) {
    if (e instanceof GitHubError && e.status === 403 && /not accessible by integration/i.test(e.message)) {
      throw new ActionError(403, '共同作業ボードの GitHub App に、メンバーを招待する権限（Administration）がまだありません。いまは AI に「@' + login + ' をメンバーに追加してください」と頼んで招待してください。');
    }
    if (e instanceof GitHubError && e.status === 404) throw new ActionError(404, `GitHub のユーザー「${login}」が見つかりません。名前を確かめてください。`);
    if (e instanceof GitHubError && e.status === 403) throw new ActionError(403, 'メンバーを招待できるのは、リポジトリの持ち主か管理者です。');
    if (e instanceof GitHubError && e.status === 422) throw new ActionError(422, `@${login} を招待できませんでした（${e.message}）。`);
    throw e;
  }
  return res && res.id
    ? { message: `@${login} さんに招待を送りました。GitHub から届く招待（メールか通知）を承認すると、メンバーになります。`, invited: true }
    : { message: `@${login} さんは、すでにこのリポジトリのメンバーです。`, invited: false };
}

// ---------------------------------------------------------------------
// 作業カードの作業者（GitHub の Assignees）。kyoudou card workers と同じ
// 作業者は、kyoudou save のコミットに、共同作業者（Co-authored-by）として入る
// ---------------------------------------------------------------------
function loginList(v) {
  const list = (Array.isArray(v) ? v : String(v || '').split(/[,\s、]+/)).map((x) => String(x || '').trim().replace(/^@/, '')).filter(Boolean);
  for (const l of list) if (!/^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/.test(l)) throw new ActionError(400, `GitHub のユーザー名の形ではありません: ${l}`);
  return [...new Set(list)].slice(0, 10);
}

export async function setWorkers(client, { owner, name, number, add, remove }) {
  const repo = repoPath(owner, name);
  const n = toNum(number);
  if (!n) throw new ActionError(400, '作業カードの番号が正しくありません。');
  const plus = loginList(add), minus = loginList(remove);
  if (!plus.length && !minus.length) throw new ActionError(400, '足す人か外す人を選んでください。');
  const card = await getCard(client, repo, n);
  if (card.state !== 'open') throw new ActionError(400, `作業カード #${n} は閉じています。`);
  let issue = card;
  if (minus.length) issue = await client.rest('DELETE', `${repo}/issues/${n}/assignees`, { assignees: minus });
  if (plus.length) issue = await client.rest('POST', `${repo}/issues/${n}/assignees`, { assignees: plus });
  const now = (issue.assignees || []).map((x) => x && x.login).filter(Boolean);
  const has = (l) => now.some((x) => x.toLowerCase() === l.toLowerCase());
  const dropped = plus.filter((l) => !has(l));
  const list = now.length ? now.map((l) => '@' + l).join('、') : 'なし';
  if (dropped.length) {
    return { message: `${dropped.map((l) => '@' + l).join('、')} は作業者にできませんでした（リポジトリのメンバーか確かめてください）。いまの作業者: ${list}`, workers: now };
  }
  return { message: `作業カード #${n} の作業者を ${list} にしました。`, workers: now };
}

// ---------------------------------------------------------------------
// 自分あての招待（リポジトリの共同作業者への招待）を読む・承認する
// 共同作業ボードの GitHub App に Administration の権限がないと、GitHub が断る（そのときは GitHub で承認してもらう）
// ---------------------------------------------------------------------
export async function listMyInvites(client) {
  try {
    const list = await client.rest('GET', '/user/repository_invitations?per_page=50');
    return (Array.isArray(list) ? list : []).filter((x) => x && x.id && x.repository && x.repository.full_name && !x.expired).map((x) => ({
      id: x.id,
      key: x.repository.full_name,
      owner: (x.repository.owner && x.repository.owner.login) || x.repository.full_name.split('/')[0],
      name: x.repository.name || x.repository.full_name.split('/')[1],
      inviter: (x.inviter && x.inviter.login) || '',
      createdAt: x.created_at || '',
      url: `https://github.com/${x.repository.full_name}/invitations`,
    }));
  } catch (e) {
    if (e && e.status === 401) throw e;
    return null; // 読めない（GitHub App に権限がない）
  }
}

export async function acceptInvite(client, { id }) {
  const n = Number(id);
  if (!Number.isInteger(n) || n <= 0) throw new ActionError(400, '招待の指定が正しくありません。');
  const mine = await listMyInvites(client);
  const inv = mine && mine.find((x) => x.id === n);
  if (mine && !inv) throw new ActionError(404, '招待が見つかりません。取り消されたか、期限（7 日）が切れた可能性があります。リーダーに、もう一度招待してもらってください。');
  try {
    await client.rest('PATCH', `/user/repository_invitations/${n}`);
  } catch (e) {
    if (e instanceof GitHubError && e.status === 403) {
      throw new ActionError(403, '共同作業ボードからは承認できませんでした。GitHub から届いた招待のメールか、' + (inv ? inv.url : 'GitHub の通知') + ' から承認してください。');
    }
    if (e instanceof GitHubError && (e.status === 404 || e.status === 410)) throw new ActionError(404, '招待が見つかりません。取り消されたか、期限が切れた可能性があります。');
    throw e;
  }
  return { message: `${inv ? inv.key : 'リポジトリ'} に参加しました。`, key: inv ? inv.key : '' };
}

