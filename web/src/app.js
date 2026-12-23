// 共同作業ボード Web 版の本体。
// Cloudflare Workers（src/index.js）でも、手元の Node.js（scripts/dev.mjs）でも、同じ handle() を使う。
//
//   /                           ログイン前: 案内 ／ ログイン後: プロジェクトのホーム（kit/.kyoudou/board/index.html をそのまま使う）
//   /data.js                    ホームが読む、プロジェクトとリポジトリの一覧
//   /auth/login                 GitHub でログイン（GitHub App のユーザー認可）
//   /auth/callback              GitHub から戻ってくる場所
//   /auth/logout   (POST)       ログアウト
//   /api/invite/accept (POST)   自分あての招待を承認する（招待された人がボードの中で参加する）
//   /r/<owner>/<repo>/          前の版の URL。ホームのそのリポジトリへ移す（/?r=<owner>/<repo>）
//   /r/<owner>/<repo>/data.json リポジトリごとのデータ（ログインした人の権限で GitHub から読む）
//   /r/<owner>/<repo>/api/decide, /api/merge, /api/merge-kit  (POST)  リーダーの操作
//   /r/<owner>/<repo>/api/card                (POST)  作業カードを出す（だれでも）
//   /r/<owner>/<repo>/api/notice              (POST)  担当者（と、その AI）に知らせる（だれでも）
//   /r/<owner>/<repo>/api/meeting             (POST)  会議メモを記録する・直す（だれでも）
//   /r/<owner>/<repo>/api/meeting-card        (POST)  会議のやることを作業カードにする（だれでも）
//   /r/<owner>/<repo>/api/profile             (POST)  自分の表示（名前・色）を残す（だれでも）
//   /r/<owner>/<repo>/api/member              (POST)  メンバーを招待する（リーダー）
//   /r/<owner>/<repo>/api/workers             (POST)  作業カードの作業者を足す・外す（だれでも）
//   /r/<owner>/<repo>/api/leader              (POST)  リーダーを変える（いまのリーダーか、リポジトリの管理者）
//   /icon/<owner>/<repo>?p=<パス>&v=<版>       リポジトリのアイコン（ログインした人の権限で GitHub から読む。src/icon.js）

import { parseConfig, cfg, leadersOf, isLeader, parseKitVersion, kitUpdateFor } from './config.js';
import { ICON_CANDIDATES, ICON_MAX_BYTES, iconPathOk, iconType, blobFields, pickBlob, iconUrl } from './icon.js';
import { seal, unseal, randomToken, parseCookies, serializeCookie, sha256b64, sha256b64url, safeEqual } from './session.js';
import { tokenClient, oauthToken, GitHubError } from './github.js';
import { buildBoardData, loadMeta } from './board-data.js';
import { decide, merge, mergeKit, createCard, sendNotice, saveMeeting, meetingToCard, saveProfile, inviteMember, setLeaders, setWorkers, listMyInvites, acceptInvite, ActionError } from './actions.js';
import { landingPage, messagePage, setupNeededPage } from './pages.js';

export const VERSION = '0.2.0';
const SESSION_MAX_AGE = 60 * 60 * 24 * 30; // 30 日
const REQUIRED_ENV = ['GITHUB_APP_CLIENT_ID', 'GITHUB_APP_CLIENT_SECRET', 'SESSION_SECRET'];
const WRITE_PERMS = ['ADMIN', 'MAINTAIN', 'WRITE'];

export async function handle(request, env, opts = {}) {
  try {
    return await route(request, env || {}, opts);
  } catch (e) {
    console.error('kyoudou-board:', (e && e.stack) || e);
    return htmlRes(messagePage({
      title: 'うまく表示できませんでした',
      message: '時間をおいて、もう一度開いてください。何度も続くときは、共同作業ボードを管理している人に伝えてください。',
    }), 500);
  }
}

