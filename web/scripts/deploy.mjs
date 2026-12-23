#!/usr/bin/env node
// 共同作業ボード Web 版を Cloudflare Workers に公開する。
//
//   node scripts/deploy.mjs [--vars-file <設定ファイル>] [--public-url https://board.〇〇.workers.dev]
//
// 公開 URL（PUBLIC_URL）と GitHub App の名前（GITHUB_APP_SLUG）は、ボードを公開する人ごとに違うので、
// wrangler.toml には書かず、鍵と同じ設定ファイルから読んで送る。
// こうしておくと、ほかの人が同じリポジトリから公開しても、値が混ざらない。
//
// --public-url を付けると、その URL を設定ファイルに保存してから公開する（次からは省ける）。
// 先に「npx wrangler@4 login」で Cloudflare にログインしておくこと。
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readEnvFile, updateEnvFile } from './envfile.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const webDir = path.resolve(here, '..');
const args = process.argv.slice(2);
const arg = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};
// 設定ファイルの指定は --vars-file。--env-file も受け付けるが、Node.js 20.6 以降は
// スクリプトの後ろの --env-file も自分あての指定として読み、ファイルがないと止まるので使わない。
const envFile = path.resolve(arg('--vars-file', arg('--env-file', path.join(webDir, '.dev.vars'))));

// 公開 URL は「https://名前.サブドメイン.workers.dev」のような、https のサイトの入口だけを受け付ける
function originOf(value) {
  let u;
  try {
    u = new URL(String(value).trim());
  } catch {
    return '';
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash) return '';
  if (u.pathname.replace(/\/+$/, '') !== '') return '';
  return u.origin;
}

const given = arg('--public-url', '');
if (given) {
  const origin = originOf(given);
  if (!origin) {
    console.error(`✖ --public-url には、https://board.〇〇.workers.dev のような URL を書いてください（受け取った値: ${given}）`);
    process.exit(1);
  }
  updateEnvFile(envFile, { PUBLIC_URL: origin });
  console.log(`公開 URL を設定ファイルに保存しました: ${origin}`);
}

const env = readEnvFile(envFile);
const vars = {};
if (env.PUBLIC_URL) {
  const origin = originOf(env.PUBLIC_URL);
  if (!origin) {
    console.error(`✖ ${envFile} の PUBLIC_URL が、https://board.〇〇.workers.dev の形になっていません。`);
    process.exit(1);
  }
  vars.PUBLIC_URL = origin;
}
if (env.GITHUB_APP_SLUG) {
  if (!/^[A-Za-z0-9-]+$/.test(env.GITHUB_APP_SLUG)) {
    console.error(`✖ ${envFile} の GITHUB_APP_SLUG に、使えない文字が入っています。`);
    process.exit(1);
  }
  vars.GITHUB_APP_SLUG = env.GITHUB_APP_SLUG;
}

if (vars.PUBLIC_URL) console.log(`公開 URL: ${vars.PUBLIC_URL}`);
else {
  console.log('公開 URL はまだ決まっていません。公開のあとに表示される URL を、');
  console.log('「--public-url <URL>」を付けてもう一度実行すると、設定ファイルに保存して公開し直します。');
}
if (vars.GITHUB_APP_SLUG) console.log(`GitHub App: ${vars.GITHUB_APP_SLUG}`);

const r = spawnSync(
  'npx',
  ['--yes', 'wrangler@4', 'deploy', ...Object.entries(vars).flatMap(([k, v]) => ['--var', `${k}:${v}`])],
  { cwd: webDir, stdio: 'inherit', shell: process.platform === 'win32' },
);
process.exit(r.status == null ? 1 : r.status);
