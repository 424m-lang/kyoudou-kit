// Web 版の自動テスト（GitHub にはつながず、偽の GitHub を使う）。実行: cd web && node --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseConfig, leadersOf, isLeader, cfg, parseKitVersion, versionLess, kitUpdateFor } from '../src/config.js';
import { seal, unseal, parseCookies, safeEqual } from '../src/session.js';
import { decisionComment, combineFromComment, looksSecret, decide, merge, mergeKit, isKitBranch, createCard, buildCardBody, normList, noticeBody, sendNotice, ActionError, setConfigLine,
  buildMeetingBody, parseAct, actLine, meetingActionLines, saveMeeting, meetingToCard, jpDate } from '../src/actions.js';
import { handle, groupTeams } from '../src/app.js';
import { knotSvg, FAVICON, KNOT } from '../src/logo.js';
import fs from 'node:fs';

const SECRET = 'x'.repeat(40);
const ENV = { GITHUB_APP_CLIENT_ID: 'Iv1.test', GITHUB_APP_CLIENT_SECRET: 'cs-test', SESSION_SECRET: SECRET, GITHUB_APP_SLUG: 'kyoudou-board-test' };
const BOARD_HTML = '<!DOCTYPE html><html><body><script src="data.js"></script><script>\nvar a = 1;\r\n</script></body></html>';

// ---------------------------------------------------------------------
// 偽の GitHub
// ---------------------------------------------------------------------
function fakeGitHub({ leader = 'leader1', viewer = 'leader1', permission = 'ADMIN', config = true, configExtra = '', dropLabels = false, canLabel = true, iconFiles = {}, kitVersion = null } = {}) {
  const calls = [];
  const issue = (n, labels, state = 'open') => ({ number: n, state, labels: labels.map((name) => ({ name })), pull_request: undefined,
    assignees: n === 7 ? [{ login: 'm1' }] : [], user: { login: n === 6 ? 'm2' : 'm1' } });
  const issues = { 7: issue(7, ['作業カード', '採用待ち']), 6: issue(6, ['作業カード', '採用']), 99: issue(99, ['バグ']) };
  // 会議メモ #21（やることが 2 つ。2 つめは作業カード #14 になっている）
  issues[21] = { number: 21, state: 'open', title: '12/16 の定例', labels: [{ name: '会議メモ' }], pull_request: undefined, updated_at: '2026-12-16T03:00:00Z',
    body: buildMeetingBody({ date: '2026-12-16', attendees: ['m1', 'm2'], agenda: '分担', notes: 'メモ', decisions: ['メールでログイン'],
      actions: [{ text: '案を 2 つ作る', assignee: 'm2', due: '2026-12-20' }, { text: '料金を調べる', card: 14 }], login: 'm1' }) };
  let nextNumber = 11;
  const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });
  async function fetchImpl(url, init = {}) {
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method, url: String(url), body });
    const u = new URL(url);
    if (u.host === 'github.com' && u.pathname === '/login/oauth/access_token') {
      if (body.code === 'good' && body.code_verifier) return json({ access_token: 'ghu_new', expires_in: 28800, refresh_token: 'ghr_new', refresh_token_expires_in: 15811200 });
      if (body.grant_type === 'refresh_token' && body.refresh_token === 'ghr_ok') return json({ access_token: 'ghu_refreshed', expires_in: 28800, refresh_token: 'ghr_ok2', refresh_token_expires_in: 15811200 });
      return json({ error: 'bad_verification_code', error_description: 'The code passed is incorrect or expired.' });
    }
    if (u.pathname === '/user') return json({ login: viewer, id: 42 });
    if (u.pathname === '/graphql') {
      const q = body.query;
      if (q.includes('viewerPermission')) {
        if (body.variables.name === 'nothing') return json({ data: { viewer: { login: viewer }, repository: null }, errors: [{ type: 'NOT_FOUND', message: 'Could not resolve to a Repository' }] });
        return json({ data: { viewer: { login: viewer }, repository: { nameWithOwner: 'o/r', viewerPermission: permission, defaultBranchRef: { name: 'main' },
          config: config ? { text: `project_name=テスト\nleader=${leader}\nmain_branch=main\n${configExtra}` } : null } } });
      }
      if (q.includes('issues(first') && body.variables.label === '会議メモ') {
        return json({ data: { repository: { issues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [{
          number: 21, title: '12/16 の定例', url: 'https://github.com/o/r/issues/21', body: issues[21].body, state: 'OPEN',
          createdAt: '2026-12-16T03:00:00Z', updatedAt: '2026-12-16T03:00:00Z', author: { login: 'm1' } }] } } } });
      }
      if (q.includes('issues(first')) {
        return json({ data: { repository: { issues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [{
          number: 7, title: 'ログイン画面', url: 'https://github.com/o/r/issues/7', body: 'b', state: 'OPEN', stateReason: null,
          createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', closedAt: null, author: { login: 'm1' },
          assignees: { nodes: [{ login: 'm1' }] }, labels: { nodes: [{ name: '作業カード' }, { name: '採用待ち' }] },
          comments: { nodes: [{ author: null, body: '<!-- kyoudou:log -->x', createdAt: '2026-12-01T01:00:00Z', url: 'u' }] } }] } } } });
      }
      if (q.includes('pullRequests(first')) {
        return json({ data: { repository: { pullRequests: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [{
          number: 8, title: 't', url: 'u', state: 'OPEN', isDraft: false, createdAt: '2026-12-01T00:00:00Z', mergedAt: null, closedAt: null,
          headRefName: 'card-7', mergeable: 'MERGEABLE', author: { login: 'm1' }, mergedBy: null,
          files: { nodes: [{ path: 'src/a.js' }] }, closingIssuesReferences: { nodes: [{ number: 7 }] } }] } } } });
      }
      if (q.includes('pullRequest(number')) {
        // 共同作業キットのプルリクエスト（30: マージできる、31: コンフリクト、32: 作業カードのブランチ、33: 閉じている、34: 下書き）
        const kit = {
          30: { headRefName: 'kyoudou-kit-20261218120000', mergeable: 'MERGEABLE', state: 'OPEN' },
          31: { headRefName: 'kyoudou-kit-20261218120001', mergeable: 'CONFLICTING', state: 'OPEN' },
          32: { headRefName: 'card-6', mergeable: 'MERGEABLE', state: 'OPEN' },
          33: { headRefName: 'kyoudou-kit-20261218120002', mergeable: 'MERGEABLE', state: 'MERGED' },
          34: { headRefName: 'kyoudou-kit-20261218120003', mergeable: 'MERGEABLE', state: 'OPEN', isDraft: true },
        }[body.variables.n];
        if (!kit) return json({ data: { repository: { pullRequest: null } }, errors: [{ type: 'NOT_FOUND', message: 'no pr' }] });
        return json({ data: { repository: { pullRequest: { number: body.variables.n, title: '共同作業キットを更新', baseRefName: 'main', isCrossRepository: false, ...kit } } } });
      }
      if (q.includes('pullRequests(headRefName')) {
        const n = body.variables.n;
        const st = issues[n];
        if (!st) return json({ data: { repository: { issue: null, pullRequests: { nodes: [] } } }, errors: [{ type: 'NOT_FOUND', message: 'no issue' }] });
        const prs = n === 6 ? [{ number: 10, title: 'カード6', mergeable: 'MERGEABLE', isDraft: !!st.draftPr }] : n === 7 ? [{ number: 8, title: 'カード7', mergeable: 'CONFLICTING' }] : [];
        return json({ data: { repository: { issue: { state: st.state.toUpperCase(), labels: { nodes: st.labels } }, pullRequests: { nodes: prs } } } });
      }
      if (q.includes('object(expression')) {
        // プロジェクト一覧の、キットが入っているかの確かめ（r0, r1, … にまとめて聞く）と、アイコンのファイルがあるか
        const blobs = {};
        for (const mm of q.matchAll(/(\w+): object\(expression: "HEAD:([^"]+)"\)/g)) {
          if (mm[2] === '.kyoudou/config') continue;
          // キットの版のファイル（kitVersion が null なら、版のファイルがなかったころのキット）
          if (mm[2] === '.kyoudou/version') { blobs[mm[1]] = kitVersion != null ? { text: kitVersion } : null; continue; }
          const f = iconFiles[mm[2]];
          blobs[mm[1]] = f ? { oid: f.oid || 'abc123def4567890', byteSize: f.size ?? Buffer.from(f.b64, 'base64').length } : null;
        }
        const d = {};
        for (const k of Object.keys(body.variables).filter((x) => x.startsWith('o'))) {
          d['r' + k.slice(1)] = { ...(config ? { config: { text: `project_name=テスト\nleader=${leader}\n${configExtra}` } } : { config: null }), ...blobs };
        }
        return json({ data: d });
      }
    }
    let m;
    // リポジトリのファイル（アイコン）
    if ((m = /^\/repos\/o\/r\/contents\/(.+)$/.exec(u.pathname))) {
      const f = iconFiles[decodeURIComponent(m[1])];
      if (!f) return json({ message: 'Not Found' }, 404);
      return json({ type: 'file', encoding: 'base64', size: f.size ?? Buffer.from(f.b64, 'base64').length, content: f.b64 });
    }
    // 担当にできるか（ghost だけはできない）
    const asg = /^\/repos\/o\/r\/assignees\/([^/]+)$/.exec(u.pathname);
    if (asg) return asg[1] === 'ghost' ? json({ message: 'Not Found' }, 404) : new Response(null, { status: 204 });
    if (u.pathname === '/repos/o/r/issues' && method === 'POST') {
      // 担当にできない人（ghost）を指定すると 422
      if ((body.assignees || []).includes('ghost')) return json({ message: 'Validation Failed' }, 422);
      // 書き込み権限がないと、GitHub はラベルと担当者を黙って外す
      const n = nextNumber++;
      issues[n] = { number: n, state: 'open', title: body.title, body: body.body, pull_request: undefined, updated_at: '2026-12-16T04:00:00Z',
        labels: dropLabels ? [] : body.labels.map((name) => ({ name })), assignees: dropLabels ? [] : (body.assignees || []).map((login) => ({ login })) };
      return json(issues[n], 201);
    }
    if ((m = /^\/repos\/o\/r\/issues\/(\d+)$/.exec(u.pathname))) {
      const st = issues[m[1]];
      if (!st) return json({ message: 'Not Found' }, 404);
      if (method === 'PATCH') {
        for (const k of ['state', 'title', 'body']) if (body[k] !== undefined) st[k] = body[k];
        st.updated_at = '2026-12-16T05:00:00Z';
        return json(st);
      }
      return json(st);
    }
    if ((m = /^\/repos\/o\/r\/issues\/(\d+)\/labels$/.exec(u.pathname))) { if (!canLabel) return json({ message: 'Must have admin rights to Repository.' }, 403); issues[m[1]].labels = body.labels.map((name) => ({ name })); return json(issues[m[1]].labels); }
    if (/^\/repos\/o\/r\/issues\/\d+\/comments$/.test(u.pathname)) return json({ id: 1 }, 201);
    if (/^\/repos\/o\/r\/labels\//.test(u.pathname)) return json({ name: 'x' });
    if (/^\/repos\/o\/r\/pulls\/\d+\/merge$/.test(u.pathname)) return json({ merged: true });
    if (u.pathname === '/user/installations') return json({ installations: [{ id: 1 }] });
    if (u.pathname === '/user/installations/1/repositories') return json({ repositories: [{ owner: { login: 'o' }, name: 'r', full_name: 'o/r', private: true }] });
    return json({ message: 'Not Found (fake)' }, 404);
  }
  return { fetchImpl, calls, issues };
}