async function route(request, env, opts) {
  const url = new URL(request.url);
  const pub = env.PUBLIC_URL ? new URL(env.PUBLIC_URL) : null;
  // 決まった URL（PUBLIC_URL）以外で開かれたら、そちらへ移す（ログインの戻り先とクッキーをそろえるため）
  if (pub && pub.origin !== url.origin && (request.method === 'GET' || request.method === 'HEAD')) {
    return redirect(pub.origin + url.pathname + url.search);
  }
  const ctx = {
    request,
    env,
    url,
    origin: pub ? pub.origin : url.origin,
    secure: (pub ? pub.protocol : url.protocol) === 'https:',
    fetch: opts.fetch || ((...a) => fetch(...a)),
    boardHtml: opts.boardHtml || '',
    // 公開した版のキットの .kyoudou/version（いちばん新しい版として、各リポジトリの版と比べる）
    kitLatest: parseKitVersion(opts.kitVersion || ''),
    sleep: opts.sleep,
  };
  const missing = REQUIRED_ENV.filter((k) => !env[k]);
  if (missing.length) return htmlRes(setupNeededPage(missing), 503);

  const p = url.pathname;
  const m = request.method;
  if (p === '/healthz') return new Response('ok', { headers: baseHeaders({ 'Content-Type': 'text/plain; charset=utf-8' }) });
  if (p === '/' && m === 'GET') return home(ctx);
  if (p === '/data.js' && m === 'GET') return teamData(ctx);
  if (p === '/auth/login' && m === 'GET') return login(ctx);
  if (p === '/auth/callback' && m === 'GET') return callback(ctx);
  if (p === '/auth/logout' && m === 'POST') return logout(ctx);
  if (p === '/api/invite/accept' && m === 'POST') return acceptInviteApi(ctx);

  const ic = /^\/icon\/([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]{1,100})$/.exec(p);
  if (ic && ic[2] !== '.' && ic[2] !== '..' && m === 'GET') return repoIcon(ctx, { owner: ic[1], name: ic[2] });

  const r = /^\/r\/([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]{1,100})(\/.*)?$/.exec(p);
  if (r && r[2] !== '.' && r[2] !== '..') {
    const repo = { owner: r[1], name: r[2], base: `/r/${r[1]}/${r[2]}/` };
    const rest = r[3] || '';
    // 前の版のボードの URL。#card/12 などの続き（#…）は、ブラウザがそのまま持っていく
    if ((rest === '' || rest === '/') && m === 'GET') return redirect('/?r=' + encodeURIComponent(`${repo.owner}/${repo.name}`));
    if (rest === '/data.json' && m === 'GET') return repoData(ctx, repo);
    if (rest === '/api/decide' && m === 'POST') return apiAction(ctx, repo, 'decide');
    if (rest === '/api/merge' && m === 'POST') return apiAction(ctx, repo, 'merge');
    if (rest === '/api/merge-kit' && m === 'POST') return apiAction(ctx, repo, 'merge-kit');
    if (rest === '/api/card' && m === 'POST') return apiAction(ctx, repo, 'card');
    if (rest === '/api/notice' && m === 'POST') return apiAction(ctx, repo, 'notice');
    if (rest === '/api/meeting' && m === 'POST') return apiAction(ctx, repo, 'meeting');
    if (rest === '/api/meeting-card' && m === 'POST') return apiAction(ctx, repo, 'meeting-card');
    if (rest === '/api/profile' && m === 'POST') return apiAction(ctx, repo, 'profile');
    if (rest === '/api/member' && m === 'POST') return apiAction(ctx, repo, 'member');
    if (rest === '/api/workers' && m === 'POST') return apiAction(ctx, repo, 'workers');
    if (rest === '/api/leader' && m === 'POST') return apiAction(ctx, repo, 'leader');
  }
  return htmlRes(messagePage({ title: 'ページが見つかりません', message: 'URL を確かめてください。', links: [['ホームへ', '/']] }), 404);
}

// ---------------------------------------------------------------------
// ログイン状態（暗号化したクッキー）
// ---------------------------------------------------------------------
const sessionName = (ctx) => (ctx.secure ? '__Host-ky_session' : 'ky_session');
const stateName = (ctx) => (ctx.secure ? '__Secure-ky_oauth' : 'ky_oauth');

function cookies(ctx) {
  if (!ctx.cookies) ctx.cookies = parseCookies(ctx.request.headers.get('Cookie'));
  return ctx.cookies;
}

async function sessionCookie(ctx, s) {
  return serializeCookie(sessionName(ctx), await seal(s, ctx.env.SESSION_SECRET, 'session'), { maxAge: SESSION_MAX_AGE, secure: ctx.secure });
}
function clearSession(ctx) {
  return serializeCookie(sessionName(ctx), '', { maxAge: 0, secure: ctx.secure });
}

function applyToken(s, t) {
  const now = Date.now();
  s.at = t.access_token;
  s.ate = t.expires_in ? now + Number(t.expires_in) * 1000 : 0; // 0 = 期限なし
  s.rt = t.refresh_token || '';
  s.rte = t.refresh_token_expires_in ? now + Number(t.refresh_token_expires_in) * 1000 : 0;
}

// クッキーを読むだけ（トークンの更新はしない）
async function peekSession(ctx) {
  const raw = cookies(ctx)[sessionName(ctx)];
  if (!raw) return null;
  const s = await unseal(raw, ctx.env.SESSION_SECRET, 'session');
  if (!s || !s.at || !s.login || !s.csrf) return null;
  const now = Date.now();
  if (s.ate && s.ate < now + 60000 && (!s.rt || (s.rte && s.rte < now))) return null;
  return s;
}

