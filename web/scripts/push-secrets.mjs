#!/usr/bin/env node
// 設定ファイルの秘密の値（GitHub App の鍵など）を、画面に出さずに Cloudflare Workers へ入れる。
//
//   node scripts/push-secrets.mjs [--vars-file <設定ファイル>]
//
// 先に「npx wrangler@4 login」で Cloudflare にログインしておくこと。
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readEnvFile } from './envfile.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const webDir = path.resolve(here, '..');
const args = process.argv.slice(2);
// 設定ファイルの指定は --vars-file。--env-file も受け付けるが、Node.js 20.6 以降は
// スクリプトの後ろの --env-file も自分あての指定として読み、ファイルがないと止まるので使わない。
let i = args.indexOf('--vars-file');
if (i < 0) i = args.indexOf('--env-file');
const envFile = path.resolve(i >= 0 && args[i + 1] ? args[i + 1] : path.join(webDir, '.dev.vars'));

const KEYS = ['GITHUB_APP_CLIENT_ID', 'GITHUB_APP_CLIENT_SECRET', 'SESSION_SECRET'];
const env = readEnvFile(envFile);
const missing = KEYS.filter((k) => !env[k]);
if (missing.length) {
  console.error(`✖ ${envFile} に、次の値がありません: ${missing.join(', ')}`);
  process.exit(1);
}

console.log(`${KEYS.join('・')} を Cloudflare に入れます（値は表示しません）…`);
// wrangler secret bulk は、ファイル名を省くと標準入力から JSON を読む
const r = spawnSync('npx', ['--yes', 'wrangler@4', 'secret', 'bulk'], {
  cwd: webDir,
  input: JSON.stringify(Object.fromEntries(KEYS.map((k) => [k, env[k]]))),
  stdio: ['pipe', 'inherit', 'inherit'],
  shell: process.platform === 'win32',
});
process.exit(r.status == null ? 1 : r.status);