async function sessionCookie(extra = {}) {
  const s = { v: 1, login: 'leader1', id: 42, csrf: 'csrf-token-123', at: 'ghu_test', ate: 0, rt: '', rte: 0, ...extra };
  return 'ky_session=' + await seal(s, SECRET, 'session');
}
function req(path, { method = 'GET', cookie, headers = {}, body } = {}) {
  const h = new Headers(headers);
  if (cookie) h.set('Cookie', cookie);
  return new Request('http://localhost:8787' + path, { method, headers: h, body });
}
// 公開した版のキットの版のファイル（Web 版は、これを最新の版として、各リポジトリの版と比べる）
const KIT_VERSION = fs.readFileSync(new URL('../../kit/.kyoudou/version', import.meta.url), 'utf8');
const opts = (gh, extra = {}) => ({ fetch: gh.fetchImpl, boardHtml: BOARD_HTML, kitVersion: KIT_VERSION, sleep: async () => {}, ...extra });
// リポジトリごとのデータ（/r/o/r/data.json）を読む
async function loadRepoJson(gh, cookie, path = '/r/o/r/data.json') {
  const res = await handle(req(path, { cookie }), ENV, opts(gh));
  return { res, j: await res.json() };
}
// プロジェクトのホームが読む /data.js を動かして、window.KYOUDOU_WEB を返す
async function loadTeamJs(gh, cookie) {
  const res = await handle(req('/data.js', { cookie }), ENV, opts(gh));
  const win = {};
  new Function('window', await res.text())(win);
  return { res, W: win.KYOUDOU_WEB };
}

// ---------------------------------------------------------------------
// 部品
// ---------------------------------------------------------------------
test('設定ファイルを kyoudou コマンドと同じ決まりで読む', () => {
  const c = parseConfig('# コメント\r\nleader=a, B\nproject_name=\nproject_name=名前\nmain_branch=main\r\n');
  assert.deepEqual(leadersOf(c), ['a', 'B']);
  assert.equal(cfg(c, 'project_name', 'x'), '名前');
  assert.equal(cfg(c, 'nothing', 'def'), 'def');
  assert.ok(isLeader(c, 'b'), '大文字・小文字は区別しない');
  assert.ok(!isLeader(c, 'c'));
  assert.ok(!isLeader(parseConfig('leader=\n'), ''));
});

test('セッションの暗号化: 正しく戻せて、書き換えや用途違いは読めない', async () => {
  const sealed = await seal({ a: 1, t: '日本語' }, SECRET, 'session');
  assert.deepEqual(await unseal(sealed, SECRET, 'session'), { a: 1, t: '日本語' });
  assert.equal(await unseal(sealed, SECRET, 'oauth'), null);
  assert.equal(await unseal(sealed, 'y'.repeat(40), 'session'), null);
  // 終わりから 2 文字めを、必ず別の文字に書き換える（最後の文字を見て決めると、2 文字めが同じ文字のままになることがあった）
  const broken = sealed.slice(0, -2) + (sealed.at(-2) === 'A' ? 'B' : 'A') + sealed.slice(-1);
  assert.notEqual(broken, sealed);
  assert.equal(await unseal(broken, SECRET, 'session'), null);
  await assert.rejects(() => seal({}, 'short', 'session'));
});

test('クッキーと比較の道具', () => {
  assert.deepEqual(parseCookies('a=1; b=x=y;  c='), { a: '1', b: 'x=y', c: '' });
  assert.ok(safeEqual('abc', 'abc'));
  assert.ok(!safeEqual('abc', 'abd'));
  assert.ok(!safeEqual('', ''));
  assert.ok(!safeEqual(null, 'a'));
});

