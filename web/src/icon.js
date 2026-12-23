// リポジトリのアイコン。共同作業ボードで、リポジトリの頭文字の代わりに出す。
//
// - .kyoudou/config の icon= にリポジトリの中のパスを書くと、そのファイルを使う（none で使わない）。
// - 書いていなければ、よくある置き場所（ICON_CANDIDATES）から、最初に見つかったものを使う。
//   kyoudou コマンド（kit/.kyoudou/bin/kyoudou の ICON_CANDIDATES）も、同じ並びで探す。
// - 画像は、ログインした人の権限で GitHub から読み、/icon/<持ち主>/<名前>?p=<パス>&v=<版> で渡す。

export const ICON_CANDIDATES = [
  'public/icons/icon-192.png',
  'public/icon-192.png',
  'icon-192.png',
  'public/apple-touch-icon.png',
  'apple-touch-icon.png',
  'public/icon.svg',
  'icon.svg',
  'public/icons/icon-512.png',
  'public/icon-512.png',
  'icon-512.png',
  'public/favicon.svg',
  'favicon.svg',
  'public/favicon.png',
  'favicon.png',
];

// 大きすぎるファイルは使わない（アイコンは 192px なら数十 KB）
export const ICON_MAX_BYTES = 300 * 1024;

const TYPES = { png: 'image/png', svg: 'image/svg+xml', ico: 'image/x-icon', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };

// アイコンとして読んでよいパスか（リポジトリの中の、画像の拡張子のファイル。.. や先頭の / は使えない）
export function iconPathOk(p) {
  if (typeof p !== 'string' || !p || p.length > 200) return false;
  if (!/^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(p)) return false;
  if (p.split('/').some((s) => s === '.' || s === '..')) return false;
  return Object.prototype.hasOwnProperty.call(TYPES, extOf(p));
}

export function iconType(p) {
  return TYPES[extOf(p)] || 'application/octet-stream';
}

function extOf(p) {
  const m = /\.([A-Za-z0-9]+)$/.exec(p);
  return m ? m[1].toLowerCase() : '';
}

// GraphQL の 1 つのリポジトリの中で、ファイルがあるかと版（oid）・大きさを聞く部分
export function blobFields(paths, prefix = 'i') {
  return paths.map((p, i) => `${prefix}${i}: object(expression: ${JSON.stringify('HEAD:' + p)}) { ... on Blob { oid byteSize } }`).join('\n');
}

// GraphQL の返事から、使えるアイコンを選ぶ（見つからなければ null）
export function pickBlob(node, paths, prefix = 'i') {
  for (let i = 0; i < paths.length; i++) {
    const b = node && node[prefix + i];
    if (b && b.oid && Number(b.byteSize) > 0 && Number(b.byteSize) <= ICON_MAX_BYTES) return { path: paths[i], oid: b.oid };
  }
  return null;
}

// 画面がアイコンを読む URL（版が変わると URL も変わるので、ブラウザに長く覚えさせてよい）
export function iconUrl(owner, name, icon) {
  if (!icon) return '';
  return `/icon/${owner}/${name}?p=${encodeURIComponent(icon.path)}&v=${encodeURIComponent(String(icon.oid).slice(0, 12))}`;
}