// GitHub を使う前に呼ぶ。トークンの期限が近ければ更新する。set は返事に付ける Set-Cookie
async function getSession(ctx) {
  const had = !!cookies(ctx)[sessionName(ctx)];
  const s = await peekSession(ctx);
  if (!s) return { s: null, set: had ? [clearSession(ctx)] : [] };
  if (s.ate && s.ate < Date.now() + 60000) {
    try {
      const t = await oauthToken({
        client_id: ctx.env.GITHUB_APP_CLIENT_ID,
        client_secret: ctx.env.GITHUB_APP_CLIENT_SECRET,
        grant_type: 'refresh_token',
        refresh_token: s.rt,
      }, ctx.fetch);
      applyToken(s, t);
      return { s, set: [await sessionCookie(ctx, s)] };
    } catch (e) {
      console.error('kyoudou-board: トークンを更新できませんでした:', e && e.message);
      return { s: null, set: [clearSession(ctx)] };
    }
  }
  return { s, set: [] };
}

// next に使ってよいのは、このサイトの中のパスだけ
function safeNext(v) {
  v = String(v || '');
  return /^\/(?![/\\])[^\s]*$/.test(v) ? v : '/';
}

function sameOrigin(ctx) {
  const o = ctx.request.headers.get('Origin');
  if (o) return o === ctx.url.origin || o === ctx.origin;
  return ctx.request.headers.get('Sec-Fetch-Site') === 'same-origin';
}

// ---------------------------------------------------------------------
// ログイン・ログアウト
// ---------------------------------------------------------------------
async function login(ctx) {
  const state = randomToken(18);
  const verifier = randomToken(32);
  const next = safeNext(ctx.url.searchParams.get('next'));
  const sealed = await seal({ state, verifier, next, exp: Date.now() + 10 * 60 * 1000 }, ctx.env.SESSION_SECRET, 'oauth');
  const a = new URL('https://github.com/login/oauth/authorize');
  a.searchParams.set('client_id', ctx.env.GITHUB_APP_CLIENT_ID);
  a.searchParams.set('redirect_uri', ctx.origin + '/auth/callback');
  a.searchParams.set('state', state);
  a.searchParams.set('code_challenge', await sha256b64url(verifier));
  a.searchParams.set('code_challenge_method', 'S256');
  return redirect(a.toString(), [serializeCookie(stateName(ctx), sealed, { maxAge: 600, secure: ctx.secure, path: '/auth/' })]);
}

async function callback(ctx) {
  const q = ctx.url.searchParams;
  const clearState = serializeCookie(stateName(ctx), '', { maxAge: 0, secure: ctx.secure, path: '/auth/' });
  const st = await unseal(cookies(ctx)[stateName(ctx)], ctx.env.SESSION_SECRET, 'oauth');
  const retryHref = '/auth/login' + (st && st.next && st.next !== '/' ? '?next=' + encodeURIComponent(st.next) : '');
  const retry = [['もう一度ログインする', retryHref]];
  if (q.get('error')) {
    const msg = q.get('error') === 'access_denied'
      ? 'GitHub の画面で、ログインが取りやめられました。'
      : 'GitHub からエラーが返りました: ' + (q.get('error_description') || q.get('error'));
    return htmlRes(messagePage({ title: 'ログインしませんでした', message: msg, links: retry }), 400, [clearState]);
  }
  if (!st || st.exp < Date.now() || !q.get('code') || !safeEqual(st.state, q.get('state'))) {
    return htmlRes(messagePage({
      title: 'ログインをやり直してください',
      message: 'ログインの途中で時間がたったか、別の画面から戻ってきたようです。',
      links: retry,
    }), 400, [clearState]);
  }
  let t, user;
  try {
    t = await oauthToken({
      client_id: ctx.env.GITHUB_APP_CLIENT_ID,
      client_secret: ctx.env.GITHUB_APP_CLIENT_SECRET,
      code: q.get('code'),
      redirect_uri: ctx.origin + '/auth/callback',
      code_verifier: st.verifier,
    }, ctx.fetch);
    user = await tokenClient(t.access_token, ctx.fetch).rest('GET', '/user');
  } catch (e) {
    console.error('kyoudou-board: ログインに失敗:', e && e.message);
    return htmlRes(messagePage({
      title: 'ログインできませんでした',
      message: 'GitHub とのやりとりに失敗しました' + (e && e.message ? `（${e.message}）` : '') + '。',
      links: retry,
    }), 502, [clearState]);
  }
  const s = { v: 1, login: user.login, id: user.id, csrf: randomToken(18) };
  applyToken(s, t);
  return redirect(st.next || '/', [clearState, await sessionCookie(ctx, s)]);
}

function logout(ctx) {
  if (!sameOrigin(ctx)) return jsonRes({ ok: false, message: '別のサイトからの操作は受け付けません。' }, 403);
  return redirect('/', [clearSession(ctx)], 303);
}

// ---------------------------------------------------------------------
// プロジェクトのホーム
// ---------------------------------------------------------------------
function installUrl(env) {
  return env.GITHUB_APP_SLUG ? `https://github.com/apps/${encodeURIComponent(env.GITHUB_APP_SLUG)}/installations/new` : '';
}

