#!/usr/bin/env node
// 共同作業ボード Web 版を、手元の PC で動かす（Node.js 20 以降だけで動く。ほかに入れるものはない）
//
//   node scripts/dev.mjs [--vars-file <設定ファイル>] [--port 8787]
//
// 設定ファイルの既定は web/.dev.vars。中身は GITHUB_APP_CLIENT_ID / GITHUB_APP_CLIENT_SECRET /
// SESSION_SECRET / GITHUB_APP_SLUG（scripts/create-github-app.mjs が書き込む）と、公開 URL の PUBLIC_URL。
// PUBLIC_URL は公開版のためのもので、手元では使わない（下で localhost に置き換える）。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handle } from '../src/app.js';
import { readEnvFile } from './envfile.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const webDir = path.resolve(here, '..');
const args = process.argv.slice(2);
const arg = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};

const port = Number(arg('--port', process.env.PORT || 8787));
// 設定ファイルの指定は --vars-file。--env-file も受け付けるが、Node.js 20.6 以降は
// スクリプトの後ろの --env-file も自分あての指定として読み、ファイルがないと止まるので使わない。
const envFile = path.resolve(arg('--vars-file', arg('--env-file', path.join(webDir, '.dev.vars'))));
const boardPath = path.resolve(webDir, '../kit/.kyoudou/board/index.html');

const env = readEnvFile(envFile);
// 手元では、GitHub App に登録した戻り先（http://localhost:<port>/auth/callback）にそろえる
env.PUBLIC_URL = `http://localhost:${port}`;

const missing = ['GITHUB_APP_CLIENT_ID', 'GITHUB_APP_CLIENT_SECRET', 'SESSION_SECRET'].filter((k) => !env[k]);
if (missing.length) {
  console.error(`⚠ 設定ファイル ${envFile} に、次の値がありません: ${missing.join(', ')}`);
  console.error('  先に「node scripts/create-github-app.mjs」で GitHub App を作ってください（docs/guide-web.md）。');
}

const server = http.createServer(async (req, res) => {
  try {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (v == null) continue;
      if (Array.isArray(v)) v.forEach((x) => headers.append(k, x));
      else headers.set(k, v);
    }
    const hasBody = !['GET', 'HEAD'].includes(req.method);
    const request = new Request(`http://${req.headers.host || 'localhost:' + port}${req.url}`, {
      method: req.method,
      headers,
      body: hasBody ? Buffer.concat(chunks) : undefined,
    });
    // ボードの画面は毎回読み直す（直したらすぐ反映される）
    const response = await handle(request, env, { boardHtml: fs.readFileSync(boardPath, 'utf8'), kitVersion: fs.readFileSync(path.join(path.dirname(boardPath), '..', 'version'), 'utf8') });
    const out = {};
    response.headers.forEach((v, k) => { if (k !== 'set-cookie') out[k] = v; });
    const setCookies = response.headers.getSetCookie ? response.headers.getSetCookie() : [];
    if (setCookies.length) out['set-cookie'] = setCookies;
    res.writeHead(response.status, out);
    res.end(Buffer.from(await response.arrayBuffer()));
    if (process.env.KYOUDOU_DEV_LOG) console.log(req.method, req.url, response.status);
  } catch (e) {
    console.error(e);
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('内部エラー');
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log(`共同作業ボード（Web 版）を動かしています: http://localhost:${port}/`);
  console.log(`設定ファイル: ${envFile}`);
  console.log('止めるときは Ctrl+C');
});
