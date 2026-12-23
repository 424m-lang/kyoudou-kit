// ボード以外の画面（ログイン前の案内・お知らせ・準備がまだの画面）。スクリプトは使わない。
// 色と形はボード（kit/.kyoudou/board/index.html）にそろえる。
// 日本語の文の途中で改行すると、画面では空白になる。段落（<p>）の中では改行しない。

import { knotSvg, FAVICON } from './logo.js';

export function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}
function T(word, term) {
  return esc(word) + '<small class="term">' + esc(term) + '</small>';
}

const ICONS = {
  dev: '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M9 4v16M4 10h5"/>',
  quest: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="4"/><circle cx="12" cy="12" r=".6" fill="currentColor"/>',
  lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  gh: '<path d="M9 19c-4 1.3-4-2-6-2.5M15 21v-3.4a3 3 0 0 0-.8-2.3c2.7-.3 5.5-1.3 5.5-6a4.7 4.7 0 0 0-1.3-3.2 4.4 4.4 0 0 0-.1-3.2s-1-.3-3.4 1.3a11.6 11.6 0 0 0-6 0C6.5 1.6 5.5 1.9 5.5 1.9a4.4 4.4 0 0 0-.1 3.2A4.7 4.7 0 0 0 4 8.3c0 4.6 2.8 5.7 5.5 6a3 3 0 0 0-.8 2.3V21"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
  warn: '<path d="M12 4 2.8 19.5h18.4z"/><path d="M12 10v4M12 17h.01"/>',
  tool: '<path d="M14.5 6.5a4 4 0 0 0-5.3 5.3L4 17l3 3 5.2-5.2a4 4 0 0 0 5.3-5.3l-2.4 2.4-2.6-.6-.6-2.6z"/>',
};
function icon(name, size = 20) {
  return `<svg class="i" width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] || ''}</svg>`;
}
const LOGO = knotSvg({ size: 40, id: 'knl' }); // 共同作業ボードのロゴ（src/logo.js）

