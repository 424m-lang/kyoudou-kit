// GitHub とのやりとり。ログインした人のトークン（GitHub App のユーザー用トークン）で、その人として操作する。

export const API = 'https://api.github.com';
const UA = 'kyoudou-board';

export class GitHubError extends Error {
  constructor(status, message, data) {
    super(message);
    this.name = 'GitHubError';
    this.status = status;
    this.data = data;
  }
}

// Cloudflare Workers では fetch をそのまま変数に入れて呼ぶとエラーになるので、包んで渡す
const defaultFetch = (...a) => fetch(...a);

export function tokenClient(token, fetchImpl = defaultFetch) {
  async function call(method, url, body) {
    const headers = {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': UA,
      Authorization: `Bearer ${token}`,
    };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetchImpl(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let data = null;
    if (text) {
      try { data = JSON.parse(text); } catch { data = null; }
    }
    if (!res.ok) throw new GitHubError(res.status, (data && data.message) || `GitHub が ${res.status} を返しました`, data);
    return data;
  }
  return {
    rest(method, path, body) {
      return call(method, API + path, body);
    },
    async graphql(query, variables) {
      const d = await call('POST', API + '/graphql', { query, variables });
      if (d && d.errors && d.errors.length) {
        const type = d.errors[0].type;
        const status = d.errors.some((e) => e.type === 'NOT_FOUND') ? 404 : type === 'FORBIDDEN' ? 403 : 502;
        throw new GitHubError(status, d.errors.map((e) => e.message).join(' / '), d);
      }
      return (d && d.data) || {};
    },
  };
}

// ログイン（OAuth）のトークン受け取り・更新
export async function oauthToken(params, fetchImpl = defaultFetch) {
  const res = await fetchImpl('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': UA },
    body: JSON.stringify(params),
  });
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  if (!res.ok || !data || data.error || !data.access_token) {
    throw new GitHubError(
      res.ok ? 400 : res.status,
      (data && (data.error_description || data.error)) || 'GitHub からトークンを受け取れませんでした',
      data,
    );
  }
  return data;
}
