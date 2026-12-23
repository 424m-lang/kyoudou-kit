// .kyoudou/config（key=value の行）を読む。
// kyoudou コマンドの cfg と同じく、同じキーが何度も出てきたら最後の行を使う。

export function parseConfig(text) {
  const conf = {};
  for (const raw of String(text || '').split('\n')) {
    const line = raw.replace(/\r$/, '');
    const m = /^([A-Za-z0-9_]+)=(.*)$/.exec(line);
    if (m) conf[m[1]] = m[2];
  }
  return conf;
}

export function cfg(conf, key, def = '') {
  const v = conf && conf[key];
  return v ? v : def;
}

// リーダーの GitHub ユーザー名の一覧（カンマ区切り・空白は無視）
export function leadersOf(conf) {
  return cfg(conf, 'leader').replace(/\s+/g, '').split(',').filter(Boolean);
}

// GitHub のユーザー名は大文字・小文字を区別しない
export function isLeader(conf, login) {
  const l = String(login || '').toLowerCase();
  return !!l && leadersOf(conf).some((x) => x.toLowerCase() === l);
}

// ---------------------------------------------------------------------
// 共同作業キットの版（.kyoudou/version。kyoudou コマンドの kv_get・ver_lt と同じ決まり）
// ---------------------------------------------------------------------
const VERSION_RE = /^\d+(\.\d+)*$/;

// 版のファイルを読む。版の番号が読めなければ null
export function parseKitVersion(text) {
  const c = parseConfig(text);
  const version = cfg(c, 'version').trim();
  if (!VERSION_RE.test(version)) return null;
  const recommended = cfg(c, 'recommended').trim();
  return {
    version,
    date: cfg(c, 'date').trim().slice(0, 20),
    recommended: VERSION_RE.test(recommended) ? recommended : '',
    note: cfg(c, 'recommended_note').trim().slice(0, 200),
    source: cfg(c, 'source').trim().slice(0, 100),
  };
}

// 0.3.0 のような、数字をドットでつないだ版。a が b より前なら true
export function versionLess(a, b) {
  const x = String(a || '0').split('.').map((v) => parseInt(v, 10) || 0);
  const y = String(b || '0').split('.').map((v) => parseInt(v, 10) || 0);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const p = x[i] || 0;
    const q = y[i] || 0;
    if (p !== q) return p < q;
  }
  return false;
}

// 入っている版（版のファイルがなかったころのキットは 0.2.0）と、最新の版から、リーダーに知らせることを決める。
// 更新をおすすめする版より前なら { version, date, note, have }、そうでなければ null
export const KIT_VERSION_BEFORE_FILE = '0.2.0';
export function kitUpdateFor(installedText, latest) {
  if (!latest || !latest.recommended) return null;
  const installed = installedText != null ? parseKitVersion(installedText) : null;
  const have = installed ? installed.version : KIT_VERSION_BEFORE_FILE;
  if (!versionLess(have, latest.recommended)) return null;
  return { version: latest.version, date: latest.date, note: latest.note, have };
}