// ログインしていれば、すぐにホーム（ボードの画面）を出す。プロジェクトとリポジトリの一覧は /data.js で渡す
async function home(ctx) {
  const s = await peekSession(ctx);
  if (!s) {
    const had = !!cookies(ctx)[sessionName(ctx)];
    return htmlRes(landingPage({ next: safeNext(ctx.url.searchParams.get('next')) }), 200, had ? [clearSession(ctx)] : []);
  }
  return boardPage(ctx);
}

async function teamData(ctx) {
  const { s, set } = await getSession(ctx);
  if (!s) {
    return jsRes(webError({ title: 'ログインが必要です', message: 'GitHub のアカウントでログインすると、プロジェクトのホームが開きます。', login: '/auth/login' }), set);
  }
  let repos, invites;
  try {
    const client = tokenClient(s.at, ctx.fetch);
    [repos, invites] = await Promise.all([listRepos(client), listMyInvites(client)]);
  } catch (e) {
    if (e && e.status === 401) {
      return jsRes(webError({ title: 'ログインし直してください', message: 'ログインの期限が切れたか、取り消されました。', login: '/auth/login' }), [clearSession(ctx)]);
    }
    console.error('kyoudou-board: 一覧を読めませんでした:', e && e.message);
    return jsRes(webError({ title: 'GitHub から読み込めませんでした', message: '時間をおいて、もう一度開いてください。' }), set);
  }
  const web = {
    login: s.login,
    csrf: s.csrf,
    home: '/',
    logout: '/auth/logout',
    installUrl: installUrl(ctx.env),
    teams: groupTeams(repos.filter((r) => r.hasKit).map((r) => ({ ...r, kitUpdate: kitUpdateFor(r.kitVersion, ctx.kitLatest) }))),
    others: repos.filter((r) => !r.hasKit).map((r) => ({ key: r.full, owner: r.owner, name: r.name, people: r.people || [] })),
    invites: invites || [], // 自分あての招待（読めないときは空）
  };
  return jsRes(`window.KYOUDOU_WEB = ${toJs(web)};\n`, set);
}

// ボードのアプリが入っていて、ログインした人が見られるリポジトリの一覧
async function listRepos(client) {
  const inst = await client.rest('GET', '/user/installations?per_page=100');
  const list = [];
  for (const i of (inst.installations || []).slice(0, 10)) {
    const r = await client.rest('GET', `/user/installations/${i.id}/repositories?per_page=100`);
    for (const x of r.repositories || []) {
      if (!list.some((y) => y.full === x.full_name)) {
        list.push({ owner: x.owner.login, name: x.name, full: x.full_name, private: !!x.private, pushedAt: x.pushed_at || '', createdAt: x.created_at || '' });
      }
    }
  }
  const repos = list.slice(0, 100);
  // キットが入っているか（.kyoudou/config があるか）と、アイコンのよくある置き場所を、まとめて調べる
  const want = []; // icon= で場所を指定しているリポジトリ
  await eachChunk(client, repos, (r) => `config: object(expression: "HEAD:.kyoudou/config") { ... on Blob { text } }\nkitver: object(expression: "HEAD:.kyoudou/version") { ... on Blob { text } }\n${blobFields(ICON_CANDIDATES)}\npeople: collaborators(first: 50) { nodes { login } }`, (r, node) => {
    const text = node && node.config && typeof node.config.text === 'string' ? node.config.text : null;
    // キットの版のファイル（なければ null。版のファイルがなかったころのキット）
    r.kitVersion = node && node.kitver && typeof node.kitver.text === 'string' ? node.kitver.text : null;
    r.people = node && node.people ? (node.people.nodes || []).map((x) => x && x.login).filter(Boolean) : [];
    r.hasKit = text !== null;
    if (!r.hasKit) return;
    const conf = parseConfig(text);
    r.project = cfg(conf, 'project_name', r.name);
    r.leaders = leadersOf(conf);
    // まとめるプロジェクトの名前。project= が新しい書き方で、前の書き方の team= も読む
    r.team = (cfg(conf, 'project', '').trim() || cfg(conf, 'team', '').trim()).slice(0, 60);
    const w = cfg(conf, 'icon', '').trim();
    r.icon = w.toLowerCase() === 'none' ? null : pickBlob(node, ICON_CANDIDATES);
    if (w && w.toLowerCase() !== 'none' && iconPathOk(w)) want.push({ r, path: w });
  });
  // 指定された場所に、ファイルがあればそれを使う（なければ、よくある置き場所で見つかったもの）
  if (want.length) {
    await eachChunk(client, want, (x) => blobFields([x.path]), (x, node) => {
      const b = pickBlob(node, [x.path]);
      if (b) x.r.icon = b;
    }, (x) => x.r);
  }
  repos.sort((a, b) => (Number(b.hasKit) - Number(a.hasKit)) || String(b.pushedAt).localeCompare(String(a.pushedAt)));
  return repos;
}

