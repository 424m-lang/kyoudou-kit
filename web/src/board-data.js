// ボード（kit/.kyoudou/board/index.html）が読む window.KYOUDOU_DATA を、GitHub の GraphQL から組み立てる。
// 形は kyoudou board（gh issue list / gh pr list --json …）が書き出すものとそろえてある。

import { GitHubError } from './github.js';
import { parseConfig, cfg } from './config.js';

// ラベルの名前。kyoudou コマンドと同じ
export const L = {
  card: '作業カード',
  wait: '採用待ち',
  adopt: '採用',
  hold: '保留',
  decline: '見送り',
  combined: '統合済み',
  meeting: '会議メモ',
  board: '共同作業ボード', // 共同作業ボードの設定の Issue（メンバーの表示）
};

// メンバーの表示（名前・色）。共同作業ボードの Issue に、1 人 1 つのコメントで残す
export const PROFILE_MARK = '<!-- kyoudou:profile -->';
export const PROFILE_ISSUE_MARK = '<!-- kyoudou:profiles -->';

const MAX_ISSUE_PAGES = 10; // 50 件 × 10 = 500 件（kyoudou board と同じ上限）
const MAX_PR_PAGES = 4; //    50 件 × 4  = 200 件
const MAX_MEETING_PAGES = 4; // 50 件 × 4 = 200 件（kyoudou board と同じ上限）

const Q_META = `query($owner: String!, $name: String!) {
  viewer { login }
  repository(owner: $owner, name: $name) {
    nameWithOwner
    viewerPermission
    defaultBranchRef { name }
    config: object(expression: "HEAD:.kyoudou/config") { ... on Blob { text } }
  }
}`;

const Q_ISSUES = `query($owner: String!, $name: String!, $label: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    issues(first: 50, after: $after, labels: [$label], orderBy: {field: CREATED_AT, direction: DESC}) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number title url body state stateReason createdAt updatedAt closedAt
        author { login }
        assignees(first: 10) { nodes { login } }
        labels(first: 30) { nodes { name } }
        comments(last: 100) { nodes { author { login } body createdAt url } }
      }
    }
  }
}`;

// 会議メモ（ラベル「会議メモ」の Issue）。コメントは使わないので読まない
const Q_MEETINGS = `query($owner: String!, $name: String!, $label: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    issues(first: 50, after: $after, labels: [$label], orderBy: {field: CREATED_AT, direction: DESC}) {
      pageInfo { hasNextPage endCursor }
      nodes { number title url body state createdAt updatedAt author { login } }
    }
  }
}`;

const Q_PRS = `query($owner: String!, $name: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(first: 50, after: $after, orderBy: {field: CREATED_AT, direction: DESC}) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number title url state isDraft createdAt mergedAt closedAt headRefName mergeable
        author { login }
        mergedBy { login }
        files(first: 100) { nodes { path } }
        closingIssuesReferences(first: 10) { nodes { number } }
      }
    }
  }
}`;

// リポジトリのメンバー（書き込める人でないと読めない。読めなければ null）
const Q_MEMBERS = `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    collaborators(first: 100) { edges { permission node { login } } }
  }
}`;

// メンバーの表示（共同作業ボードの Issue のコメント）
const Q_PROFILES = `query($owner: String!, $name: String!, $label: String!) {
  repository(owner: $owner, name: $name) {
    issues(first: 5, labels: [$label], states: [OPEN, CLOSED], orderBy: {field: CREATED_AT, direction: ASC}) {
      nodes { number body comments(last: 100) { nodes { author { login } body updatedAt } } }
    }
  }
}`;

const nodes = (c) => (c && c.nodes) || [];
const who = (a) => (a && a.login ? { login: a.login } : null);

// リポジトリの基本情報と、キットの設定
export async function loadMeta(client, owner, name) {
  const d = await client.graphql(Q_META, { owner, name });
  const r = d.repository;
  if (!r) throw new GitHubError(404, `${owner}/${name} が見つかりません`);
  const text = r.config && typeof r.config.text === 'string' ? r.config.text : null;
  return {
    viewer: d.viewer && d.viewer.login,
    repo: r.nameWithOwner,
    permission: r.viewerPermission || 'NONE',
    defaultBranch: (r.defaultBranchRef && r.defaultBranchRef.name) || 'main',
    hasKit: text !== null,
    conf: parseConfig(text || ''),
  };
}

async function paginate(client, query, vars, pick, maxPages) {
  const out = [];
  let after = null;
  for (let i = 0; i < maxPages; i++) {
    const d = await client.graphql(query, { ...vars, after });
    const conn = pick(d);
    if (!conn) throw new GitHubError(404, `${vars.owner}/${vars.name} が見つかりません`);
    out.push(...nodes(conn));
    if (!conn.pageInfo || !conn.pageInfo.hasNextPage) break;
    after = conn.pageInfo.endCursor;
  }
  return out;
}