const CSS = `
:root{color-scheme:light dark;
  --panel:light-dark(#fff,#1a1522);--sunk:light-dark(#f3f0f8,#1f1928);--ink:light-dark(#1d1726,#ece8f3);--ink2:light-dark(#4a4357,#c4bcd2);
  --mute:light-dark(#6f6880,#9a90ab);--line:light-dark(#e6e1ee,#2d2638);--p:#5b2d8e;--pt:light-dark(#5b2d8e,#c3a4ef);
  --p50:light-dark(#f4eefc,#221a2e);--warn:light-dark(#8f5b00,#f2c46d);--warnbg:light-dark(#fff5dc,#2a2214);--warnline:light-dark(#f0d08a,#5b4620);
  --f:"Inter","IBM Plex Sans JP","Hiragino Sans","Hiragino Kaku Gothic ProN","Yu Gothic UI","Meiryo","Noto Sans JP",system-ui,sans-serif}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;color:var(--ink);font:15px/1.75 var(--f);-webkit-font-smoothing:antialiased;
  background:radial-gradient(circle at 85% -10%,rgb(255 255 255/.16),transparent 40%),linear-gradient(135deg,#2b1442 0%,#4a2475 45%,#7c4cc0 100%);
  display:flex;flex-direction:column;align-items:center;padding:40px 18px 24px}
h1,h2,h3{margin:0;line-height:1.35;letter-spacing:-.01em;font-feature-settings:"palt" 1}
p{margin:0}
a{color:var(--pt);text-underline-offset:3px}
svg.i{flex:none;fill:none;stroke:currentColor;stroke-width:1.9;stroke-linecap:round;stroke-linejoin:round}
small.term{font-size:.72em;color:var(--mute);margin-left:.25em;font-weight:500;white-space:nowrap}
code{font-family:ui-monospace,"Cascadia Mono",Consolas,monospace;font-size:.86em;background:var(--sunk);padding:1px 6px;border-radius:5px}
.brand{display:flex;align-items:center;gap:12px;color:#fff;margin-bottom:22px;font-weight:700;font-size:17px;line-height:1.3}
.brand small{display:block;font-weight:500;font-size:12px;color:#d9c7f2}
.brand svg{flex:none}
.card{width:100%;max-width:560px;background:var(--panel);border-radius:22px;padding:34px 34px 30px;box-shadow:0 30px 60px -24px rgb(10 0 30/.6)}
.card h1{font-size:24px}
.lead{color:var(--ink2);margin-top:8px}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:9px;background:var(--p);color:#fff;border:0;border-radius:13px;padding:0 22px;min-height:50px;
  font:700 16px var(--f);cursor:pointer;text-decoration:none;box-shadow:0 3px 0 rgb(40 15 70/.4);transition:transform .12s,background .12s}
.btn:hover{background:#4a2475;transform:translateY(-1px)}
.btn:active{transform:translateY(1px);box-shadow:none}
.btn.sec{background:var(--sunk);color:var(--ink);box-shadow:none}
.btn.sec:hover{background:var(--line)}
.btn.big{width:100%;min-height:56px;font-size:17px}
.btns{display:flex;gap:10px;flex-wrap:wrap;margin-top:22px}
.steps{list-style:none;margin:24px 0 26px;padding:0;display:grid;grid-template-columns:repeat(3,1fr);gap:10px;counter-reset:s}
.steps li{position:relative;background:var(--p50);border-radius:16px;padding:16px 12px 14px;text-align:center;font-weight:700;font-size:13.5px;line-height:1.5}
.steps li::before{counter-increment:s;content:counter(s);position:absolute;top:8px;left:10px;font-size:11px;font-weight:800;color:var(--pt);opacity:.7}
.steps .ic{width:46px;height:46px;border-radius:14px;margin:0 auto 8px;display:grid;place-items:center;color:#fff;background:linear-gradient(135deg,#5b2d8e,#9b6ae0)}
.steps small{display:block;font-weight:500;color:var(--mute);font-size:12px;margin-top:2px}
.note{display:flex;gap:10px;align-items:flex-start;border:1px solid var(--warnline);background:var(--warnbg);color:var(--ink);border-radius:14px;padding:12px 14px;margin:0 0 18px}
.note svg{color:var(--warn);margin-top:3px}
.safe{margin-top:24px;border-top:1px solid var(--line);padding-top:18px}
.safe summary{cursor:pointer;display:flex;align-items:center;gap:8px;font-weight:700;color:var(--ink2);list-style:none;font-size:14px}
.safe summary::-webkit-details-marker{display:none}
.safe summary::after{content:"＋";margin-left:auto;color:var(--mute)}
.safe[open] summary::after{content:"－"}
.safe p{margin-top:10px;color:var(--ink2);font-size:14px}
.badge{width:60px;height:60px;border-radius:18px;display:grid;place-items:center;margin-bottom:16px;color:#fff;background:linear-gradient(135deg,#5b2d8e,#9b6ae0)}
.badge.warn{background:linear-gradient(135deg,#c97a00,#e8a93a)}
.me{position:fixed;top:14px;right:16px;display:flex;gap:10px;align-items:center;color:#e8dcf7;font-size:13px}
.me form{margin:0}
.me button{appearance:none;border:1px solid rgb(255 255 255/.35);background:transparent;color:#fff;border-radius:9px;padding:4px 12px;font:600 12.5px var(--f);cursor:pointer}
.me button:hover{background:rgb(255 255 255/.12)}
footer{color:#cdb9ea;font-size:12px;margin-top:22px;text-align:center}
@media (max-width:600px){
  body{padding:26px 12px 18px}
  .card{padding:26px 20px 22px;border-radius:18px}
  .card h1{font-size:21px}
  .steps{grid-template-columns:1fr;gap:8px}
  .steps li{display:flex;align-items:center;gap:12px;text-align:left;padding:10px 12px 10px 28px}
  .steps .ic{margin:0;width:40px;height:40px}
  .btns .btn{flex:1 1 auto}
}
`;

