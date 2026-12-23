// ログイン状態（セッション）を、暗号化したクッキーに入れて持ち歩くための道具。
// サーバー側には何も保存しない。Web Crypto だけを使うので、Cloudflare Workers でも Node.js でも動く。

const te = new TextEncoder();
const td = new TextDecoder();
const keyCache = new Map();

export function b64uEncode(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (let i = 0; i < arr.length; i++) s += String.fromCharCode(arr[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function b64uDecode(str) {
  const s = String(str).replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(s + '==='.slice((s.length + 3) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function aesKey(secret) {
  if (!secret || String(secret).length < 32) {
    throw new Error('SESSION_SECRET が未設定か短すぎます（32文字以上のランダムな文字列にしてください）。');
  }
  let key = keyCache.get(secret);
  if (!key) {
    const raw = await crypto.subtle.digest('SHA-256', te.encode('kyoudou-board/session/v1\n' + secret));
    key = await crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
    keyCache.set(secret, key);
  }
  return key;
}

// purpose を変えると、別の用途のクッキーとしては読めなくなる（取り違え防止）
export async function seal(obj, secret, purpose) {
  const key = await aesKey(secret);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: te.encode(purpose) },
    key,
    te.encode(JSON.stringify(obj)),
  );
  return b64uEncode(iv) + '.' + b64uEncode(ct);
}

export async function unseal(str, secret, purpose) {
  try {
    const [a, b] = String(str || '').split('.');
    if (!a || !b) return null;
    const key = await aesKey(secret);
    const pt = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: b64uDecode(a), additionalData: te.encode(purpose) },
      key,
      b64uDecode(b),
    );
    return JSON.parse(td.decode(pt));
  } catch {
    return null;
  }
}

export function randomToken(bytes = 24) {
  return b64uEncode(crypto.getRandomValues(new Uint8Array(bytes)));
}

async function sha256(text) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', te.encode(text)));
}

// CSP の 'sha256-…' 用（ふつうの base64）
export async function sha256b64(text) {
  const h = await sha256(text);
  let s = '';
  for (let i = 0; i < h.length; i++) s += String.fromCharCode(h[i]);
  return btoa(s);
}

// PKCE の code_challenge 用（base64url）
export async function sha256b64url(text) {
  return b64uEncode(await sha256(text));
}

export function safeEqual(a, b) {
  a = String(a == null ? '' : a);
  b = String(b == null ? '' : b);
  if (!a || a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

export function parseCookies(header) {
  const out = {};
  String(header || '').split(';').forEach((part) => {
    const i = part.indexOf('=');
    if (i < 0) return;
    const k = part.slice(0, i).trim();
    if (k && !(k in out)) out[k] = part.slice(i + 1).trim();
  });
  return out;
}

export function serializeCookie(name, value, { maxAge, secure, path = '/', httpOnly = true, sameSite = 'Lax' } = {}) {
  let c = `${name}=${value}; Path=${path}; SameSite=${sameSite}`;
  if (httpOnly) c += '; HttpOnly';
  if (secure) c += '; Secure';
  if (maxAge != null) c += `; Max-Age=${maxAge}`;
  return c;
}