export function shapeIssue(i) {
  return {
    number: i.number,
    title: i.title,
    url: i.url,
    body: i.body || '',
    state: i.state,
    stateReason: i.stateReason || '',
    createdAt: i.createdAt,
    updatedAt: i.updatedAt,
    closedAt: i.closedAt || null,
    author: who(i.author),
    assignees: nodes(i.assignees).map(who).filter(Boolean),
    labels: nodes(i.labels).map((l) => ({ name: l.name })),
    comments: nodes(i.comments).map((c) => ({ author: who(c.author), body: c.body || '', createdAt: c.createdAt, url: c.url })),
  };
}

export function shapeMeeting(i) {
  return {
    number: i.number,
    title: i.title,
    url: i.url,
    body: i.body || '',
    state: i.state,
    createdAt: i.createdAt,
    updatedAt: i.updatedAt,
    author: who(i.author),
  };
}

export function shapePr(p) {
  return {
    number: p.number,
    title: p.title,
    url: p.url,
    state: p.state,
    isDraft: !!p.isDraft,
    createdAt: p.createdAt,
    mergedAt: p.mergedAt || null,
    closedAt: p.closedAt || null,
    headRefName: p.headRefName,
    mergeable: p.mergeable,
    author: who(p.author),
    mergedBy: who(p.mergedBy),
    files: nodes(p.files).map((f) => ({ path: f.path })),
    closingIssuesReferences: nodes(p.closingIssuesReferences).map((x) => ({ number: x.number })),
  };
}

export async function loadMembers(client, owner, name) {
  try {
    const d = await client.graphql(Q_MEMBERS, { owner, name });
    const c = d.repository && d.repository.collaborators;
    if (!c) return null;
    return (c.edges || []).filter((e) => e && e.node && e.node.login)
      .map((e) => ({ login: e.node.login, permission: String(e.permission || '').toLowerCase() }));
  } catch (e) {
    if (e && e.status === 401) throw e;
    return null;
  }
}

// 招待中の人（リポジトリの管理者で、GitHub App に Administration の読み取りの権限があるときだけ読める）
export async function loadInvitations(client, owner, name) {
  try {
    const list = await client.rest('GET', `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/invitations?per_page=100`);
    return (Array.isArray(list) ? list : []).filter((x) => x && x.invitee && x.invitee.login)
      .map((x) => ({ login: x.invitee.login, createdAt: x.created_at || '' }));
  } catch (e) {
    if (e && e.status === 401) throw e;
    return null;
  }
}

export async function loadProfiles(client, owner, name) {
  try {
    const d = await client.graphql(Q_PROFILES, { owner, name, label: L.board });
    const out = [];
    for (const i of nodes(d.repository && d.repository.issues)) {
      if (!String(i.body || '').includes(PROFILE_ISSUE_MARK)) continue;
      for (const c of nodes(i.comments)) {
        if (c && c.author && c.author.login && String(c.body || '').includes(PROFILE_MARK)) {
          out.push({ login: c.author.login, body: c.body, updatedAt: c.updatedAt || '' });
        }
      }
    }
    return out;
  } catch (e) {
    if (e && e.status === 401) throw e;
    return [];
  }
}

export async function buildBoardData(client, owner, name, { version = '', now = new Date() } = {}) {
  const [meta, issues, prs, meetings, members, profiles, invitations] = await Promise.all([
    loadMeta(client, owner, name),
    paginate(client, Q_ISSUES, { owner, name, label: L.card }, (d) => d.repository && d.repository.issues, MAX_ISSUE_PAGES),
    paginate(client, Q_PRS, { owner, name }, (d) => d.repository && d.repository.pullRequests, MAX_PR_PAGES),
    paginate(client, Q_MEETINGS, { owner, name, label: L.meeting }, (d) => d.repository && d.repository.issues, MAX_MEETING_PAGES),
    loadMembers(client, owner, name),
    loadProfiles(client, owner, name),
    loadInvitations(client, owner, name),
  ]);
  const conf = meta.conf;
  const data = {
    version,
    generatedAt: now.toISOString().replace(/\.\d{3}Z$/, 'Z'),
    project: cfg(conf, 'project_name', name),
    repo: meta.repo,
    leaders: cfg(conf, 'leader', ''),
    me: meta.viewer || '',
    mainBranch: cfg(conf, 'main_branch', meta.defaultBranch),
    prototypeBeforeAdopt: cfg(conf, 'prototype_before_adopt', 'yes'),
    autoMerge: cfg(conf, 'auto_merge', 'off'),
    issues: issues.map(shapeIssue),
    prs: prs.map(shapePr),
    meetings: meetings.map(shapeMeeting),
    members,
    invitations,
    profiles,
  };
  return { data, meta };
}
