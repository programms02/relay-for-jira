// Thin, typed-ish wrappers around the Jira Cloud REST API.
import api, { route } from '@forge/api';

export class JiraError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const client = (asApp) => (asApp ? api.asApp() : api.asUser());

async function call(asApp, path, options = {}) {
  const res = await client(asApp).requestJira(path, {
    ...options,
    headers: {
      Accept: 'application/json',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {}),
    },
  });
  if (res.status === 204) return null;
  const raw = await res.text();
  let body = null;
  try {
    body = raw ? JSON.parse(raw) : null;
  } catch (e) {
    body = raw;
  }
  if (!res.ok) {
    const detail = body?.errorMessages?.join(' ') || JSON.stringify(body?.errors || body || {});
    throw new JiraError(res.status, `Jira API ${res.status}: ${detail}`);
  }
  return body;
}

const ISSUE_FIELDS = [
  'summary', 'status', 'assignee', 'reporter', 'priority', 'duedate', 'created', 'updated',
  'issuetype', 'description', 'issuelinks', 'labels', 'project', 'parent',
].join(',');

export const getIssue = (key, { asApp } = {}) =>
  call(asApp, route`/rest/api/3/issue/${key}?fields=${ISSUE_FIELDS}`);

export async function getChangelog(key, { asApp } = {}) {
  const body = await call(asApp, route`/rest/api/3/issue/${key}/changelog?maxResults=100`);
  return body?.values || [];
}

export async function getComments(key, { asApp } = {}) {
  const body = await call(asApp, route`/rest/api/3/issue/${key}/comment?maxResults=100&orderBy=created`);
  return body?.comments || [];
}

export async function getRemoteLinks(key, { asApp } = {}) {
  try {
    return (await call(asApp, route`/rest/api/3/issue/${key}/remotelink`)) || [];
  } catch (e) {
    return [];
  }
}

export async function searchIssues(jql, { fields = ISSUE_FIELDS, maxResults = 50, asApp } = {}) {
  const body = await call(asApp, route`/rest/api/3/search/jql`, {
    method: 'POST',
    body: JSON.stringify({ jql, fields: fields.split(','), maxResults }),
  });
  return body?.issues || [];
}

export const addComment = (key, adfBody, { asApp } = {}) =>
  call(asApp, route`/rest/api/3/issue/${key}/comment`, {
    method: 'POST',
    body: JSON.stringify({ body: adfBody }),
  });

export const assignIssue = (key, accountId, { asApp } = {}) =>
  call(asApp, route`/rest/api/3/issue/${key}/assignee`, {
    method: 'PUT',
    body: JSON.stringify({ accountId }),
  });

export const createIssue = (fields, { asApp } = {}) =>
  call(asApp, route`/rest/api/3/issue`, { method: 'POST', body: JSON.stringify({ fields }) });

export const linkIssues = (typeName, inwardKey, outwardKey, { asApp } = {}) =>
  call(asApp, route`/rest/api/3/issueLink`, {
    method: 'POST',
    body: JSON.stringify({ type: { name: typeName }, inwardIssue: { key: inwardKey }, outwardIssue: { key: outwardKey } }),
  });

export const getMyself = ({ asApp } = {}) => call(asApp, route`/rest/api/3/myself`);

export const getUser = (accountId, { asApp } = {}) => call(asApp, route`/rest/api/3/user?accountId=${accountId}`);

export async function searchUsers(query, { asApp } = {}) {
  const users = (await call(asApp, route`/rest/api/3/user/search?query=${query}&maxResults=10`)) || [];
  return users.filter((u) => u.accountType === 'atlassian' && u.active !== false);
}

export async function getAssignableUsers(projectKey, { asApp } = {}) {
  const users = (await call(asApp, route`/rest/api/3/user/assignable/search?project=${projectKey}&maxResults=50`)) || [];
  return users.filter((u) => u.accountType === 'atlassian' && u.active !== false);
}

export async function getProjects({ asApp } = {}) {
  const body = await call(asApp, route`/rest/api/3/project/search?maxResults=100&orderBy=name`);
  return (body?.values || []).map((p) => ({ id: p.id, key: p.key, name: p.name, style: p.style }));
}

export async function getIssueTypes(projectKey, { asApp } = {}) {
  const body = await call(asApp, route`/rest/api/3/issue/createmeta/${projectKey}/issuetypes?maxResults=50`);
  return (body?.issueTypes || body?.values || []).filter((t) => !t.subtask);
}

export async function getLinkTypes({ asApp } = {}) {
  const body = await call(asApp, route`/rest/api/3/issueLinkType`);
  return body?.issueLinkTypes || [];
}