test('判断の書き込みは kyoudou コマンドと同じ目印を使う', () => {
  const a = decisionComment('adopt', null, '理由です', 'lead');
  assert.match(a, /^<!-- kyoudou:decision adopt -->\n#### 🧭 リーダーの判断: 採用\n\n理由です\n/);
  assert.match(a, /<sub>判断: `@lead`（共同作業ボードから）<\/sub>\n$/);
  const c = decisionComment('combine', 12, '', 'lead');
  assert.match(c, /^<!-- kyoudou:decision combine 12 -->\n#### 🧭 リーダーの判断: #12 に統合\n/);
  assert.match(combineFromComment(13, '', 'lead'), /^<!-- kyoudou:decision combine-from 13 -->/);
});

test('秘密情報らしい文字列を見つける', () => {
  assert.ok(looksSecret('token ghp_' + 'a'.repeat(30)));
  assert.ok(looksSecret('-----BEGIN RSA PRIVATE KEY-----'));
  assert.ok(!looksSecret('ふつうの理由です。ghp_ という文字だけ'));
});

// ---------------------------------------------------------------------
// リーダーの操作
// ---------------------------------------------------------------------
const tokenClientFor = async (gh) => (await import('../src/github.js')).tokenClient('t', gh.fetchImpl);

test('採用すると、判断のラベルを付け替えて、理由を書き込む', async () => {
  const gh = fakeGitHub();
  const client = await tokenClientFor(gh);
  const r = await decide(client, { owner: 'o', name: 'r', number: 7, act: 'adopt', reason: 'いいですね', login: 'leader1' });
  assert.match(r.message, /#7 を採用しました/);
  assert.deepEqual(gh.issues[7].labels.map((l) => l.name), ['作業カード', '採用']);
  assert.ok(gh.calls.some((c) => c.method === 'POST' && c.url.endsWith('/issues/7/comments') && c.body.body.includes('kyoudou:decision adopt')));
});

test('見送りはカードを閉じ、統合は両方のカードに書き込む', async () => {
  const gh = fakeGitHub();
  const client = await tokenClientFor(gh);
  await decide(client, { owner: 'o', name: 'r', number: 7, act: 'decline', login: 'l' });
  assert.equal(gh.issues[7].state, 'closed');
  assert.ok(gh.calls.some((c) => c.method === 'PATCH' && c.body.state_reason === 'not_planned'));
  gh.issues[7].state = 'open';
  await decide(client, { owner: 'o', name: 'r', number: 7, act: 'combine', into: 6, login: 'l' });
  assert.ok(gh.calls.some((c) => c.url.endsWith('/issues/6/comments') && c.body.body.includes('combine-from 7')));
  assert.deepEqual(gh.issues[7].labels.map((l) => l.name), ['作業カード', '統合済み']);
});

test('判断のまちがいは、わかりやすい言葉で止める', async () => {
  const gh = fakeGitHub();
  const client = await tokenClientFor(gh);
  const err = (p) => assert.rejects(p, (e) => e instanceof ActionError);
  await err(decide(client, { owner: 'o', name: 'r', number: 7, act: 'xxx', login: 'l' }));
  await err(decide(client, { owner: 'o', name: 'r', number: 7, act: 'combine', into: 7, login: 'l' }));
  await err(decide(client, { owner: 'o', name: 'r', number: 404, act: 'adopt', login: 'l' }));
  await err(decide(client, { owner: 'o', name: 'r', number: 99, act: 'adopt', login: 'l' })); // 作業カードではない
  await err(decide(client, { owner: 'o', name: 'r', number: 7, act: 'adopt', reason: 'sk-' + 'a'.repeat(30), login: 'l' }));
});

test('マージ: 採用済みなら squash でマージ、コンフリクトや未採用・下書きは止める', async () => {
  const gh = fakeGitHub();
  const client = await tokenClientFor(gh);
  gh.issues[6].draftPr = true;
  await assert.rejects(merge(client, { owner: 'o', name: 'r', number: 6 }, { sleep: async () => {} }), /下書きです/);
  assert.equal(gh.calls.filter((c) => /\/pulls\/\d+\/merge$/.test(c.url)).length, 0, '下書きはマージを頼まない');
  delete gh.issues[6].draftPr;
  const ok = await merge(client, { owner: 'o', name: 'r', number: 6 }, { sleep: async () => {} });
  assert.equal(ok.pr, 10);
  const call = gh.calls.find((c) => c.url.endsWith('/pulls/10/merge'));
  assert.equal(call.body.merge_method, 'squash');
  assert.equal(call.body.commit_title, 'カード6 (#10)');
  await assert.rejects(merge(client, { owner: 'o', name: 'r', number: 7 }, { sleep: async () => {} }), /採用されていません/);
  gh.issues[7].labels.push({ name: '採用' });
  await assert.rejects(merge(client, { owner: 'o', name: 'r', number: 7 }, { sleep: async () => {} }), /コンフリクト/);
  await assert.rejects(merge(client, { owner: 'o', name: 'r', number: 404 }, { sleep: async () => {} }), /見つかりません/);
});

test('キットのマージ: kyoudou- のブランチのプルリクエストだけを、作業カードなしで squash でマージする', async () => {
  assert.equal(isKitBranch('kyoudou-kit-20261218120000'), true);
  assert.equal(isKitBranch('kyoudou-config-20261218120000'), true);
  assert.equal(isKitBranch('card-6'), false);
  assert.equal(isKitBranch(undefined), false);
  const gh = fakeGitHub();
  const client = await tokenClientFor(gh);
  const ok = await mergeKit(client, { owner: 'o', name: 'r', number: 30 }, { sleep: async () => {} });
  assert.equal(ok.pr, 30);
  assert.match(ok.message, /共同作業キットのプルリクエスト #30/);
  const call = gh.calls.find((c) => c.url.endsWith('/pulls/30/merge'));
  assert.equal(call.body.merge_method, 'squash');
  assert.equal(call.body.commit_title, '共同作業キットを更新 (#30)');
  await assert.rejects(mergeKit(client, { owner: 'o', name: 'r', number: 31 }, { sleep: async () => {} }), /コンフリクト/);
  await assert.rejects(mergeKit(client, { owner: 'o', name: 'r', number: 32 }, { sleep: async () => {} }), /整備のもの/);
  await assert.rejects(mergeKit(client, { owner: 'o', name: 'r', number: 33 }, { sleep: async () => {} }), /閉じて/);
  await assert.rejects(mergeKit(client, { owner: 'o', name: 'r', number: 34 }, { sleep: async () => {} }), /下書きです/);
  await assert.rejects(mergeKit(client, { owner: 'o', name: 'r', number: 404 }, { sleep: async () => {} }), /見つかりません/);
  await assert.rejects(mergeKit(client, { owner: 'o', name: 'r', number: 'x' }, { sleep: async () => {} }), /番号が正しくありません/);
  assert.equal(gh.calls.filter((c) => /\/pulls\/\d+\/merge$/.test(c.url)).length, 1);
});

// ---------------------------------------------------------------------
// 画面とログイン
// ---------------------------------------------------------------------
test('設定がないときは、準備の案内を出す', async () => {
  const res = await handle(req('/'), {}, {});
  assert.equal(res.status, 503);
  assert.match(await res.text(), /SESSION_SECRET/);
});

test('ログイン前はトップに案内、ログイン後はすぐにホームの画面を出す', async () => {
  const gh = fakeGitHub();
  const top = await handle(req('/'), ENV, opts(gh));
  assert.match(await top.text(), /GitHub でログイン/);
  const home = await handle(req('/', { cookie: await sessionCookie() }), ENV, opts(gh));
  assert.equal(home.status, 200);
  assert.equal(await home.text(), BOARD_HTML);
  assert.equal(gh.calls.length, 0); // 画面を出すだけなら GitHub は読まない（一覧は /data.js で読む）
});

test('前の版のボードの URL は、ホームのそのリポジトリへ移す', async () => {
  const gh = fakeGitHub();
  for (const path of ['/r/o/r/', '/r/o/r']) {
    const res = await handle(req(path), ENV, opts(gh));
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('Location'), '/?r=o%2Fr');
  }
});

test('ログイン: GitHub へ移り、戻ってきたらセッションを作る', async () => {
  const gh = fakeGitHub();
  const res = await handle(req('/auth/login?next=/r/o/r/'), ENV, opts(gh));
  assert.equal(res.status, 302);
  const loc = new URL(res.headers.get('Location'));
  assert.equal(loc.origin + loc.pathname, 'https://github.com/login/oauth/authorize');
  assert.equal(loc.searchParams.get('client_id'), 'Iv1.test');
  assert.equal(loc.searchParams.get('redirect_uri'), 'http://localhost:8787/auth/callback');
  assert.equal(loc.searchParams.get('code_challenge_method'), 'S256');
  const stateCookie = res.headers.getSetCookie()[0];
  assert.match(stateCookie, /^ky_oauth=.*Path=\/auth\/; SameSite=Lax; HttpOnly; Max-Age=600$/);
  const cookie = stateCookie.split(';')[0];

  // state が違う → 断る
  const bad = await handle(req('/auth/callback?code=good&state=wrong', { cookie }), ENV, opts(gh));
  assert.equal(bad.status, 400);

  const ok = await handle(req(`/auth/callback?code=good&state=${loc.searchParams.get('state')}`, { cookie }), ENV, opts(gh));
  assert.equal(ok.status, 302);
  assert.equal(ok.headers.get('Location'), '/r/o/r/');
  const set = ok.headers.getSetCookie();
  const sess = set.find((c) => c.startsWith('ky_session='));
  assert.ok(sess && /HttpOnly/.test(sess) && /SameSite=Lax/.test(sess));
  const s = await unseal(sess.split(';')[0].slice('ky_session='.length), SECRET, 'session');
  assert.equal(s.login, 'leader1');
  assert.equal(s.at, 'ghu_new');
  assert.ok(s.csrf && s.ate > Date.now());
});

test('ログインの戻り先は、このサイトの中だけ', async () => {
  const gh = fakeGitHub();
  for (const next of ['//evil.example/', 'https://evil.example/', '/\\evil']) {
    const res = await handle(req('/auth/login?next=' + encodeURIComponent(next)), ENV, opts(gh));
    const sealed = res.headers.getSetCookie()[0].split(';')[0].slice('ky_oauth='.length);
    assert.equal((await unseal(sealed, SECRET, 'oauth')).next, '/');
  }
});

test('期限切れのトークンは自動で更新する', async () => {
  const gh = fakeGitHub();
  const cookie = await sessionCookie({ ate: Date.now() - 1000, rt: 'ghr_ok', rte: Date.now() + 1e9 });
  const { res, j } = await loadRepoJson(gh, cookie);
  assert.equal(j.ok, true);
  const sess = res.headers.getSetCookie().find((c) => c.startsWith('ky_session='));
  const s = await unseal(sess.split(';')[0].slice('ky_session='.length), SECRET, 'session');
  assert.equal(s.at, 'ghu_refreshed');
});

test('ボードの画面: 安全のための見出し（CSP）を付ける', async () => {
  const gh = fakeGitHub();
  const res = await handle(req('/', { cookie: await sessionCookie() }), ENV, opts(gh));
  assert.equal(res.status, 200);
  const csp = res.headers.get('Content-Security-Policy');
  assert.match(csp, /script-src 'self' 'sha256-[A-Za-z0-9+/=]+'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.equal(await res.text(), BOARD_HTML);
});

test('リポジトリごとのデータ: kyoudou board と同じ形で、リーダーには操作の権限が付く', async () => {
  const gh = fakeGitHub();
  const { res, j } = await loadRepoJson(gh, await sessionCookie());
  assert.equal(res.status, 200);
  assert.match(res.headers.get('Content-Type'), /application\/json/);
  const D = j.data;
  assert.equal(D.project, 'テスト');
  assert.equal(D.leaders, 'leader1');
  assert.equal(D.me, 'leader1');
  assert.equal(D.issues[0].labels[0].name, '作業カード');
  assert.equal(D.issues[0].assignees[0].login, 'm1');
  assert.equal(D.issues[0].comments[0].author, null);
  assert.equal(D.prs[0].files[0].path, 'src/a.js');
  assert.equal(D.prs[0].closingIssuesReferences[0].number, 7);
  assert.equal(j.web.canDecide, true);
  assert.equal(j.web.api, '/r/o/r/api/');
  assert.equal(j.web.csrf, undefined); // 合言葉は /data.js で一度だけ渡す
});

test('リーダーでない人には、操作の権限を付けない', async () => {
  const gh = fakeGitHub({ viewer: 'member1' });
  const { j } = await loadRepoJson(gh, await sessionCookie({ login: 'member1' }));
  assert.equal(j.web.canDecide, false);
});

test('ログインしていないときは、プロジェクトの一覧もリポジトリのデータも、ログインの案内を返す', async () => {
  const gh = fakeGitHub();
  const { W } = await loadTeamJs(gh);
  assert.equal(W.error.login, '/auth/login');
  const { res, j } = await loadRepoJson(gh);
  assert.equal(res.status, 401);
  assert.equal(j.ok, false);
  assert.equal(j.error.login, '/auth/login');
});

test('開けないリポジトリのデータは、理由を返す', async () => {
  const gh = fakeGitHub();
  const { res, j } = await loadRepoJson(gh, await sessionCookie(), '/r/o/nothing/data.json');
  assert.equal(res.status, 404);
  assert.match(j.error.title, /開けません/);
});

test('操作の API: 別サイトから・合言葉なし・リーダー以外は断る', async () => {
  const gh = fakeGitHub();
  const cookie = await sessionCookie();
  const body = JSON.stringify({ card: 7, act: 'adopt' });
  const post = (headers, c = cookie) => handle(req('/r/o/r/api/decide', { method: 'POST', cookie: c, headers: { 'Content-Type': 'application/json', ...headers }, body }), ENV, opts(gh));

  assert.equal((await post({ Origin: 'https://evil.example', 'X-Kyoudou-CSRF': 'csrf-token-123' })).status, 403);
  assert.equal((await post({ Origin: 'http://localhost:8787' })).status, 403);
  assert.equal((await post({ Origin: 'http://localhost:8787', 'X-Kyoudou-CSRF': 'wrong' })).status, 403);
  assert.equal((await post({ Origin: 'http://localhost:8787', 'X-Kyoudou-CSRF': 'csrf-token-123' }, '')).status, 401);

  const gh2 = fakeGitHub({ leader: 'someone-else' });
  const r2 = await handle(req('/r/o/r/api/decide', { method: 'POST', cookie, headers: { Origin: 'http://localhost:8787', 'X-Kyoudou-CSRF': 'csrf-token-123' }, body }), ENV, opts(gh2));
  assert.equal(r2.status, 403);
  assert.match((await r2.json()).message, /リーダー（@someone-else）だけ/);
  assert.ok(!gh2.calls.some((c) => c.method !== 'GET' && !c.url.endsWith('/graphql')), '断ったときは何も書き込まない');

  const ok = await post({ Origin: 'http://localhost:8787', 'X-Kyoudou-CSRF': 'csrf-token-123' });
  assert.equal(ok.status, 200);
  assert.match((await ok.json()).message, /採用しました/);
});

test('マージの API: コンフリクトがあるときは理由を返す', async () => {
  const gh = fakeGitHub();
  gh.issues[7].labels.push({ name: '採用' });
  const res = await handle(req('/r/o/r/api/merge', {
    method: 'POST', cookie: await sessionCookie(),
    headers: { Origin: 'http://localhost:8787', 'X-Kyoudou-CSRF': 'csrf-token-123', 'Content-Type': 'application/json' },
    body: JSON.stringify({ card: 7 }),
  }), ENV, opts(gh));
  assert.equal(res.status, 409);
  assert.match((await res.json()).message, /コンフリクト/);
});

test('キットのマージの API: リーダーだけができる', async () => {
  const send = async (cookie) => handle(req('/r/o/r/api/merge-kit', {
    method: 'POST', cookie,
    headers: { Origin: 'http://localhost:8787', 'X-Kyoudou-CSRF': 'csrf-token-123', 'Content-Type': 'application/json' },
    body: JSON.stringify({ pr: 30 }),
  }), ENV, opts(fakeGitHub()));
  const ok = await send(await sessionCookie());
  assert.equal(ok.status, 200);
  assert.match((await ok.json()).message, /マージしました/);
  const ng = await send(await sessionCookie({ login: 'member1' }));
  assert.equal(ng.status, 403);
  assert.match((await ng.json()).message, /リーダー/);
});

test('プロジェクトの一覧: キットの入ったリポジトリを、持ち主ごとのプロジェクトにまとめて渡す', async () => {
  const gh = fakeGitHub();
  const { res, W } = await loadTeamJs(gh, await sessionCookie());
  assert.equal(res.headers.get('Cross-Origin-Resource-Policy'), 'same-origin');
  assert.equal(W.login, 'leader1');
  assert.equal(W.csrf, 'csrf-token-123');
  assert.match(W.installUrl, /installations\/new/);
  assert.equal(W.teams.length, 1);
  assert.equal(W.teams[0].label, 'o');
  assert.deepEqual(W.teams[0].repos.map((r) => r.key), ['o/r']);
  assert.equal(W.teams[0].repos[0].project, 'テスト');
  assert.deepEqual(W.teams[0].repos[0].leaders, ['leader1']);
});

test('キットの版: 版のファイルを読み、数字ごとに比べる。更新をおすすめする版より前なら、リーダーに知らせる', () => {
  const latest = parseKitVersion('# コメント\r\nversion=0.4.0\ndate=2027-01-10\nrecommended=0.3.1\nrecommended_note=直し\nsource=a/b\n');
  assert.deepEqual(latest, { version: '0.4.0', date: '2027-01-10', recommended: '0.3.1', note: '直し', source: 'a/b' });
  assert.equal(parseKitVersion('version=abc\n'), null);
  assert.equal(parseKitVersion(''), null);
  assert.ok(versionLess('0.2.0', '0.3.0'));
  assert.ok(versionLess('0.9.9', '0.10.0'), '文字ではなく、数字として比べる');
  assert.ok(!versionLess('0.3.0', '0.3.0'));
  assert.ok(!versionLess('0.3', '0.3.0'));
  assert.ok(!versionLess('1.0', '0.9.9'));
  assert.deepEqual(kitUpdateFor(null, latest), { version: '0.4.0', date: '2027-01-10', note: '直し', have: '0.2.0' }, '版のファイルがないキットは 0.2.0');
  assert.equal(kitUpdateFor('version=0.3.0\n', latest).have, '0.3.0');
  assert.equal(kitUpdateFor('version=0.3.1\n', latest), null, 'おすすめの版が入っていれば、知らせない');
  assert.equal(kitUpdateFor('version=0.3.5\n', latest), null);
  assert.equal(kitUpdateFor(null, parseKitVersion('version=0.4.0\n')), null, 'おすすめの版がなければ、知らせない');
  assert.equal(kitUpdateFor(null, null), null);
});

test('キットの版のファイル: 版の番号と日付があり、おすすめの版は今の版より新しくない。変更のお知らせに、今の版の見出しがある', () => {
  const v = parseKitVersion(KIT_VERSION);
  assert.ok(v, '版の番号が読める');
  assert.match(v.date, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(!v.recommended || !versionLess(v.version, v.recommended), 'おすすめの版は、今の版より新しくしない');
  if (v.recommended) assert.ok(v.note, 'おすすめの版には、理由を書く');
  assert.match(v.source, /^[\w.-]+\/[\w.-]+$/);
  const changes = fs.readFileSync(new URL('../../CHANGES.md', import.meta.url), 'utf8');
  assert.ok(changes.includes(`## ${v.version}（${v.date}）`), 'CHANGES.md に、今の版の見出しがある');
  // kyoudou コマンドも、同じファイルから版を読む
  const cmd = fs.readFileSync(new URL('../../kit/.kyoudou/bin/kyoudou', import.meta.url), 'utf8');
  assert.ok(cmd.includes('KY_VERSION_FILE="$KY_DIR/version"'));
  assert.ok(fs.readFileSync(new URL('../../install.sh', import.meta.url), 'utf8').includes('cp "$KIT/.kyoudou/version" .kyoudou/version'), 'install.sh が版のファイルを写す');
});

test('プロジェクトの一覧: リポジトリのキットが、おすすめの版より前なら、新しい版のお知らせを付ける', async () => {
  const latest = 'version=0.4.0\ndate=2027-01-10\nrecommended=0.4.0\nrecommended_note=大事な直し\n';
  const load = async (gh) => {
    const res = await handle(req('/data.js', { cookie: await sessionCookie() }), ENV, opts(gh, { kitVersion: latest }));
    const win = {};
    new Function('window', await res.text())(win);
    return win.KYOUDOU_WEB.teams[0].repos[0].kitUpdate;
  };
  assert.deepEqual(await load(fakeGitHub()), { version: '0.4.0', date: '2027-01-10', note: '大事な直し', have: '0.2.0' }, '版のファイルがないキット');
  assert.equal((await load(fakeGitHub({ kitVersion: 'version=0.3.0\n' }))).have, '0.3.0');
  assert.equal(await load(fakeGitHub({ kitVersion: 'version=0.4.0\n' })), null, 'おすすめの版が入っている');
  // 公開した版のファイルが読めなくても、一覧は出す
  const res = await handle(req('/data.js', { cookie: await sessionCookie() }), ENV, opts(fakeGitHub(), { kitVersion: '' }));
  const win = {};
  new Function('window', await res.text())(win);
  assert.equal(win.KYOUDOU_WEB.teams[0].repos[0].kitUpdate, null);
});

test('プロジェクトのまとめ方: 持ち主ごと。team= を書いたリポジトリは、同じ名前どうしでまとめる', () => {
  const r = (owner, name, extra = {}) => ({ owner, name, full: `${owner}/${name}`, hasKit: true, project: name, leaders: [], pushedAt: '2026-12-01', createdAt: '2026-01-01', ...extra });
  const teams = groupTeams([
    r('org', 'app', { createdAt: '2026-03-01', pushedAt: '2026-12-10' }),
    r('org', 'site', { createdAt: '2026-02-01' }),
    r('org', 'other', { team: 'B班' }),
    r('me', 'test', { pushedAt: '2026-11-01' }),
  ]);
  assert.deepEqual(teams.map((t) => t.key), ['org', 'org:B班', 'me']);
  assert.deepEqual(teams[0].repos.map((x) => x.key), ['org/site', 'org/app']); // 作られた順
  assert.equal(teams[1].label, 'B班');
});

test('プロジェクトのまとめ方: 設定の project= で名前を付けられる。前の書き方の team= も読み、両方あれば project= を使う', async () => {
  const label = async (configExtra) => (await loadTeamJs(fakeGitHub({ configExtra }), await sessionCookie())).W.teams[0];
  assert.deepEqual(await label('project=B班\n').then((t) => [t.key, t.label]), ['o:B班', 'B班']);
  assert.equal((await label('team=A班\n')).label, 'A班');
  assert.equal((await label('team=A班\nproject=B班\n')).label, 'B班');
  assert.equal((await label('team=A班\nproject=\n')).label, 'A班', 'project= が空なら、team= を使う');
  assert.equal((await label('')).label, 'o', '書いていなければ、持ち主ごと');
});

test('ログアウト: 別サイトからは断り、同じサイトならクッキーを消す', async () => {
  const gh = fakeGitHub();
  const cookie = await sessionCookie();
  const bad = await handle(req('/auth/logout', { method: 'POST', cookie, headers: { Origin: 'https://evil.example' } }), ENV, opts(gh));
  assert.equal(bad.status, 403);
  const ok = await handle(req('/auth/logout', { method: 'POST', cookie, headers: { Origin: 'http://localhost:8787' } }), ENV, opts(gh));
  assert.equal(ok.status, 303);
  assert.match(ok.headers.getSetCookie()[0], /^ky_session=; .*Max-Age=0/);
});

test('https で公開するときは、より強いクッキー（__Host-）を使う', async () => {
  const gh = fakeGitHub();
  const env = { ...ENV, PUBLIC_URL: 'https://board.example' };
  const res = await handle(new Request('https://board.example/auth/login'), env, opts(gh));
  assert.match(res.headers.getSetCookie()[0], /^__Secure-ky_oauth=.*; Secure;/);
  const moved = await handle(new Request('https://other.example/r/o/r/'), env, opts(gh));
  assert.equal(moved.headers.get('Location'), 'https://board.example/r/o/r/');
});

// ---------------------------------------------------------------------
// 作業カードを出す
// ---------------------------------------------------------------------
test('作業カードの本文は kyoudou card new と同じ形にする', () => {
  assert.equal(normList(' ログイン画面、ボタン,, | 設定　画面 '), 'ログイン画面 | ボタン | 設定 画面');
  assert.equal(normList('a<!-- x -->b'), 'a x b');
  const body = buildCardBody({ want: 'ボタンを大きく', why: '押しにくい', done: 'スマホで押せる\n- [x] すでに済み\n・パソコンも', areas: 'ログイン画面, ボタン', files: 'src/login/**', login: 'm1' });
  assert.match(body, /^<!-- kyoudou:card v1 -->\n<!-- kyoudou:areas ログイン画面 \| ボタン -->\n<!-- kyoudou:files src\/login\/\*\* -->\n\n### やりたいこと\nボタンを大きく\n/);
  assert.match(body, /\n### 理由・背景\n押しにくい\n/);
  assert.match(body, /\n### 完成の目安\n- \[ \] スマホで押せる\n- \[x\] すでに済み\n- \[ \] パソコンも\n/);
  assert.match(body, /\n<!-- kyoudou:scope -->\n### 作業範囲\n- 画面・機能: ログイン画面、ボタン\n- ファイル（予定）: `src\/login\/\*\*`\n/);
  assert.match(body, /<sub>🌐 共同作業ボード（Web）から `@m1` が出したカードです<\/sub>\n$/);
  const empty = buildCardBody({ want: 'x', login: 'm1' });
  assert.match(empty, /<!-- kyoudou:areas  -->/);
  assert.match(empty, /- 画面・機能: （未記入）\n- ファイル（予定）: （未記入）/);
  assert.ok(!empty.includes('理由・背景') && !empty.includes('完成の目安'));
});

test('作業カードを出す: ラベルと担当者を付けて作る', async () => {
  const gh = fakeGitHub();
  const client = await tokenClientFor(gh);
  const r = await createCard(client, { owner: 'o', name: 'r', title: ' ボタンを大きく\n', want: 'w', login: 'm1' });
  assert.equal(r.number, 11);
  assert.match(r.message, /#11「ボタンを大きく」を出しました/);
  const call = gh.calls.find((c) => c.method === 'POST' && c.url.endsWith('/repos/o/r/issues'));
  assert.deepEqual(call.body.labels, ['作業カード', '採用待ち']);
  assert.deepEqual(call.body.assignees, ['m1']);
  assert.equal(call.body.title, 'ボタンを大きく');
});

test('作業カードを出す: 書き忘れ・長すぎ・秘密情報は止める', async () => {
  const gh = fakeGitHub();
  const client = await tokenClientFor(gh);
  const bad = (args, re) => assert.rejects(createCard(client, { owner: 'o', name: 'r', login: 'm1', ...args }), (e) => e instanceof ActionError && re.test(e.message));
  await bad({ title: '', want: 'w' }, /題名/);
  await bad({ title: 't', want: '  ' }, /やりたいこと/);
  await bad({ title: 'x'.repeat(201), want: 'w' }, /題名が長すぎ/);
  await bad({ title: 't', want: 'w', areas: 'a'.repeat(501) }, /触る画面・機能/);
  await bad({ title: 't', want: 'w', why: 'AKIA' + 'A'.repeat(16) }, /秘密情報/);
  assert.ok(!gh.calls.some((c) => c.url.endsWith('/repos/o/r/issues')), '止めたときは作らない');
});

test('作業カードを出す: ラベルが外されたら付け直し、付けられなければ知らせる', async () => {
  const gh = fakeGitHub({ dropLabels: true });
  const r = await createCard(await tokenClientFor(gh), { owner: 'o', name: 'r', title: 't', want: 'w', login: 'm1' });
  assert.deepEqual(gh.issues[11].labels.map((l) => l.name), ['作業カード', '採用待ち']);
  assert.ok(!/権限がなかった/.test(r.message));
  const gh2 = fakeGitHub({ dropLabels: true, canLabel: false });
  const r2 = await createCard(await tokenClientFor(gh2), { owner: 'o', name: 'r', title: 't', want: 'w', login: 'm1' });
  assert.match(r2.message, /ラベル「作業カード」「採用待ち」を付けられませんでした/);
});

test('作業カードの API: リーダーでないメンバーも出せる', async () => {
  const gh = fakeGitHub({ viewer: 'member1', permission: 'WRITE' });
  const cookie = await sessionCookie({ login: 'member1' });
  const { j: rd } = await loadRepoJson(gh, cookie);
  assert.equal(rd.web.canPropose, true);
  assert.equal(rd.web.canDecide, false);
  const res = await handle(req('/r/o/r/api/card', {
    method: 'POST', cookie,
    headers: { Origin: 'http://localhost:8787', 'X-Kyoudou-CSRF': 'csrf-token-123', 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'ボタン', want: '大きくしたい', areas: 'ログイン画面' }),
  }), ENV, opts(gh));
  assert.equal(res.status, 200);
  const j = await res.json();
  assert.equal(j.number, 11);
  assert.match(gh.issues[11].body, /`@member1` が出したカード/);
});

test('作業カードの API: キットがないリポジトリ・合言葉なしは断る', async () => {
  const cookie = await sessionCookie();
  const headers = { Origin: 'http://localhost:8787', 'X-Kyoudou-CSRF': 'csrf-token-123', 'Content-Type': 'application/json' };
  const body = JSON.stringify({ title: 't', want: 'w' });
  const gh = fakeGitHub({ config: false });
  const r1 = await handle(req('/r/o/r/api/card', { method: 'POST', cookie, headers, body }), ENV, opts(gh));
  assert.equal(r1.status, 400);
  assert.match((await r1.json()).message, /キットが入っていません/);
  const gh2 = fakeGitHub();
  const r2 = await handle(req('/r/o/r/api/card', { method: 'POST', cookie, headers: { ...headers, 'X-Kyoudou-CSRF': '' }, body }), ENV, opts(gh2));
  assert.equal(r2.status, 403);
  assert.ok(!gh.calls.concat(gh2.calls).some((c) => c.url.endsWith('/repos/o/r/issues')));
});

test('GitHub に書き込む文に、素の @ での呼びかけを入れない（その人にメールが届くため）', () => {
  // `@名前`（コード）を除いたあとに、@名前 が残っていないこと
  const bare = (t) => t.replace(/`[^`\n]*`/g, '').match(/@[A-Za-z0-9-]+/g);
  const texts = {
    判断: decisionComment('adopt', null, '理由です', 'lead'),
    統合: combineFromComment(13, '', 'lead'),
    カード: buildCardBody({ want: 'x', areas: '', files: '', login: 'm1' }),
    お知らせ: noticeBody({ from: 'lead', owner: 'm1', number: 7, about: 6, message: 'x' }),
    会議メモ: buildMeetingBody({ date: '2026-12-20', login: 'm1' }),
    会議メモを直した: buildMeetingBody({ date: '2026-12-20', login: 'm1', edited: true }),
  };
  for (const [k, t] of Object.entries(texts)) {
    assert.match(t, /`@(lead|m1)`/, k + 'に名前は残る');
    assert.equal(bare(t), null, k);
  }
  // パソコンのコマンドと自動マージが GitHub に書く文（printf のひな形）
  for (const p of ['../../kit/.kyoudou/bin/kyoudou', '../../kit/.github/workflows/kyoudou-auto-merge.yml']) {
    const src = fs.readFileSync(new URL(p, import.meta.url), 'utf8');
    const bad = src.split('\n').filter((l) => /printf '.*(<sub>|####)/.test(l) && /(^|[^`])@%s/.test(l));
    assert.deepEqual(bad, [], p);
  }
});

// ---------------------------------------------------------------------
// 担当者に知らせる
// ---------------------------------------------------------------------
test('お知らせの本文: 目印・あて先・関係するカード', () => {
  const b = noticeBody({ from: 'lead', owner: 'm1', number: 7, about: 6, message: '範囲を分けましょう\r\n' });
  assert.match(b, /^<!-- kyoudou:notice -->\n#### 📣 `@lead` からのお知らせ\n\n関係する作業カード: #6\n\n範囲を分けましょう\n\n<sub>あて先: `@m1`（作業カード #7 の担当） ・ 送り元: 共同作業ボード（Web）<\/sub>\n$/);
  const self = noticeBody({ from: 'm1', owner: 'M1', number: 7, about: 7, message: 'x' });
  assert.ok(!self.includes('あて先') && !self.includes('関係する作業カード'), '自分あて・同じカードなら書かない');
});

test('知らせる: 選んだカードそれぞれの担当者に書き込む', async () => {
  const gh = fakeGitHub();
  const r = await sendNotice(await tokenClientFor(gh), { owner: 'o', name: 'r', targets: [7, 6, 7], about: 7, message: '相談させてください', login: 'lead' });
  const posts = gh.calls.filter((c) => c.method === 'POST' && /\/issues\/\d+\/comments$/.test(c.url));
  assert.equal(posts.length, 2, '同じカードは 1 回だけ');
  assert.match(posts[0].body.body, /あて先: `@m1`（作業カード #7 の担当）/);
  assert.ok(!/(^|[^`])@m1\b/.test(posts[0].body.body), 'あて先の @ は、GitHub のメールにならない形（`@名前`）で書く');
  assert.match(posts[1].body.body, /関係する作業カード: #7/);
  assert.match(posts[1].body.body, /あて先: `@m2`/);
  assert.match(r.message, /#7（@m1）、#6（@m2） に知らせました/);
});

test('知らせる: 相手なし・内容なし・カードでない・秘密情報は止め、何も書き込まない', async () => {
  const gh = fakeGitHub();
  const client = await tokenClientFor(gh);
  const bad = (args, re) => assert.rejects(sendNotice(client, { owner: 'o', name: 'r', login: 'l', message: 'm', targets: [7], ...args }), (e) => e instanceof ActionError && re.test(e.message));
  await bad({ targets: [] }, /選んでください/);
  await bad({ targets: [1, 2, 3, 4, 5, 6] }, /5 枚まで/);
  await bad({ message: ' ' }, /内容を書いて/);
  await bad({ message: 'x'.repeat(2001) }, /長すぎ/);
  await bad({ message: 'ghp_' + 'a'.repeat(36) }, /秘密情報/);
  await bad({ targets: [7, 99] }, /作業カードではありません/);
  assert.ok(!gh.calls.some((c) => c.method === 'POST'), '止めたときは何も書き込まない');
});

test('知らせる API: リーダーでないメンバーも送れる', async () => {
  const gh = fakeGitHub({ viewer: 'm2', permission: 'WRITE' });
  const res = await handle(req('/r/o/r/api/notice', {
    method: 'POST', cookie: await sessionCookie({ login: 'm2' }),
    headers: { Origin: 'http://localhost:8787', 'X-Kyoudou-CSRF': 'csrf-token-123', 'Content-Type': 'application/json' },
    body: JSON.stringify({ targets: [7], about: 6, message: '重なっています' }),
  }), ENV, opts(gh));
  assert.equal(res.status, 200);
  assert.match((await res.json()).message, /#7（@m1） に知らせました/);
});

// ---------------------------------------------------------------------
// 会議メモ
// ---------------------------------------------------------------------
test('会議メモの本文: 決まった形で書き、同じ決まりで読み戻せる', () => {
  assert.equal(jpDate('2026-12-16'), '2026年12月16日（水）');
  const body = buildMeetingBody({ date: '2026-12-16', attendees: ['m1', 'm2'], agenda: '分担\n## 見出し', notes: '---\nメモ',
    decisions: ['メールでログイン'], actions: [{ text: '案を作る', assignee: 'm2', due: '2026-12-20' }, { text: '調べる', card: 14, done: true }], login: 'm1' });
  assert.match(body, /^<!-- kyoudou:meeting v1 -->\n<!-- kyoudou:date 2026-12-16 -->\n<!-- kyoudou:attendees m1 \| m2 -->\n\n\*\*日付\*\*: 2026年12月16日（水） ／ \*\*参加\*\*: m1、m2\n/);
  assert.match(body, /\n### 議題\n分担\n＃＃ 見出し\n/); // 見出しは全角にして、区切りとまぎれないようにする
  assert.match(body, /\n### 話したこと\n－－－\nメモ\n/);
  assert.match(body, /\n### 決まったこと\n- メールでログイン\n/);
  assert.match(body, /\n### 次までにやること\n- \[ \] 案を作る（担当: m2、期限: 2026-12-20）\n- \[x\] 調べる → #14\n/);
  assert.match(body, /<sub>📝 会議メモ ・ 共同作業ボード（Web）から `@m1` が書きました<\/sub>\n$/);
  const { acts } = meetingActionLines(body);
  assert.deepEqual(acts.map((x) => x.act), [
    { text: '案を作る', done: false, assignee: 'm2', due: '2026-12-20', card: null, cardRepo: '' },
    { text: '調べる', done: true, assignee: '', due: '', card: 14, cardRepo: '' },
  ]);
  // 人が手で書いた行も読める（@ 付き・半角かっこ・期限だけ）
  assert.deepEqual(parseAct('[ ] 資料を作る (担当: @Yamada-K)'), { text: '資料を作る', done: false, assignee: 'Yamada-K', due: '', card: null, cardRepo: '' });
  assert.deepEqual(parseAct('発表の練習（期限：2026-12-24）'), { text: '発表の練習', done: false, assignee: '', due: '2026-12-24', card: null, cardRepo: '' });
  // ほかのリポジトリの作業カードになったやること
  assert.deepEqual(parseAct('[ ] 画面を作る（担当: m1） → o/site#5'), { text: '画面を作る', done: false, assignee: 'm1', due: '', card: 5, cardRepo: 'o/site' });
  assert.equal(actLine({ text: '画面を作る', assignee: 'm1', due: '', card: 5, cardRepo: 'o/site', done: false }), '- [ ] 画面を作る（担当: m1） → o/site#5');
  assert.equal(parseAct('（担当や期限ではない）かっこ').text, '（担当や期限ではない）かっこ');
  assert.equal(actLine({ text: 'x', assignee: '', due: '', card: null, done: false }), '- [ ] x');
  const empty = buildMeetingBody({ date: '2026-12-16', login: 'm1' });
  assert.match(empty, /### 決まったこと\n（なし）\n\n### 次までにやること\n（なし）\n/);
  assert.equal(meetingActionLines(empty).acts.length, 0);
});

test('会議メモを記録する: ラベルを付けて作り、書き忘れ・日付・秘密情報は止める', async () => {
  const gh = fakeGitHub();
  const client = await tokenClientFor(gh);
  const r = await saveMeeting(client, { owner: 'o', name: 'r', login: 'm1', title: ' 12/18 の定例 ', date: '2026-12-18', attendees: ['@m1', 'm2', 'm2'],
    agenda: '', notes: 'n', decisions: [' A に決めた ', ''], actions: [{ text: 'やる', assignee: '@m2', due: '' }, { text: '  ' }] });
  assert.equal(r.number, 11);
  const call = gh.calls.find((c) => c.method === 'POST' && c.url.endsWith('/repos/o/r/issues'));
  assert.deepEqual(call.body.labels, ['会議メモ']);
  assert.equal(call.body.title, '12/18 の定例');
  assert.match(call.body.body, /<!-- kyoudou:attendees m1 \| m2 -->/);
  assert.match(call.body.body, /### 決まったこと\n- A に決めた\n\n### 次までにやること\n- \[ \] やる（担当: m2）\n/);
  const bad = async (patch, re) => {
    await assert.rejects(saveMeeting(client, { owner: 'o', name: 'r', login: 'm1', title: 't', date: '2026-12-18', ...patch }), (e) => e instanceof ActionError && re.test(e.message));
  };
  await bad({ title: ' ' }, /会議の名前/);
  await bad({ date: '2026/12/18' }, /日付/);
  await bad({ attendees: ['bad name'] }, /ユーザー名/);
  await bad({ actions: [{ text: 'x', due: '12/20' }] }, /期限/);
  await bad({ notes: 'key ghp_' + 'a'.repeat(30) }, /秘密情報/);
});

test('会議メモを直す: 開いたあとにほかの人が直していたら止める', async () => {
  const gh = fakeGitHub();
  const client = await tokenClientFor(gh);
  await assert.rejects(
    saveMeeting(client, { owner: 'o', name: 'r', login: 'm2', number: 21, base: '2026-12-15T00:00:00Z', title: 't', date: '2026-12-16' }),
    (e) => e.status === 409 && /ほかの人/.test(e.message));
  const r = await saveMeeting(client, { owner: 'o', name: 'r', login: 'm2', number: 21, base: '2026-12-16T03:00:00Z', title: '定例（直し）', date: '2026-12-16',
    attendees: ['m1'], decisions: [], actions: [{ text: '料金を調べる', card: 14 }] });
  assert.equal(r.number, 21);
  assert.equal(gh.issues[21].title, '定例（直し）');
  assert.match(gh.issues[21].body, /- \[ \] 料金を調べる → #14\n/); // 作業カードとのつながりは残る
  assert.match(gh.issues[21].body, /で `@m2` が直しました/);
  await assert.rejects(saveMeeting(client, { owner: 'o', name: 'r', login: 'm2', number: 7, title: 't', date: '2026-12-16' }), /会議メモではありません/);
});

test('会議のやることを作業カードにする: 担当・期限・会議への印を付け、会議メモに番号を書き足し、担当に知らせる', async () => {
  const gh = fakeGitHub();
  const client = await tokenClientFor(gh);
  const r = await meetingToCard(client, { owner: 'o', name: 'r', login: 'm1', meeting: 21, index: 0, text: '案を 2 つ作る' });
  assert.equal(r.number, 11);
  assert.match(r.message, /作業カード #11 にしました（担当 @m2・採用待ち）/);
  const post = gh.calls.find((c) => c.method === 'POST' && c.url.endsWith('/repos/o/r/issues'));
  assert.deepEqual(post.body.labels, ['作業カード', '採用待ち']);
  assert.deepEqual(post.body.assignees, ['m2']);
  assert.equal(post.body.title, '案を 2 つ作る');
  assert.match(post.body.body, /<!-- kyoudou:due 2026-12-20 -->\n<!-- kyoudou:from-meeting 21 -->\n/);
  assert.match(post.body.body, /### 理由・背景\n会議メモ #21「12\/16 の定例」（2026年12月16日（水））で決まった「次までにやること」です。/);
  assert.match(post.body.body, /### 期限\n2026年12月20日（日）\n/);
  assert.match(gh.issues[21].body, /- \[ \] 案を 2 つ作る（担当: m2、期限: 2026-12-20） → #11\n- \[ \] 料金を調べる → #14\n/);
  const notice = gh.calls.find((c) => c.method === 'POST' && c.url.endsWith('/issues/11/comments'));
  assert.match(notice.body.body, /kyoudou:notice/);
  assert.match(notice.body.body, /担当は `@m2` さんです。期限は 2026年12月20日（日） です。/);
  // すでにカードになっているもの・見つからないもの
  await assert.rejects(meetingToCard(client, { owner: 'o', name: 'r', login: 'm1', meeting: 21, index: 1, text: '料金を調べる' }), /すでに作業カード #14/);
  await assert.rejects(meetingToCard(client, { owner: 'o', name: 'r', login: 'm1', meeting: 21, index: 5, text: 'ない' }), (e) => e.status === 409);
  await assert.rejects(meetingToCard(client, { owner: 'o', name: 'r', login: 'm1', meeting: 7, index: 0 }), /会議メモではありません/);
});

test('会議のやることを作業カードにする: 参加したリーダー本人だけが採用と同時に作れる', async () => {
  const send = async ({ login, attendees, permission = 'WRITE', ...labelOptions }) => {
    const gh = fakeGitHub({ viewer: login, permission, ...labelOptions });
    gh.issues[21].body = buildMeetingBody({ date: '2026-12-16', attendees,
      actions: [{ text: '調べる', assignee: 'm2' }], login: 'm1' });
    const cookie = await sessionCookie({ login });
    const res = await handle(req('/r/o/r/api/meeting-card', { method: 'POST', cookie, body: JSON.stringify({ meeting: 21, index: 0, text: '調べる' }),
      headers: { Origin: 'http://localhost:8787', 'X-Kyoudou-CSRF': 'csrf-token-123', 'Content-Type': 'application/json' } }), ENV, opts(gh));
    assert.equal(res.status, 200);
    const comments = gh.calls.filter((c) => c.method === 'POST' && c.url.endsWith('/issues/11/comments')).map((c) => c.body.body);
    return { issue: gh.issues[11], comments, message: (await res.json()).message };
  };
  const adopted = await send({ login: 'leader1', attendees: ['m1', 'Leader1'] });
  assert.deepEqual(adopted.issue.labels.map((l) => l.name), ['作業カード', '採用']);
  assert.match(adopted.message, /担当 @m2・採用）/);
  assert.match(adopted.comments[0], /<!-- kyoudou:decision adopt -->\n<!-- kyoudou:by-meeting #21 -->/);
  assert.match(adopted.comments[0], /会議に参加したリーダー（`@leader1`）がカードにしたため/);
  assert.match(adopted.comments[1], /会議に参加したリーダーがカードにしたため、「採用」から始めます/);

  for (const settings of [
    { login: 'member1', attendees: ['leader1', 'member1'] },
    { login: 'leader1', attendees: ['m1'] },
    { login: 'leader1', attendees: ['leader1'], permission: 'READ' },
  ]) {
    const waiting = await send(settings);
    assert.deepEqual(waiting.issue.labels.map((l) => l.name), ['作業カード', '採用待ち']);
    assert.match(waiting.message, /採用待ち/);
    assert.ok(!waiting.comments.some((body) => /kyoudou:decision/.test(body)));
  }
  const unlabeled = await send({ login: 'leader1', attendees: ['leader1'], dropLabels: true, canLabel: false });
  assert.match(unlabeled.message, /ラベルの確認が必要/);
  assert.ok(!unlabeled.comments.some((body) => /kyoudou:decision/.test(body)));
});

test('会議のやることを作業カードにする: 担当にできない人なら自分を担当にし、知らせは出さない', async () => {
  const gh = fakeGitHub();
  gh.issues[21].body = buildMeetingBody({ date: '2026-12-16', actions: [{ text: '調べる', assignee: 'ghost' }], login: 'm1' });
  const client = await tokenClientFor(gh);
  const r = await meetingToCard(client, { owner: 'o', name: 'r', login: 'm1', meeting: 21, index: 0, text: '調べる' });
  assert.match(r.message, /担当 @m1/);
  assert.match(r.message, /@ghost を担当にできなかった/);
  assert.ok(!gh.calls.some((c) => c.method === 'POST' && /\/comments$/.test(c.url)));
  // 作業カードは 1 枚だけ作る（担当にできるかを先に確かめる）
  const posts = gh.calls.filter((c) => c.method === 'POST' && c.url.endsWith('/repos/o/r/issues'));
  assert.equal(posts.length, 1);
  assert.deepEqual(posts[0].body.assignees, ['m1']);
});

test('ボードのデータに会議メモが入り、会議メモの API はリーダーでないメンバーも使える', async () => {
  const gh = fakeGitHub({ viewer: 'member1' });
  const { j } = await loadRepoJson(gh, await sessionCookie({ login: 'member1' }));
  assert.equal(j.data.meetings.length, 1);
  assert.equal(j.data.meetings[0].number, 21);
  assert.match(j.data.meetings[0].body, /kyoudou:meeting v1/);
  assert.equal(j.data.issues.length, 1); // 作業カードの一覧には会議メモは入らない
  const cookie = await sessionCookie({ login: 'member1' });
  const post = (path, body) => handle(req('/r/o/r/api/' + path, { method: 'POST', cookie, body: JSON.stringify(body),
    headers: { Origin: 'http://localhost:8787', 'X-Kyoudou-CSRF': 'csrf-token-123', 'Content-Type': 'application/json' } }), ENV, opts(gh));
  const r1 = await post('meeting', { title: '定例', date: '2026-12-18', attendees: ['member1'], decisions: ['決めた'], actions: [] });
  assert.equal(r1.status, 200);
  assert.equal((await r1.json()).number, 11);
  const r2 = await post('meeting-card', { meeting: 21, index: 0, text: '案を 2 つ作る' });
  assert.equal(r2.status, 200);
  assert.match((await r2.json()).message, /作業カード #12/);
  const r3 = await handle(req('/r/o/r/api/meeting', { method: 'POST', cookie, body: '{}', headers: { Origin: 'http://localhost:8787' } }), ENV, opts(gh));
  assert.equal(r3.status, 403); // 合言葉なし
});

test('ボードの画面の CSP: Google Fonts の文字の形だけを許す', async () => {
  const gh = fakeGitHub();
  const res = await handle(req('/', { cookie: await sessionCookie() }), ENV, opts(gh));
  const csp = res.headers.get('Content-Security-Policy');
  assert.match(csp, /style-src 'unsafe-inline' https:\/\/fonts\.googleapis\.com;/);
  assert.match(csp, /font-src https:\/\/fonts\.gstatic\.com;/);
  assert.match(csp, /connect-src 'self'/);
});

test('作業カードを出す: 期限を付けられ、正しくない日付は止める', async () => {
  const gh = fakeGitHub();
  const client = await tokenClientFor(gh);
  await createCard(client, { owner: 'o', name: 'r', title: 't', want: 'w', due: '2026-12-24', login: 'm1' });
  const call = gh.calls.find((c) => c.method === 'POST' && c.url.endsWith('/repos/o/r/issues'));
  assert.match(call.body.body, /<!-- kyoudou:due 2026-12-24 -->/);
  assert.match(call.body.body, /### 期限\n2026年12月24日（木）\n/);
  await assert.rejects(createCard(client, { owner: 'o', name: 'r', title: 't', want: 'w', due: '12/24', login: 'm1' }), /期限/);
});

test('会議のやることを作業カードにする: 書き足す直前に読み直すので、同時に直された会議メモでもほかの行を消さない', async () => {
  const gh = fakeGitHub();
  const client = await tokenClientFor(gh);
  // 作業カードを作っているあいだに、ほかの人が会議メモにやることを足した（行の順番も変わった）ことにする
  const orig = gh.fetchImpl;
  let injected = false;
  const fetchImpl = async (url, init = {}) => {
    const res = await orig(url, init);
    if (!injected && (init.method || 'GET') === 'POST' && String(url).endsWith('/repos/o/r/issues')) {
      injected = true;
      gh.issues[21].body = gh.issues[21].body.replace('### 次までにやること\n', '### 次までにやること\n- [ ] 新しく足したやること（担当: m1）\n');
    }
    return res;
  };
  const client2 = (await import('../src/github.js')).tokenClient('t', fetchImpl);
  const r = await meetingToCard(client2, { owner: 'o', name: 'r', login: 'm1', meeting: 21, index: 0, text: '案を 2 つ作る' });
  assert.equal(r.number, 11);
  assert.match(gh.issues[21].body, /- \[ \] 新しく足したやること（担当: m1）\n- \[ \] 案を 2 つ作る（担当: m2、期限: 2026-12-20） → #11\n- \[ \] 料金を調べる → #14\n/);
  assert.doesNotMatch(r.message, /書き足せませんでした/);
  void client;
});

test('会議のやることを、ほかのリポジトリの作業カードにする: 会議メモには owner/name#番号 で書き足す', async () => {
  const gh = fakeGitHub({ viewer: 'member1' });
  // 2 つめのリポジトリ o/r2（作業カードはこちらにできる）
  const r2 = { issues: {}, next: 31 };
  const orig = gh.fetchImpl;
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : undefined;
    const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });
    if (u.pathname.startsWith('/repos/o/r2/')) {
      gh.calls.push({ method, url: String(url), body });
      if (u.pathname === '/repos/o/r2/issues' && method === 'POST') {
        const n = r2.next++;
        r2.issues[n] = { number: n, state: 'open', title: body.title, body: body.body, labels: body.labels.map((name) => ({ name })), assignees: body.assignees.map((login) => ({ login })) };
        return json(r2.issues[n], 201);
      }
      if (/^\/repos\/o\/r2\/assignees\//.test(u.pathname)) return new Response(null, { status: 204 });
      if (/^\/repos\/o\/r2\/labels\//.test(u.pathname)) return json({ name: 'x' });
      if (/^\/repos\/o\/r2\/issues\/\d+\/comments$/.test(u.pathname)) return json({ id: 2 }, 201);
      return json({ message: 'Not Found (fake r2)' }, 404);
    }
    return orig(url, init);
  };
  const o = { fetch: fetchImpl, boardHtml: BOARD_HTML, sleep: async () => {} };
  const cookie = await sessionCookie({ login: 'member1' });
  const post = (body) => handle(req('/r/o/r/api/meeting-card', { method: 'POST', cookie, body: JSON.stringify(body),
    headers: { Origin: 'http://localhost:8787', 'X-Kyoudou-CSRF': 'csrf-token-123', 'Content-Type': 'application/json' } }), ENV, o);
  const res = await post({ meeting: 21, index: 0, text: '案を 2 つ作る', to: 'o/r2' });
  const j = await res.json();
  assert.equal(res.status, 200, j.message);
  assert.equal(j.number, 31);
  assert.equal(j.repo, 'o/r2');
  assert.match(j.message, /リポジトリ o\/r2 の作業カード #31/);
  // 作業カードは o/r2 に、会議メモ（o/r の #21）への目印付きでできる
  assert.match(r2.issues[31].body, /<!-- kyoudou:from-meeting o\/r#21 -->/);
  assert.match(r2.issues[31].body, /会議メモ o\/r#21「12\/16 の定例」/);
  assert.deepEqual(r2.issues[31].assignees.map((a) => a.login), ['m2']);
  // 会議メモの行には「→ o/r2#31」
  assert.match(gh.issues[21].body, /- \[ \] 案を 2 つ作る（担当: m2、期限: 2026-12-20） → o\/r2#31\n/);
  // 担当（m2）へのお知らせは、作業カードのある o/r2 に書く
  assert.ok(gh.calls.some((c) => c.method === 'POST' && c.url.endsWith('/repos/o/r2/issues/31/comments')));
  // 2 回目は「もう作業カードになっている」で止まる
  const again = await post({ meeting: 21, index: 0, text: '案を 2 つ作る', to: 'o/r2' });
  assert.equal(again.status, 409);
  assert.match((await again.json()).message, /o\/r2#31/);
  // 出す先の指定がおかしいときは止める
  const bad = await post({ meeting: 21, index: 0, text: '案を 2 つ作る', to: '../x' });
  assert.equal(bad.status, 400);
});

test('ボードのデータに、自動マージの設定が入る（既定はオフ）', async () => {
  const load = async (gh) => (await loadRepoJson(gh, await sessionCookie({ login: 'member1' }))).j.data;
  assert.equal((await load(fakeGitHub({ viewer: 'member1' }))).autoMerge, 'off');
  assert.equal((await load(fakeGitHub({ viewer: 'member1', configExtra: 'auto_merge=adopted\nauto_merge_check=npm test\n' }))).autoMerge, 'adopted');
});

// ---------------------------------------------------------------------
// リポジトリのアイコン
// ---------------------------------------------------------------------
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

test('リポジトリのアイコン: よくある置き場所から探し、ホームに URL を渡す', async () => {
  const gh = fakeGitHub({ iconFiles: { 'favicon.svg': { b64: Buffer.from('<svg/>').toString('base64') }, 'public/icons/icon-192.png': { b64: PNG, oid: 'aaaabbbbccccdddd' } } });
  const { W } = await loadTeamJs(gh, await sessionCookie());
  // 並びの先にある icon-192.png を使う。版（oid）の頭 12 文字が URL に入る
  assert.equal(W.teams[0].repos[0].icon, '/icon/o/r?p=public%2Ficons%2Ficon-192.png&v=aaaabbbbcccc');
});

test('リポジトリのアイコン: icon= で場所を指定できる。none なら出さない。指定の場所になければ、よくある置き場所のもの', async () => {
  const files = { 'assets/logo.png': { b64: PNG, oid: '1111222233334444' }, 'icon.svg': { b64: Buffer.from('<svg/>').toString('base64'), oid: '9999888877776666' } };
  let { W } = await loadTeamJs(fakeGitHub({ configExtra: 'icon=assets/logo.png', iconFiles: files }), await sessionCookie());
  assert.equal(W.teams[0].repos[0].icon, '/icon/o/r?p=assets%2Flogo.png&v=111122223333');
  ({ W } = await loadTeamJs(fakeGitHub({ configExtra: 'icon=none', iconFiles: files }), await sessionCookie()));
  assert.equal(W.teams[0].repos[0].icon, '');
  ({ W } = await loadTeamJs(fakeGitHub({ configExtra: 'icon=assets/nothing.png', iconFiles: files }), await sessionCookie()));
  assert.equal(W.teams[0].repos[0].icon, '/icon/o/r?p=icon.svg&v=999988887777');
  // 見つからなければ空（画面は頭文字を出す）
  ({ W } = await loadTeamJs(fakeGitHub(), await sessionCookie()));
  assert.equal(W.teams[0].repos[0].icon, '');
});

test('リポジトリのアイコン: 画像を渡す。ログインが要り、画像の場所しか読まず、SVG のスクリプトは動かさない', async () => {
  const gh = fakeGitHub({ iconFiles: { 'public/icons/icon-192.png': { b64: PNG }, 'icon.svg': { b64: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString('base64') }, 'big.png': { b64: PNG, size: 400 * 1024 } } });
  const cookie = await sessionCookie();
  assert.equal((await handle(req('/icon/o/r?p=public/icons/icon-192.png'), ENV, opts(gh))).status, 401);
  for (const bad of ['../secret.png', '.kyoudou/config', 'a/../b.png', '/etc/x.png', 'README.md']) {
    assert.equal((await handle(req('/icon/o/r?p=' + encodeURIComponent(bad), { cookie }), ENV, opts(gh))).status, 400, bad);
  }
  const png = await handle(req('/icon/o/r?p=public/icons/icon-192.png&v=abc', { cookie }), ENV, opts(gh));
  assert.equal(png.status, 200);
  assert.equal(png.headers.get('Content-Type'), 'image/png');
  assert.match(png.headers.get('Cache-Control'), /^private, max-age=\d+$/);
  assert.deepEqual(Buffer.from(await png.arrayBuffer()), Buffer.from(PNG, 'base64'));
  const svg = await handle(req('/icon/o/r?p=icon.svg', { cookie }), ENV, opts(gh));
  assert.equal(svg.headers.get('Content-Type'), 'image/svg+xml');
  assert.match(svg.headers.get('Content-Security-Policy'), /sandbox/);
  assert.match(svg.headers.get('Content-Security-Policy'), /default-src 'none'/);
  assert.equal(svg.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.equal((await handle(req('/icon/o/r?p=big.png', { cookie }), ENV, opts(gh))).status, 404);
  assert.equal((await handle(req('/icon/o/r?p=none.png', { cookie }), ENV, opts(gh))).status, 404);
});


// ---------------------------------------------------------------------
// メンバーの表示（名前・色）と、メンバー（一覧・招待）
// ---------------------------------------------------------------------
// fakeGitHub に、メンバー・表示の Issue・招待の受け答えを足す
function memberGitHub({ admin = false, collabs = [['leader1', 'ADMIN'], ['m1', 'WRITE']], ...rest } = {}) {
  const base = fakeGitHub(rest);
  const issues = new Map(); // 表示の Issue
  let nextId = 500, nextNum = 40;
  const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });
  async function fetchImpl(url, init = {}) {
    const u = new URL(url), method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : undefined;
    const login = /Bearer (\S+)/.exec(new Headers(init.headers).get('Authorization') || '')[1] === 'ghu_m1' ? 'm1' : 'leader1';
    if (u.pathname === '/graphql') {
      const q = body.query;
      if (q.includes('collaborators(first: 100)')) {
        base.calls.push({ method, url: String(url), body });
        return json({ data: { repository: { collaborators: { edges: collabs.map(([l, p]) => ({ permission: p, node: { login: l } })) } } } });
      }
      if (q.includes('states: [OPEN, CLOSED]')) {
        base.calls.push({ method, url: String(url), body });
        return json({ data: { repository: { issues: { nodes: [...issues.values()].map((i) => ({ number: i.number, body: i.body,
          comments: { nodes: i.comments.map((c) => ({ author: { login: c.user.login }, body: c.body, updatedAt: '2026-12-16T00:00:00Z' })) } })) } } } });
      }
      if (q.includes('people: collaborators')) {
        const r = await base.fetchImpl(url, init);
        const d = await r.json();
        for (const k of Object.keys(d.data)) d.data[k].people = { nodes: [{ login: 'leader1' }, { login: 'old-friend' }] };
        return json(d);
      }
      return base.fetchImpl(url, init);
    }
    base.calls.push({ method, url: String(url), body });
    let m;
    if (u.pathname === '/repos/o/r/invitations') return admin ? json([{ invitee: { login: 'new-one' }, created_at: '2026-12-15T00:00:00Z' }]) : json({ message: 'Resource not accessible by integration' }, 403);
    if ((m = /^\/repos\/o\/r\/collaborators\/([^/]+)$/.exec(u.pathname)) && method === 'PUT') {
      if (!admin) return json({ message: 'Resource not accessible by integration' }, 403);
      return m[1] === 'ghost' ? json({ message: 'Not Found' }, 404) : m[1] === 'm1' ? new Response(null, { status: 204 }) : json({ id: 9, invitee: { login: m[1] } }, 201);
    }
    if (u.pathname === '/repos/o/r/issues' && method === 'GET') return json([...issues.values()]);
    if (u.pathname === '/repos/o/r/issues' && method === 'POST' && (body.labels || []).includes('共同作業ボード')) {
      const i = { number: nextNum++, title: body.title, body: body.body, labels: body.labels.map((name) => ({ name })), state: 'open', comments: [] };
      issues.set(i.number, i);
      return json(i, 201);
    }
    if ((m = /^\/repos\/o\/r\/issues\/(\d+)$/.exec(u.pathname)) && issues.has(+m[1])) {
      if (method === 'PATCH' && body.state) issues.get(+m[1]).state = body.state;
      return json(issues.get(+m[1]));
    }
    if ((m = /^\/repos\/o\/r\/issues\/(\d+)\/comments$/.exec(u.pathname)) && issues.has(+m[1])) {
      const i = issues.get(+m[1]);
      if (method === 'POST') { const c = { id: nextId++, user: { login }, body: body.body }; i.comments.push(c); return json(c, 201); }
      return json(i.comments);
    }
    if ((m = /^\/repos\/o\/r\/issues\/comments\/(\d+)$/.exec(u.pathname)) && method === 'PATCH') {
      for (const i of issues.values()) for (const c of i.comments) if (c.id === +m[1]) { c.body = body.body; return json(c); }
      return json({ message: 'Not Found' }, 404);
    }
    base.calls.pop();
    return base.fetchImpl(url, init);
  }
  return { fetchImpl, calls: base.calls, issues };
}
const apiPost = async (gh, path, payload, cookie) => handle(req(path, { method: 'POST', cookie: cookie || await sessionCookie(),
  headers: { Origin: 'http://localhost:8787', 'X-Kyoudou-CSRF': 'csrf-token-123', 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }), ENV, opts(gh));

test('メンバーの表示: 表示の Issue を作って閉じ、自分のコメントに残す。2 回目は同じコメントを直す', async () => {
  const gh = memberGitHub();
  let r = await (await apiPost(gh, '/r/o/r/api/profile', { displayName: ' みずの <b> ', color: '#2F6FD6', mark: ' 水 <野>x ' })).json();
  assert.equal(r.ok, true, r.message);
  const [issue] = [...gh.issues.values()];
  assert.equal(issue.state, 'closed');
  assert.match(issue.body, /<!-- kyoudou:profiles -->/);
  assert.equal(issue.comments.length, 1);
  // アイコンの文字は、空白と記号を除いて 2 文字まで
  assert.match(issue.comments[0].body, /<!-- kyoudou:profile -->\n\*\*表示名\*\*: みずの b\n\*\*色\*\*: #2f6fd6\n\*\*アイコン\*\*: 水野\n/);
  r = await (await apiPost(gh, '/r/o/r/api/profile', { displayName: 'みず', color: '' })).json();
  assert.equal(r.ok, true);
  assert.equal(gh.issues.size, 1);
  assert.equal(issue.comments.length, 1);
  assert.match(issue.comments[0].body, /\*\*表示名\*\*: みず\n\*\*色\*\*: \n\*\*アイコン\*\*: \n/);
  assert.equal((await (await apiPost(gh, '/r/o/r/api/profile', { displayName: 'x', color: 'red' })).json()).ok, false);
  // ほかの人（m1）は、自分のコメントを別に残す
  await apiPost(gh, '/r/o/r/api/profile', { displayName: 'エム', color: '#d93f45' }, await sessionCookie({ login: 'm1', at: 'ghu_m1' }));
  assert.equal(issue.comments.length, 2);
  // リポジトリのデータに、表示とメンバーが入る
  const { j } = await loadRepoJson(gh, await sessionCookie());
  assert.deepEqual(j.data.profiles.map((x) => x.login), ['leader1', 'm1']);
  assert.deepEqual(j.data.members, [{ login: 'leader1', permission: 'admin' }, { login: 'm1', permission: 'write' }]);
  assert.equal(j.data.invitations, null); // GitHub App に Administration がないと読めない
});

test('メンバーを招待する: リーダーだけ。GitHub App に権限がないときは、AI に頼むよう案内する', async () => {
  let gh = memberGitHub();
  let r = await (await apiPost(gh, '/r/o/r/api/member', { login: 'old-friend' })).json();
  assert.equal(r.ok, false);
  assert.match(r.message, /Administration/);
  assert.match(r.message, /@old-friend をメンバーに追加して/);
  gh = memberGitHub({ admin: true });
  r = await (await apiPost(gh, '/r/o/r/api/member', { login: '@old-friend' })).json();
  assert.equal(r.ok, true, r.message);
  assert.match(r.message, /招待を送りました/);
  assert.ok(gh.calls.some((c) => c.method === 'PUT' && c.url.endsWith('/repos/o/r/collaborators/old-friend')));
  assert.match((await (await apiPost(gh, '/r/o/r/api/member', { login: 'm1' })).json()).message, /すでに/);
  assert.match((await (await apiPost(gh, '/r/o/r/api/member', { login: 'ghost' })).json()).message, /見つかりません/);
  assert.match((await (await apiPost(gh, '/r/o/r/api/member', { login: 'bad name' })).json()).message, /ユーザー名/);
  // リーダーでない人は招待できない
  r = await (await apiPost(gh, '/r/o/r/api/member', { login: 'old-friend' }, await sessionCookie({ login: 'm1', at: 'ghu_m1' }))).json();
  assert.equal(r.ok, false);
  assert.match(r.message, /リーダー/);
  // 招待中の人も読める
  const { j } = await loadRepoJson(gh, await sessionCookie());
  assert.deepEqual(j.data.invitations, [{ login: 'new-one', createdAt: '2026-12-15T00:00:00Z' }]);
});

test('プロジェクトの一覧に、リポジトリのメンバー（前に一緒だった人を出すため）が入る', async () => {
  const gh = memberGitHub();
  const { W } = await loadTeamJs(gh, await sessionCookie());
  assert.deepEqual(W.teams[0].repos[0].people, ['leader1', 'old-friend']);
});

test('作業カードの作業者: 足す・外す。作業者にできない人は知らせる', async () => {
  const base = fakeGitHub();
  const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });
  const gh = { calls: base.calls, async fetchImpl(url, init = {}) {
    const u = new URL(url), method = init.method || 'GET', m = /^\/repos\/o\/r\/issues\/(\d+)\/assignees$/.exec(u.pathname);
    if (!m) return base.fetchImpl(url, init);
    const body = JSON.parse(init.body);
    base.calls.push({ method, url: String(url), body });
    const it = base.issues[m[1]];
    if (method === 'POST') for (const l of body.assignees) if (l !== 'outsider' && !it.assignees.some((x) => x.login === l)) it.assignees.push({ login: l });
    if (method === 'DELETE') it.assignees = it.assignees.filter((x) => !body.assignees.includes(x.login));
    return json(it, method === 'POST' ? 201 : 200);
  } };
  let r = await (await apiPost(gh, '/r/o/r/api/workers', { card: 7, add: ['@m2'] })).json();
  assert.equal(r.ok, true, r.message);
  assert.deepEqual(r.workers, ['m1', 'm2']);
  r = await (await apiPost(gh, '/r/o/r/api/workers', { card: 7, add: ['outsider'] })).json();
  assert.match(r.message, /@outsider は作業者にできませんでした/);
  r = await (await apiPost(gh, '/r/o/r/api/workers', { card: 7, remove: ['m1'] })).json();
  assert.deepEqual(r.workers, ['m2']);
  assert.equal((await (await apiPost(gh, '/r/o/r/api/workers', { card: 7, add: ['bad name'] })).json()).ok, false);
  assert.equal((await (await apiPost(gh, '/r/o/r/api/workers', { card: 99, add: ['m2'] })).json()).ok, false); // 作業カードでない
  assert.equal((await (await apiPost(gh, '/r/o/r/api/workers', { card: 7 })).json()).ok, false);
});

test('自分あての招待: ホームに渡し、共同作業ボードの中で承認できる。権限がないときは GitHub で承認するよう案内する', async () => {
  for (const admin of [true, false]) {
    const base = fakeGitHub();
    const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });
    const accepted = [];
    const gh = { calls: base.calls, async fetchImpl(url, init = {}) {
      const u = new URL(url), method = init.method || 'GET';
      if (u.pathname === '/user/repository_invitations') {
        if (!admin) return json({ message: 'Resource not accessible by integration' }, 403);
        return json([{ id: 31, expired: false, created_at: '2026-12-15T00:00:00Z', inviter: { login: 'leader1' }, repository: { full_name: 'o/new-app', name: 'new-app', owner: { login: 'o' } } },
          { id: 32, expired: true, repository: { full_name: 'o/old', name: 'old', owner: { login: 'o' } } }]);
      }
      const m = /^\/user\/repository_invitations\/(\d+)$/.exec(u.pathname);
      if (m && method === 'PATCH') {
        if (!admin) return json({ message: 'Resource not accessible by integration' }, 403);
        accepted.push(+m[1]);
        return new Response(null, { status: 204 });
      }
      return base.fetchImpl(url, init);
    } };
    const { W } = await loadTeamJs(gh, await sessionCookie());
    const post = async (payload, headers = {}) => handle(req('/api/invite/accept', { method: 'POST', cookie: await sessionCookie(),
      headers: { Origin: 'http://localhost:8787', 'X-Kyoudou-CSRF': 'csrf-token-123', ...headers }, body: JSON.stringify(payload) }), ENV, opts(gh));
    if (admin) {
      assert.deepEqual(W.invites, [{ id: 31, key: 'o/new-app', owner: 'o', name: 'new-app', inviter: 'leader1', createdAt: '2026-12-15T00:00:00Z', url: 'https://github.com/o/new-app/invitations' }]);
      const r = await (await post({ id: 31 })).json();
      assert.equal(r.ok, true, r.message);
      assert.equal(r.key, 'o/new-app');
      assert.deepEqual(accepted, [31]);
      assert.match((await (await post({ id: 99 })).json()).message, /見つかりません/);
      assert.equal((await post({ id: 31 }, { 'X-Kyoudou-CSRF': 'wrong' })).status, 403);
    } else {
      assert.deepEqual(W.invites, []);
      const r = await (await post({ id: 31 })).json();
      assert.equal(r.ok, false);
      assert.match(r.message, /GitHub から届いた招待/);
    }
  }
});

// ---------------------------------------------------------------------
// リーダーを変える
// ---------------------------------------------------------------------
function leaderGitHub({ protect = false, perms = { leader1: 'admin', m1: 'write', m3: 'read' }, ...rest } = {}) {
  const base = fakeGitHub(rest);
  const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });
  const store = { config: 'project_name=テスト\nleader=leader1\nmain_branch=main\nauto_merge=off\n', puts: [] };
  async function fetchImpl(url, init = {}) {
    const u = new URL(url), method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : undefined;
    let m;
    if ((m = /^\/repos\/o\/r\/collaborators\/([^/]+)\/permission$/.exec(u.pathname))) {
      base.calls.push({ method, url: String(url) });
      return perms[m[1]] ? json({ permission: perms[m[1]] }) : json({ message: 'Not Found' }, 404);
    }
    if (u.pathname === '/repos/o/r/contents/.kyoudou/config') {
      base.calls.push({ method, url: String(url), body });
      if (method === 'GET') return json({ sha: 'sha-1', content: Buffer.from(store.config, 'utf8').toString('base64').replace(/(.{60})/g, '$1\n') });
      if (protect && body.branch === 'main') return json({ message: 'Repository rule violations found' }, 409);
      store.puts.push({ ...body, text: Buffer.from(body.content, 'base64').toString('utf8') });
      return json({ content: { sha: 'sha-2' } }, 200);
    }
    if (u.pathname === '/repos/o/r/git/ref/heads/main') return json({ object: { sha: 'main-sha' } });
    if (u.pathname === '/repos/o/r/git/refs' && method === 'POST') { base.calls.push({ method, url: String(url), body }); return json({ ref: body.ref }, 201); }
    if (u.pathname === '/repos/o/r/pulls' && method === 'POST') { base.calls.push({ method, url: String(url), body }); return json({ number: 55 }, 201); }
    return base.fetchImpl(url, init);
  }
  return { fetchImpl, calls: base.calls, store };
}

test('設定の行の差し替え: あれば差し替え、なければ足す。ほかの行は変えない', () => {
  assert.equal(setConfigLine('a=1\r\nleader=x\r\nb=2\r\n', 'leader', 'y,z'), 'a=1\nleader=y,z\nb=2\n');
  assert.equal(setConfigLine('a=1', 'leader', 'y'), 'a=1\nleader=y\n');
  assert.equal(setConfigLine('', 'leader', 'y'), 'leader=y\n');
});

test('リーダーを変える: いまのリーダーが、書き込めるメンバーに交代・追加できる。main の設定を直す', async () => {
  const gh = leaderGitHub();
  let r = await (await apiPost(gh, '/r/o/r/api/leader', { leaders: ['@m1'] })).json();
  assert.equal(r.ok, true, r.message);
  assert.match(r.message, /リーダーを @m1 にしました/);
  assert.equal(gh.store.puts.length, 1);
  assert.equal(gh.store.puts[0].branch, 'main');
  assert.equal(gh.store.puts[0].sha, 'sha-1');
  assert.equal(gh.store.puts[0].text, 'project_name=テスト\nleader=m1\nmain_branch=main\nauto_merge=off\n');
  assert.ok(!/@/.test(gh.store.puts[0].message), 'コミットの文に @ を書かない');
  assert.deepEqual(gh.store.puts[0].author, { name: 'leader1', email: '42+leader1@users.noreply.github.com' }, 'コミットの名前は GitHub のユーザー名と noreply');
  assert.deepEqual(gh.store.puts[0].committer, gh.store.puts[0].author);
  r = await (await apiPost(gh, '/r/o/r/api/leader', { leaders: ['leader1', 'm1'] })).json();
  assert.equal(r.ok, true, r.message);
  assert.match(gh.store.puts[1].text, /^leader=leader1,m1$/m);
  // 同じなら何もしない
  r = await (await apiPost(gh, '/r/o/r/api/leader', { leaders: ['LEADER1'] })).json();
  assert.match(r.message, /すでに/);
  assert.equal(gh.store.puts.length, 2);
});

test('リーダーを変える: 書き込めない人・知らない人・空は止め、リーダーでも管理者でもない人は変えられない', async () => {
  let gh = leaderGitHub();
  for (const [leaders, re] of [[['m3'], /ファイルを変えられるメンバー.*だけ.*@m3/], [['nobody'], /@nobody/], [[], /1 人以上/], [['bad name'], /ユーザー名ではありません/]]) {
    const r = await (await apiPost(gh, '/r/o/r/api/leader', { leaders })).json();
    assert.equal(r.ok, false);
    assert.match(r.message, re);
  }
  assert.equal(gh.store.puts.length, 0);
  // m1（書き込めるメンバー、リーダーでない）
  gh = leaderGitHub({ permission: 'WRITE' });
  const r = await (await apiPost(gh, '/r/o/r/api/leader', { leaders: ['m1'] }, await sessionCookie({ login: 'm1', at: 'ghu_m1' }))).json();
  assert.equal(r.ok, false);
  assert.match(r.message, /いまのリーダー（@leader1）か、リポジトリの管理者だけ/);
  assert.equal(gh.store.puts.length, 0);
});

test('リーダーを変える: リーダーがいなくなっても、管理者は変えられる。main が保護されていればプルリクエストにする', async () => {
  let gh = leaderGitHub({ leader: 'gone' });
  let r = await (await apiPost(gh, '/r/o/r/api/leader', { leaders: ['m1'] })).json();
  assert.equal(r.ok, true, r.message);
  gh = leaderGitHub({ protect: true });
  r = await (await apiPost(gh, '/r/o/r/api/leader', { leaders: ['m1'] })).json();
  assert.equal(r.ok, true, r.message);
  assert.match(r.message, /プルリクエスト #55/);
  assert.equal(gh.store.puts.length, 1);
  assert.match(gh.store.puts[0].branch, /^kyoudou-config-/);
  const pr = gh.calls.find((c) => c.method === 'POST' && c.url.endsWith('/repos/o/r/pulls'));
  assert.equal(pr.body.base, 'main');
  assert.ok(!/(^|[^`])@m1/.test(pr.body.body), 'プルリクエストの文に、メールになる @ を書かない');
});

test('ロゴ: ボードの画面とログインの画面で、同じ絵の作り方を使う', () => {
  const board = fs.readFileSync(new URL('../../kit/.kyoudou/board/index.html', import.meta.url), 'utf8');
  const logo = fs.readFileSync(new URL('../src/logo.js', import.meta.url), 'utf8');
  const part = (s) => {
    const a = s.indexOf('// ロゴ（ここから）'), b = s.indexOf('// ロゴ（ここまで）');
    assert.ok(a >= 0 && b > a, '「ロゴ（ここから）」と「ロゴ（ここまで）」の印がある');
    return s.slice(a, b).split('\n').map((l) => l.trim()).join('\n');
  };
  assert.equal(part(board), part(logo), 'ボードの「ロゴ」の部分を、web/src/logo.js と同じにする');
  // ボードの部分を動かしても、同じ絵になる
  const boardKnot = new Function(part(board) + '\nreturn knotSvg;')();
  for (const o of [{}, { size: 34, id: 'knl' }, { size: 96, id: 'knw', shift: 120 }, { bg: false }]) assert.equal(boardKnot(o), knotSvg(o));
});

test('ロゴ: 部品の名前は id ごとに分かれ、同じ画面に 2 つ置ける。交差点ごとに切れ目を入れ、色をずらしても形は変わらない', () => {
  const ids = (s) => [...s.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
  const a = knotSvg({ id: 'knl' }), b = knotSvg({ id: 'knw' });
  const ia = ids(a), ib = ids(b);
  assert.equal(new Set(ia).size, ia.length);
  assert.ok(ia.every((x) => x.startsWith('knl')) && ib.every((x) => x.startsWith('knw')));
  assert.ok(!ia.some((x) => ib.includes(x)));
  for (const m of a.matchAll(/(?:href="#|url\(#)([^")]+)/g)) assert.ok(ia.includes(m[1]), m[1]); // 参照先がすべてある
  assert.equal((a.match(/<mask /g) || []).length, KNOT.cross.length);
  assert.match(a, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="100" height="100" viewBox="0 0 100 100" aria-hidden="true">/);
  assert.ok(!knotSvg({ bg: false }).includes('<rect'));
  const c = knotSvg({ id: 'knl', shift: 90 });
  assert.notEqual(c, a);
  assert.equal(c.replace(/stroke="hsl\([^"]*\)"/g, ''), a.replace(/stroke="hsl\([^"]*\)"/g, ''));
});

test('ログインの画面: タブの絵と左上の絵に、共同作業ボードのロゴを使う', async () => {
  const html = await (await handle(req('/'), ENV, opts(fakeGitHub()))).text();
  assert.match(FAVICON, /^data:image\/svg\+xml,%3Csvg%20/);
  assert.ok(html.includes(`<link rel="icon" href="${FAVICON}">`));
  assert.ok(html.includes(`<div class="brand">${knotSvg({ size: 40, id: 'knl' })}<div>共同作業ボード`));
});