function layout(title, inner, { login } = {}) {
  const me = login
    ? `<div class="me">@${esc(login)}<form method="post" action="/auth/logout"><button type="submit">ログアウト</button></form></div>`
    : '';
  return `<!DOCTYPE html>
<html lang="ja"><head><meta charset="utf-8"><link rel="icon" href="${FAVICON}"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${esc(title)}</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&family=IBM+Plex+Sans+JP:wght@400;500;600;700&display=swap" rel="stylesheet">
<style>${CSS}</style></head>
<body>${me}<div class="brand">${LOGO}<div>共同作業ボード<small>共同作業キット</small></div></div>
<main class="card">${inner}</main><footer>共同作業キット ・ 共同作業ボード Web 版</footer></body></html>`;
}

export function landingPage({ next = '/', note = '' } = {}) {
  const href = '/auth/login' + (next && next !== '/' ? '?next=' + encodeURIComponent(next) : '');
  return layout('共同作業ボード', `
  ${note ? `<div class="note">${icon('info')}<div>${esc(note)}</div></div>` : ''}
  <h1>メンバーの「いま」と「これから」が、<br>ひと目でわかる</h1>
  <ol class="steps">
    <li><span class="ic">${icon('gh', 24)}</span><span>ログイン<small>GitHub のアカウントで</small></span></li>
    <li><span class="ic">${icon('quest', 24)}</span><span>作業カードと会議メモ<small>ホームに出ます</small></span></li>
    <li><span class="ic">${icon('dev', 24)}</span><span>リポジトリを選ぶ<small>作業カードを段階ごとに</small></span></li>
  </ol>
  <a class="btn big" href="${esc(href)}">${icon('gh')}GitHub でログイン</a>
  <details class="safe">
    <summary>${icon('lock', 18)}ログインと、共同作業ボードが見るものについて</summary>
    <p>ログインには GitHub のアカウントを使います。GitHub の画面で、共同作業ボードがあなたのアカウントでデータを読み書きすることを許可するか尋ねられます。承認すると、この画面に戻ります。あなたのパスワードが共同作業ボードに渡ることはありません。</p>
    <p>共同作業ボードが読み書きするのは、共同作業ボードの GitHub App を入れたリポジトリのうち、あなたが参加しているものだけです。そこにある${T('作業カード', 'Issue')}・${T('会議メモ', 'Issue')}・プルリクエストを読み、あなたが画面のボタンを押したときだけ書き込みます。</p>
    <p>リーダーは、ここから作業カードの採用や、main へのマージもできます。メンバーは、作業カードを出したり、会議メモを記録したりできます。</p>
  </details>`);
}

export function messagePage({ title, message, links = [['ホームへ', '/']], login } = {}) {
  return layout(title + ' — 共同作業ボード', `<div class="badge warn">${icon('warn', 30)}</div>
    <h1>${esc(title)}</h1>
    <p class="lead">${esc(message)}</p>
    <div class="btns">${links.map(([label, href], i) => `<a class="btn${i === 0 ? '' : ' sec'}" href="${esc(href)}">${esc(label)}</a>`).join('')}</div>`, { login });
}

export function setupNeededPage(missing) {
  return layout('準備がまだです — 共同作業ボード', `<div class="badge">${icon('tool', 30)}</div>
    <h1>共同作業ボードの準備が、まだ終わっていません</h1>
    <p class="lead">次の設定が入っていません: ${missing.map((k) => '<code>' + esc(k) + '</code>').join('、')}</p>
    <p class="lead">共同作業ボードを管理している人は、<a href="https://github.com/424m-lang/kyoudou-kit/blob/main/docs/guide-web.md" target="_blank" rel="noopener">Web 版の手引き</a>の「準備」の章を見て、これらの設定を行ってください。設定を終えてからこのページを開き直すと、ログイン画面が表示されます。</p>`);
}