// 25 件ずつ、1 回の GraphQL でリポジトリごとに fieldsOf(x) を聞き、onNode(x, その返事) を呼ぶ
async function eachChunk(client, items, fieldsOf, onNode, repoOf = (x) => x) {
  for (let k = 0; k < items.length; k += 25) {
    const chunk = items.slice(k, k + 25);
    const vars = {};
    const defs = chunk.map((_, j) => `$o${j}: String!, $n${j}: String!`).join(', ');
    const fields = chunk.map((x, j) => {
      const r = repoOf(x);
      vars['o' + j] = r.owner;
      vars['n' + j] = r.name;
      return `r${j}: repository(owner: $o${j}, name: $n${j}) {\n${fieldsOf(x)}\n}`;
    }).join('\n');
    let d = {};
    try {
      d = await client.graphql(`query(${defs}) {\n${fields}\n}`, vars);
    } catch (e) {
      if (e && e.status === 401) throw e;
      d = (e && e.data && e.data.data) || {};
    }
    chunk.forEach((x, j) => onNode(x, d['r' + j]));
  }
}

// リポジトリのアイコンの画像を渡す。SVG の中のスクリプトが動かないよう、sandbox の CSP を付ける
async function repoIcon(ctx, repo) {
  const { s, set } = await getSession(ctx);
  const empty = (status) => new Response(null, { status, headers: withCookies(baseHeaders(), set) });
  if (!s) return empty(401);
  const path = ctx.url.searchParams.get('p') || '';
  if (!iconPathOk(path)) return empty(400);
  let f;
  try {
    f = await tokenClient(s.at, ctx.fetch).rest('GET', `/repos/${repo.owner}/${repo.name}/contents/${path.split('/').map(encodeURIComponent).join('/')}`);
  } catch (e) {
    return empty(e && (e.status === 404 || e.status === 403) ? 404 : 502);
  }
  if (!f || f.type !== 'file' || f.encoding !== 'base64' || typeof f.content !== 'string' || !(f.size > 0) || f.size > ICON_MAX_BYTES) return empty(404);
  const bin = atob(f.content.replace(/\s+/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Response(bytes, {
    headers: withCookies(baseHeaders({
      'Content-Type': iconType(path),
      // URL に版（v）が入っていれば、ファイルが変わると URL も変わるので、長く覚えてよい
      'Cache-Control': ctx.url.searchParams.get('v') ? 'private, max-age=604800' : 'private, max-age=3600',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      'Cross-Origin-Resource-Policy': 'same-origin',
    }), set),
  });
}

// プロジェクトにまとめる。同じ持ち主（個人または組織）のリポジトリは、同じプロジェクト。
// 同じ持ち主の中で分けたいときは、.kyoudou/config の project=（前の書き方は team=）に名前を書く（同じ名前どうしが同じプロジェクト）
export function groupTeams(repos) {
  const map = new Map();
  for (const r of repos) {
    const key = r.team ? `${r.owner}:${r.team}` : r.owner;
    if (!map.has(key)) map.set(key, { key, label: r.team || r.owner, owner: r.owner, repos: [], pushedAt: '' });
    const t = map.get(key);
    t.repos.push({ key: r.full, owner: r.owner, name: r.name, project: r.project || r.name, leaders: r.leaders || [], private: !!r.private, createdAt: r.createdAt || '',
      icon: iconUrl(r.owner, r.name, r.icon), people: r.people || [],
      // 更新をおすすめするキットの新しい版（リーダーにだけ見せる。なければ null）
      kitUpdate: r.kitUpdate || null });
    if (String(r.pushedAt) > t.pushedAt) t.pushedAt = String(r.pushedAt);
  }
  const teams = [...map.values()];
  // リポジトリの並びは、作られた順（いちばん古いリポジトリが先頭）
  teams.forEach((t) => t.repos.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.key.localeCompare(b.key)));
  teams.sort((a, b) => b.pushedAt.localeCompare(a.pushedAt) || a.key.localeCompare(b.key));
  return teams.map(({ pushedAt, ...t }) => t);
}

// ---------------------------------------------------------------------
// ボード
// ---------------------------------------------------------------------
let hashCache = { src: null, value: '' };
async function scriptHashes(html) {
  if (hashCache.src === html) return hashCache.value;
  const parts = [];
  const re = /<script>([\s\S]*?)<\/script>/g;
  let m;
  // ブラウザは改行を LF にそろえてからハッシュを計算する
  while ((m = re.exec(html))) parts.push(`'sha256-${await sha256b64(m[1].replace(/\r\n?/g, '\n'))}'`);
  hashCache = { src: html, value: parts.join(' ') };
  return hashCache.value;
}

async function boardPage(ctx) {
  if (!ctx.boardHtml) {
    return htmlRes(messagePage({ title: '共同作業ボードの画面が見つかりません', message: 'kit/.kyoudou/board/index.html を読み込めませんでした。' }), 500);
  }
  // 文字の形（Inter・IBM Plex Sans JP）は Google Fonts から読む。読めなくても、パソコンの文字で表示される
  const csp = `default-src 'none'; script-src 'self' ${await scriptHashes(ctx.boardHtml)}; style-src 'unsafe-inline' https://fonts.googleapis.com; ` +
    "font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";
  return new Response(ctx.boardHtml, {
    headers: baseHeaders({ 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': csp }),
  });
}

function toJs(v) {
  return JSON.stringify(v).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}
function webError(err) {
  return `window.KYOUDOU_WEB = ${toJs({ home: '/', error: err })};\n`;
}

// リポジトリごとのデータ。ホームの画面が、プロジェクトのリポジトリの数だけ読みに来る
async function repoData(ctx, repo) {
  const { s, set } = await getSession(ctx);
  if (!s) {
    return jsonRes({ ok: false, error: { title: 'ログインが必要です', message: 'GitHub のアカウントでログインすると、共同作業ボードが表示されます。', login: '/auth/login' } }, 401, set);
  }
  try {
    const { data, meta } = await buildBoardData(tokenClient(s.at, ctx.fetch), repo.owner, repo.name, { version: VERSION });
    const web = {
      api: repo.base + 'api/',
      permission: meta.permission,
      hasKit: meta.hasKit,
      canDecide: isLeader(meta.conf, s.login) && WRITE_PERMS.includes(meta.permission),
      canPropose: canPropose(meta),
    };
    return jsonRes({ ok: true, data, web }, 200, set);
  } catch (e) {
    if (e && e.status === 401) {
      return jsonRes({ ok: false, error: { title: 'ログインし直してください', message: 'ログインの期限が切れたか、取り消されました。', login: '/auth/login' } }, 401, [clearSession(ctx)]);
    }
    if (e && (e.status === 404 || e.status === 403)) {
      return jsonRes({ ok: false, error: {
        title: 'このリポジトリを開けません',
        message: `「${repo.owner}/${repo.name}」が見つからないか、見る権限がありません。共同作業ボードの GitHub App がそのリポジトリに入っているか、あなたがメンバーになっているかを確かめてください。`,
      } }, 404, set);
    }
    console.error('kyoudou-board: ボードのデータを読めませんでした:', (e && e.stack) || e);
    return jsonRes({ ok: false, error: { title: 'GitHub から読み込めませんでした', message: '時間をおいて、もう一度開いてください。' } }, 502, set);
  }
}

// ---------------------------------------------------------------------
// リーダーの操作
// ---------------------------------------------------------------------
// 作業カードを出せるか（キットが入っていて、リポジトリを見られる人）。ラベルを付けられるかは GitHub が決める
function canPropose(meta) {
  return !!meta.hasKit && ['ADMIN', 'MAINTAIN', 'WRITE', 'TRIAGE', 'READ'].includes(meta.permission);
}

// 会議のやることを作業カードにするとき、出す先のリポジトリ。会議メモと同じリポジトリなら null
async function cardTarget(client, repo, to, login) {
  const v = String(to || '').trim();
  if (!v || v.toLowerCase() === `${repo.owner}/${repo.name}`.toLowerCase()) return null;
  const m = /^([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]{1,100})$/.exec(v);
  if (!m || m[2] === '.' || m[2] === '..') throw new ActionError(400, '作業カードを出すリポジトリの指定が正しくありません。');
  let meta;
  try {
    meta = await loadMeta(client, m[1], m[2]);
  } catch (e) {
    if (e instanceof GitHubError && (e.status === 404 || e.status === 403)) throw new ActionError(404, `リポジトリ「${v}」が見つからないか、見る権限がありません。`);
    throw e;
  }
  if (!meta.hasKit) throw new ActionError(400, `リポジトリ「${v}」には、まだ共同作業キットが入っていません。`);
  if (!canPropose(meta)) throw new ActionError(403, `リポジトリ「${v}」に作業カードを出す権限がありません。`);
  return { owner: m[1], name: m[2], canAdopt: isLeader(meta.conf, login) && WRITE_PERMS.includes(meta.permission) };
}

function githubMessage(e) {
  if (e.status === 401) return 'ログインし直してください。';
  if (e.status === 403 && /not accessible by integration/i.test(e.message)) {
    return '共同作業ボードの GitHub App に、この操作の権限がありません。共同作業ボードを管理している人に、GitHub App の権限（Issues・Pull requests・Contents の書き込み）を確かめてもらってください。';
  }
  if (e.status === 403 || e.status === 404) return 'GitHub で操作できませんでした。このリポジトリに書き込む権限があるか確かめてください。';
  return `GitHub の操作に失敗しました（${e.status}）: ${e.message}`;
}

// 自分あての招待を承認する。まだメンバーでないリポジトリのことなので、リポジトリごとの操作とは分ける
async function acceptInviteApi(ctx) {
  if (!sameOrigin(ctx)) return jsonRes({ ok: false, message: '別のサイトからの操作は受け付けません。' }, 403);
  const { s, set } = await getSession(ctx);
  if (!s) return jsonRes({ ok: false, message: 'ログインし直してください。' }, 401, set);
  if (!safeEqual(ctx.request.headers.get('X-Kyoudou-CSRF'), s.csrf)) {
    return jsonRes({ ok: false, message: '画面が古くなっています。再読み込みしてから、もう一度操作してください。' }, 403, set);
  }
  let body;
  try { body = JSON.parse((await ctx.request.text()) || '{}'); } catch { return jsonRes({ ok: false, message: '送られた内容を読めませんでした。' }, 400, set); }
  try {
    const r = await acceptInvite(tokenClient(s.at, ctx.fetch), { id: body.id });
    return jsonRes({ ok: true, message: r.message, key: r.key }, 200, set);
  } catch (e) {
    if (e instanceof ActionError) return jsonRes({ ok: false, message: e.message }, e.status, set);
    if (e && e.status === 401) return jsonRes({ ok: false, message: 'ログインし直してください。' }, 401, [clearSession(ctx)]);
    console.error('kyoudou-board: 招待を承認できませんでした:', (e && e.stack) || e);
    return jsonRes({ ok: false, message: 'GitHub の操作に失敗しました。時間をおいて、もう一度試してください。' }, 502, set);
  }
}

async function apiAction(ctx, repo, kind) {
  if (!sameOrigin(ctx)) return jsonRes({ ok: false, message: '別のサイトからの操作は受け付けません。' }, 403);
  const { s, set } = await getSession(ctx);
  if (!s) return jsonRes({ ok: false, message: 'ログインし直してください。' }, 401, set);
  if (!safeEqual(ctx.request.headers.get('X-Kyoudou-CSRF'), s.csrf)) {
    return jsonRes({ ok: false, message: '画面が古くなっています。再読み込みしてから、もう一度操作してください。' }, 403, set);
  }
  let body;
  try {
    const text = await ctx.request.text();
    if (text.length > 60000) throw new Error('too large');
    body = JSON.parse(text || '{}');
  } catch {
    return jsonRes({ ok: false, message: '送られた内容を読めませんでした。' }, 400, set);
  }
  const client = tokenClient(s.at, ctx.fetch);
  try {
    const meta = await loadMeta(client, repo.owner, repo.name);
    // 作業カードを出すのは、リーダーでなくてもよい（kyoudou card new と同じ）
    if (kind === 'card') {
      if (!meta.hasKit) throw new ActionError(400, 'このリポジトリには、まだ共同作業キットが入っていません。');
      if (!canPropose(meta)) throw new ActionError(403, 'このリポジトリに作業カードを出す権限がありません。');
      const r = await createCard(client, {
        owner: repo.owner, name: repo.name, login: s.login,
        title: body.title, want: body.want, why: body.why, done: body.done, areas: body.areas, files: body.files, due: body.due,
      });
      return jsonRes({ ok: true, message: r.message, number: r.number }, 200, set);
    }
    // 会議メモを記録する・直す・やることを作業カードにするのも、リーダーでなくてよい
    if (kind === 'meeting' || kind === 'meeting-card') {
      if (!meta.hasKit) throw new ActionError(400, 'このリポジトリには、まだ共同作業キットが入っていません。');
      if (!canPropose(meta)) throw new ActionError(403, 'このリポジトリに書き込む権限がありません。');
      const to = kind === 'meeting-card' ? await cardTarget(client, repo, body.to, s.login) : null;
      const r = kind === 'meeting'
        ? await saveMeeting(client, {
          owner: repo.owner, name: repo.name, login: s.login, number: body.number, base: body.base,
          title: body.title, date: body.date, attendees: body.attendees, agenda: body.agenda, notes: body.notes, decisions: body.decisions, actions: body.actions,
        })
        : await meetingToCard(client, {
          owner: repo.owner, name: repo.name, login: s.login, meeting: body.meeting, index: body.index, text: body.text, to,
          canAdopt: to ? to.canAdopt : isLeader(meta.conf, s.login) && WRITE_PERMS.includes(meta.permission),
        });
      return jsonRes({ ok: true, message: r.message, number: r.number, repo: r.repo || `${repo.owner}/${repo.name}` }, 200, set);
    }
    // 自分の表示（名前・色）は、だれでも自分の分だけ残せる
    if (kind === 'profile') {
      if (!meta.hasKit) throw new ActionError(400, 'このリポジトリには、まだ共同作業キットが入っていません。');
      if (!canPropose(meta)) throw new ActionError(403, 'このリポジトリに書き込む権限がありません。');
      const r = await saveProfile(client, { owner: repo.owner, name: repo.name, login: s.login, displayName: body.displayName, color: body.color, mark: body.mark });
      return jsonRes({ ok: true, message: r.message }, 200, set);
    }
    // 作業カードの作業者（いっしょに作業する人）を足す・外すのも、リーダーでなくてよい
    if (kind === 'workers') {
      if (!meta.hasKit) throw new ActionError(400, 'このリポジトリには、まだ共同作業キットが入っていません。');
      if (!canPropose(meta)) throw new ActionError(403, 'このリポジトリに書き込む権限がありません。');
      const r = await setWorkers(client, { owner: repo.owner, name: repo.name, number: body.card, add: body.add, remove: body.remove });
      return jsonRes({ ok: true, message: r.message, workers: r.workers }, 200, set);
    }
    // 担当者に知らせるのも、リーダーでなくてよい
    if (kind === 'notice') {
      if (!meta.hasKit) throw new ActionError(400, 'このリポジトリには、まだ共同作業キットが入っていません。');
      if (!canPropose(meta)) throw new ActionError(403, 'このリポジトリに書き込む権限がありません。');
      const r = await sendNotice(client, {
        owner: repo.owner, name: repo.name, login: s.login, targets: body.targets, about: body.about, message: body.message,
      });
      return jsonRes({ ok: true, message: r.message }, 200, set);
    }
    const leaders = leadersOf(meta.conf);
    // リーダーを変えられるのは、いまのリーダーか、リポジトリの管理者（リーダーがいなくなったときのため）
    if (kind === 'leader') {
      if (!meta.hasKit) throw new ActionError(400, 'このリポジトリには、まだ共同作業キットが入っていません。');
      if (!leaders.length) throw new ActionError(400, 'リーダーがまだ決まっていません。最初の設定は『kyoudou setup』で行います。');
      if (!(isLeader(meta.conf, s.login) && WRITE_PERMS.includes(meta.permission)) && meta.permission !== 'ADMIN') {
        throw new ActionError(403, `リーダーを変えられるのは、いまのリーダー（@${leaders.join('、@')}）か、リポジトリの管理者だけです。あなたは @${s.login} です。`);
      }
      const r = await setLeaders(client, { owner: repo.owner, name: repo.name, mainBranch: cfg(meta.conf, 'main_branch', meta.defaultBranch), current: leaders, leaders: body.leaders, login: s.login, userId: s.id });
      return jsonRes({ ok: true, message: r.message, changed: r.changed, pr: r.pr || null }, 200, set);
    }
    if (!leaders.length) throw new ActionError(403, 'リーダーが設定されていません。リーダーが『kyoudou setup』を実行してください。');
    if (!isLeader(meta.conf, s.login)) {
      throw new ActionError(403, `この操作はリーダー（@${leaders.join('、@')}）だけが行えます。あなたは @${s.login} です。`);
    }
    if (kind === 'member') {
      const r = await inviteMember(client, { owner: repo.owner, name: repo.name, who: body.login });
      return jsonRes({ ok: true, message: r.message, invited: r.invited }, 200, set);
    }
    const mainBranch = cfg(meta.conf, 'main_branch', meta.defaultBranch);
    if (kind === 'merge-kit') {
      const r = await mergeKit(client, { owner: repo.owner, name: repo.name, number: body.pr, mainBranch }, ctx.sleep ? { sleep: ctx.sleep } : {});
      return jsonRes({ ok: true, message: r.message }, 200, set);
    }
    const result = kind === 'decide'
      ? await decide(client, { owner: repo.owner, name: repo.name, number: body.card, act: body.act, into: body.into, reason: body.reason, login: s.login })
      : await merge(client, { owner: repo.owner, name: repo.name, number: body.card, mainBranch }, ctx.sleep ? { sleep: ctx.sleep } : {});
    return jsonRes({ ok: true, message: result.message }, 200, set);
  } catch (e) {
    if (e instanceof ActionError) return jsonRes({ ok: false, message: e.message }, e.status, set);
    if (e instanceof GitHubError) {
      console.error('kyoudou-board: 操作に失敗:', e.status, e.message);
      return jsonRes({ ok: false, message: githubMessage(e) }, e.status === 401 ? 401 : 502, e.status === 401 ? [clearSession(ctx)] : set);
    }
    throw e;
  }
}

// ---------------------------------------------------------------------
// 返事を作る道具
// ---------------------------------------------------------------------
const PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; " +
  "img-src 'self' data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

function baseHeaders(h = {}) {
  return {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    'X-Frame-Options': 'DENY',
    'Cache-Control': 'no-store',
    ...h,
  };
}
function withCookies(h, list) {
  const headers = new Headers(h);
  for (const c of list || []) if (c) headers.append('Set-Cookie', c);
  return headers;
}
function htmlRes(body, status = 200, setCookies = []) {
  return new Response(body, {
    status,
    headers: withCookies(baseHeaders({ 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': PAGE_CSP }), setCookies),
  });
}
function jsRes(body, setCookies = []) {
  return new Response(body, {
    status: 200, // スクリプトは 200 以外だと実行されないので、エラーも 200 で中身として返す
    headers: withCookies(baseHeaders({ 'Content-Type': 'text/javascript; charset=utf-8', 'Cross-Origin-Resource-Policy': 'same-origin' }), setCookies),
  });
}
function jsonRes(obj, status = 200, setCookies = []) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: withCookies(baseHeaders({ 'Content-Type': 'application/json; charset=utf-8' }), setCookies),
  });
}
function redirect(location, setCookies = [], status = 302) {
  return new Response(null, { status, headers: withCookies(baseHeaders({ Location: location }), setCookies) });
}
