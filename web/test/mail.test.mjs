// kyoudou コマンドの mail（GitHub からのメール）のテスト。偽の gh を使い、GitHub にはつながない
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const KIT = fileURLToPath(new URL('../../kit/.kyoudou', import.meta.url));
// Windows では、WSL の bash ではなく Git の bash を使う
const GIT_BASH = 'C:\\Program Files\\Git\\bin\\bash.exe';
const BASH = process.platform === 'win32' && fs.existsSync(GIT_BASH) ? GIT_BASH : 'bash';

// 偽の gh。設定は $FAKE/sub（none / watching / ignored）、呼ばれた内容は $FAKE/calls に残す
const FAKE_GH = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$FAKE/calls"
s="$(cat "$FAKE/sub")"
case "$*" in
  "auth status"*) echo "  - Token scopes: $(cat "$FAKE/scopes")"; exit 0 ;;
  "api user "*) echo yamada ;;
  "api -X PUT repos/o/r/subscription"*)
    [ -f "$FAKE/deny" ] && { echo 'gh: Not Found (HTTP 404)' >&2; exit 1; }
    case "$*" in *ignored=true*) echo ignored > "$FAKE/sub" ;; *) echo watching > "$FAKE/sub" ;; esac
    echo true ;;
  "api -X DELETE repos/o/r/subscription") echo none > "$FAKE/sub" ;;
  "api repos/o/r/subscription"*)
    [ -f "$FAKE/offline" ] && { echo 'error connecting to api.github.com' >&2; exit 1; }
    [ "$s" = none ] && { echo 'gh: Not Found (HTTP 404)' >&2; exit 1; }
    echo "$s" ;;
  "issue view 5 "*) printf '題名\\037OPEN\\037作業カード,採用\\037画面\\037a.js\\n' ;;
  *) exit 1 ;;
esac
`;

function repo(t, sub = 'none') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ky-mail-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const work = path.join(dir, 'work'), fake = path.join(dir, 'fake');
  fs.mkdirSync(work); fs.mkdirSync(fake);
  fs.cpSync(KIT, path.join(work, '.kyoudou'), { recursive: true });
  fs.writeFileSync(path.join(fake, 'gh'), FAKE_GH, { mode: 0o755 });
  fs.writeFileSync(path.join(fake, 'sub'), sub + '\n');
  fs.writeFileSync(path.join(fake, 'scopes'), "'notifications', 'repo'");
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'core.autocrlf=false', ...a], { cwd: work, stdio: 'pipe' });
  git('init', '-q', '-b', 'main'); git('add', '-A'); git('commit', '-q', '-m', 'x');
  // 名前は GitHub のアドレスから読む。つなぎに行かないように、下の GIT_ALLOW_PROTOCOL で https を止める
  git('remote', 'add', 'origin', 'https://github.com/o/r.git');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  const run = (...a) => new Promise((done) => {
    execFile(BASH, ['-c', 'if command -v cygpath >/dev/null 2>&1; then FAKE="$(cygpath -u "$FAKE")"; fi; export FAKE PATH="$FAKE:$PATH"; exec bash .kyoudou/bin/kyoudou "$@"', 'ky', ...a],
      { cwd: work, encoding: 'utf8', env: { ...process.env, FAKE: fake, GIT_ALLOW_PROTOCOL: 'file' } },
      (e, stdout, stderr) => done({ code: e ? e.code : 0, out: stdout + stderr }));
  });
  return { run, sub: () => fs.readFileSync(path.join(fake, 'sub'), 'utf8').trim(), calls: () => fs.readFileSync(path.join(fake, 'calls'), 'utf8'),
    put: (f, s = '') => fs.writeFileSync(path.join(fake, f), s), rm: (f) => fs.rmSync(path.join(fake, f)) };
}
const ASK = /🔕 まだ聞いていないこと/;

// bash の起動に時間がかかるので、3 つずつ同時に動かす（どれも別のフォルダを使う）
describe('mail', { concurrency: 3 }, () => {
test('mail: 最初の作業で聞き、いいえ（mail keep）なら設定を変えず、二度と聞かない', async (t) => {
  const r = repo(t);
  const a = await r.run('start', '5');
  assert.equal(a.code, 0, a.out);
  assert.match(a.out, ASK);
  assert.equal(r.sub(), 'none', '聞くだけでは変えない');
  assert.equal((await r.run('mail', 'keep')).code, 0);
  assert.doesNotMatch((await r.run('start', '5')).out, ASK);
  assert.equal(r.sub(), 'none');
  assert.doesNotMatch(r.calls(), /-X (PUT|DELETE)/);
});

test('mail: はい（mail stop）なら Ignore にし、mail off で既定に戻す', async (t) => {
  const r = repo(t);
  const s = await r.run('mail', 'stop');
  assert.equal(s.code, 0, s.out);
  assert.equal(r.sub(), 'ignored');
  assert.match((await r.run('mail')).out, /すべて止めている/);
  assert.doesNotMatch((await r.run('start', '5')).out, ASK);
  const o = await r.run('mail', 'off');
  assert.equal(o.code, 0, o.out);
  assert.equal(r.sub(), 'none');
  assert.match((await r.run('mail')).out, /減らす（既定/);
});

test('mail: すべて受け取っていた人は、止める前の設定（Watch）に戻る', async (t) => {
  const r = repo(t, 'watching');
  await r.run('mail', 'stop'); await r.run('mail', 'stop');   // 2 回止めても、止める前の設定を忘れない
  assert.equal(r.sub(), 'ignored');
  await r.run('mail', 'off');
  assert.equal(r.sub(), 'watching');
});

test('mail: すでに止めている人・メールを受け取る設定の人・オフラインのときは聞かない', async (t) => {
  assert.doesNotMatch((await repo(t, 'ignored').run('start', '5')).out, ASK);
  const on = repo(t);
  await on.run('mail', 'on');
  assert.doesNotMatch((await on.run('start', '5')).out, ASK);
  const off = repo(t);
  off.put('offline');
  assert.doesNotMatch((await off.run('start', '5')).out, ASK);
  off.rm('offline');
  assert.match((await off.run('start', '5')).out, ASK, 'つながったら聞く');
});

test('mail: 変えられなかったときは、止めたと言わない（権限がなければ足し方を案内する）', async (t) => {
  const r = repo(t);
  r.put('deny'); r.put('scopes', "'gist'");
  const a = await r.run('mail', 'stop');
  assert.notEqual(a.code, 0);
  assert.match(a.out, /gh auth refresh -h github\.com -s notifications/);
  assert.doesNotMatch(a.out, /すべて止めました/);
  assert.match((await r.run('start', '5')).out, ASK, '答えたことにしない');
  r.put('scopes', "'notifications'");
  assert.match((await r.run('mail', 'stop')).out, /ネットにつながっているか/);
});

test('会話の始め（Claude Code）に、Web 版で書き込んだ分の購読をまとめて外す', async (t) => {
  const r = repo(t);
  await r.run('hook', 'session-start');
  for (let i = 0; i < 50 && !/viewerSubscription/.test(r.calls()); i++) await new Promise((f) => setTimeout(f, 100));
  assert.match(r.calls(), /viewerSubscription labels/);
});
});
