#!/usr/bin/env node
// ボード用の GitHub App を、ブラウザでボタンを押すだけで作る（GitHub App Manifest の仕組み）。
// 作ったアプリの鍵（Client ID / Client secret）は、画面にも出さずに設定ファイルへ保存する。
//
//   node scripts/create-github-app.mjs [--vars-file <保存先>] [--port 8787]
//        [--public-url https://…（公開する URL。あとから GitHub の設定画面で足してもよい）]
//        [--org <組織名>（組織のアプリとして作るとき）] [--name <アプリの名前>]
//        [--private（持ち主だけがログインできるアプリにする。メンバーと使うときは付けない）]
//        [--with-invite（共同作業ボードからメンバーを招待・承認できるよう、Administration の権限も付ける）]
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { readEnvFile, updateEnvFile } from './envfile.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const webDir = path.resolve(here, '..');
const args = process.argv.slice(2);
const arg = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};

const port = Number(arg('--port', 8787));
// 設定ファイルの指定は --vars-file。--env-file も受け付けるが、Node.js 20.6 以降は
// スクリプトの後ろの --env-file も自分あての指定として読み、ファイルがないと止まるので使わない。
const envFile = path.resolve(arg('--vars-file', arg('--env-file', path.join(webDir, '.dev.vars'))));
const publicUrl = String(arg('--public-url', '')).replace(/\/+$/, '');
const org = arg('--org', '');
const appName = arg('--name', 'kyoudou-board-' + crypto.randomBytes(3).toString('hex'));
// GitHub App は「公開」にしないと、持ち主以外の人がログインに使えない（中身が公開されるわけではない）
const isPublic = !args.includes('--private');
const state = crypto.randomBytes(16).toString('hex');
const local = `http://localhost:${port}`;

const manifest = {
  name: appName,
  url: publicUrl || local,
  description: '共同作業キットの「共同作業ボード」。作業カード（Issue）とプルリクエストを見て、リーダーが採用・マージをする。',
  redirect_url: `${local}/setup/done`,
  callback_urls: [`${local}/auth/callback`].concat(publicUrl ? [`${publicUrl}/auth/callback`] : []),
  public: isPublic,
  request_oauth_on_install: false,
  setup_on_update: false,
  default_permissions: { contents: 'write', issues: 'write', pull_requests: 'write', metadata: 'read', ...(args.includes('--with-invite') ? { administration: 'write' } : {}) },
};

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const page = (title, body) => `<!DOCTYPE html><html lang="ja"><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>body{font:15px/1.8 "Yu Gothic UI","Meiryo",system-ui,sans-serif;max-width:720px;margin:40px auto;padding:0 20px;color:#1f2633}
.btn{display:inline-block;background:#2f6fde;color:#fff;border:0;border-radius:8px;padding:10px 20px;font:inherit;font-weight:700;cursor:pointer;text-decoration:none}
code{background:#eef1f5;padding:1px 6px;border-radius:4px}small{color:#67707c}li{margin:4px 0}</style></head><body>${body}</body></html>`;

const action = org
  ? `https://github.com/organizations/${encodeURIComponent(org)}/settings/apps/new?state=${state}`
  : `https://github.com/settings/apps/new?state=${state}`;

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, local);
  const send = (status, html) => { res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(html); };

  if (url.pathname === '/') {
    return send(200, page('ボード用の GitHub App を作る', `
<h1>ボード用の GitHub App を作る</h1>
<p>下のボタンを押すと GitHub の画面に移ります。内容を確かめて <b>「Create GitHub App for …」</b> を押してください。</p>
<ul>
<li>名前: <code>${esc(appName)}</code>（GitHub の画面で変えられます）</li>
<li>作る場所: ${org ? `組織 <code>${esc(org)}</code>` : 'あなたの GitHub アカウント'}</li>
<li>権限: 作業カード<small>（Issues）</small>・プルリクエスト<small>（Pull requests）</small>・ファイル<small>（Contents）</small>の読み書き</li>
<li>ログイン後の戻り先: ${manifest.callback_urls.map((u) => `<code>${esc(u)}</code>`).join('、')}</li>
<li>${isPublic ? 'ほかのメンバー（ほかの GitHub アカウント）もログインできるアプリにします。<small>アプリの名前が GitHub 上で見えるだけで、作業カードなどの中身が公開されるわけではありません。</small>' : '持ち主のアカウントだけがログインできるアプリにします（--private）'}</li>
</ul>
<form action="${esc(action)}" method="post">
<input type="hidden" name="manifest" value="${esc(JSON.stringify(manifest))}">
<button class="btn" type="submit">GitHub で作る</button></form>`));
  }

  if (url.pathname === '/setup/done') {
    if (url.searchParams.get('state') !== state || !url.searchParams.get('code')) {
      return send(400, page('やり直してください', '<h1>やり直してください</h1><p>この画面を開き直して、もう一度ボタンを押してください。</p>'));
    }
    try {
      const r = await fetch(`https://api.github.com/app-manifests/${encodeURIComponent(url.searchParams.get('code'))}/conversions`, {
        method: 'POST',
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'kyoudou-board-setup', 'X-GitHub-Api-Version': '2022-11-28' },
      });
      const app = await r.json();
      if (!r.ok || !app.client_id || !app.client_secret) throw new Error((app && app.message) || `GitHub が ${r.status} を返しました`);
      const current = readEnvFile(envFile);
      updateEnvFile(envFile, {
        GITHUB_APP_SLUG: app.slug,
        GITHUB_APP_CLIENT_ID: app.client_id,
        GITHUB_APP_CLIENT_SECRET: app.client_secret,
        SESSION_SECRET: current.SESSION_SECRET || crypto.randomBytes(32).toString('base64url'),
        // 公開 URL を指定したときは、公開用のスクリプト（deploy.mjs）が使えるように一緒に保存する
        ...(publicUrl ? { PUBLIC_URL: publicUrl } : {}),
      });
      const install = `${app.html_url}/installations/new`;
      console.log(`✅ GitHub App「${app.slug}」を作り、設定を保存しました: ${envFile}`);
      console.log(`   次は、アプリを共同作業するリポジトリに入れてください: ${install}`);
      send(200, page('できました', `
<h1>✅ GitHub App を作りました</h1>
<p>アプリ <code>${esc(app.slug)}</code> の設定を、次のファイルに保存しました（鍵は画面に出していません）。<br><code>${esc(envFile)}</code></p>
<h2>次にすること</h2>
<ol>
<li>アプリを、共同作業するリポジトリに入れます: <a href="${esc(install)}">アプリを入れる</a><br>
<small>「Only select repositories」で、共同作業キットを導入したリポジトリを選んでください。</small></li>
<li>ボードを動かします: <code>node scripts/dev.mjs${envFile === path.join(webDir, '.dev.vars') ? '' : ' --vars-file "' + esc(envFile) + '"'}</code></li>
</ol>
<p><small>このページは閉じてかまいません。</small></p>`));
      setTimeout(() => server.close(), 500);
    } catch (e) {
      console.error('GitHub App の情報を受け取れませんでした:', e.message);
      send(502, page('うまくいきませんでした', `<h1>うまくいきませんでした</h1><p>${esc(e.message)}</p><p>この画面を開き直して、もう一度試してください。</p>`));
    }
    return;
  }
  send(404, page('見つかりません', '<p>見つかりません。</p>'));
});

server.listen(port, '127.0.0.1', () => {
  console.log(`ブラウザで ${local}/ を開いて、「GitHub で作る」を押してください。`);
  console.log(`（作ったアプリの設定は ${envFile} に保存します）`);
});
