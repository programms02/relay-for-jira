import Resolver from '@forge/resolver';
import { buildIssueContext, toAgentPayload, RELAY_MARKER, isRelayComment } from './engine/context';
import {
  buildHandoverPlan, createHandoverPack, postBrief, resolvePerson,
} from './engine/handover';
import { seedDemo } from './engine/seed';
import { extractMentions } from './engine/adf';
import {
  getProjects, searchUsers, getComments, getUser,
} from './engine/jira';

// ---------------------------------------------------------------------------
// UI resolvers (issue panel + global page). Run as the signed-in user.
// ---------------------------------------------------------------------------
const resolver = new Resolver();

const siteUrlFrom = (context) => context?.siteUrl || null;

resolver.define('getIssueContext', async ({ payload, context }) => {
  const key = payload.issueKey || context?.extension?.issue?.key;
  return buildIssueContext(key, { siteUrl: siteUrlFrom(context) });
});

resolver.define('postBrief', async ({ payload, context }) => {
  const newOwner = payload.newOwnerId ? await resolvePerson(payload.newOwnerId) : null;
  return postBrief(payload.issueKey, { newOwner, siteUrl: siteUrlFrom(context) });
});

resolver.define('getHandoverPlan', async ({ payload, context }) =>
  buildHandoverPlan(payload.accountId || null, { siteUrl: siteUrlFrom(context) }));

resolver.define('createHandoverPack', async ({ payload, context }) =>
  createHandoverPack({ ...payload, siteUrl: siteUrlFrom(context) }));

resolver.define('getProjects', async () => getProjects());

resolver.define('seedDemo', async ({ payload }) => seedDemo(payload.projectKey));

export const handler = resolver.getDefinitions();

// ---------------------------------------------------------------------------
// Rovo actions (also exposed as MCP tools). Run with the invoking user's access.
// ---------------------------------------------------------------------------
const ISSUE_KEY_RE = /[A-Z][A-Z0-9_]+-\d+/;

function normaliseKey(raw) {
  const m = String(raw || '').toUpperCase().match(ISSUE_KEY_RE);
  if (!m) throw new Error(`"${raw}" is not a Jira work item key (expected something like PROJ-123).`);
  return m[0];
}

function issueKeyFrom(payload) {
  return normaliseKey(payload.issueKey || payload.context?.jira?.issueKey);
}

async function personFromName(name) {
  if (!name || /^(me|myself|i)$/i.test(name.trim())) return resolvePerson(null);
  const matches = await searchUsers(name.trim());
  if (!matches.length) throw new Error(`No active user matches "${name}".`);
  return { accountId: matches[0].accountId, displayName: matches[0].displayName };
}

const safe = (fn) => async (payload, context) => {
  try {
    return await fn(payload || {}, context || {});
  } catch (e) {
    return { error: e.message };
  }
};

export const getHandoverBriefAction = safe(async (payload) => {
  const ctx = await buildIssueContext(issueKeyFrom(payload));
  return toAgentPayload(ctx);
});

export const findContextHoldersAction = safe(async (payload) => {
  const ctx = await buildIssueContext(issueKeyFrom(payload), { light: true });
  return {
    issueKey: ctx.issue.key,
    currentAssignee: ctx.issue.assignee?.displayName || null,
    contextHolders: ctx.people.map((p) => ({ name: p.displayName, roles: p.roles, lastActive: (p.lastActive || '').slice(0, 10) })),
    risk: ctx.risk,
  };
});

export const getPersonHandoverPlanAction = safe(async (payload) => {
  const person = await personFromName(payload.personName);
  const plan = await buildHandoverPlan(person.accountId);
  return {
    person: plan.person.displayName,
    headline: plan.headline,
    totals: plan.totals,
    items: plan.items.map((i) => ({
      key: i.key,
      summary: i.summary,
      status: i.status,
      dueDate: i.dueDate,
      risk: i.risk.level,
      riskReasons: i.risk.reasons,
      decisions: i.decisions,
      openQuestions: i.openQuestions,
      nextSteps: i.nextSteps,
      suggestedOwner: i.suggestedOwner ? `${i.suggestedOwner.displayName} (${i.suggestedOwner.why})` : null,
    })),
  };
});

export const postHandoverBriefAction = safe(async (payload) => {
  const key = issueKeyFrom(payload);
  const newOwner = payload.newOwnerName ? await personFromName(payload.newOwnerName) : null;
  const res = await postBrief(key, { newOwner });
  return { ...res, message: `Posted a handover brief on ${key}${newOwner ? ` for ${newOwner.displayName}` : ''}.` };
});

export const createHandoverPackAction = safe(async (payload) => {
  const person = await personFromName(payload.personName);
  const res = await createHandoverPack({
    accountId: person.accountId,
    projectKey: payload.projectKey ? String(payload.projectKey).toUpperCase() : undefined,
    reason: payload.reason || 'Time off',
    returnDate: payload.returnDate,
    postBriefs: payload.postBriefs !== false,
    reassign: false,
  });
  return res.created
    ? { ...res, message: `Created handover ${res.key} covering ${res.totals.items} items and briefed each one.` }
    : res;
});

// ---------------------------------------------------------------------------
// Trigger: when work is reassigned, brief the new assignee automatically.
// ---------------------------------------------------------------------------
const RECENT_BRIEF_MS = 15 * 60 * 1000;

export async function onIssueAssigned(event) {
  try {
    const key = event?.issue?.key;
    const change = (event?.changelog?.items || []).find((i) => i.field === 'assignee') || event?.changelog || {};
    const fromId = change.from;
    const toId = change.to;
    if (!key || !fromId || !toId || fromId === toId) return; // only real handovers

    // Avoid double briefs: skip only if Relay already briefed this same person recently
    // (for example when the handover pack reassigns an item to its suggested owner).
    const comments = await getComments(key, { asApp: true });
    const alreadyBriefed = comments.some((c) => isRelayComment(c)
      && Date.now() - Date.parse(c.created) < RECENT_BRIEF_MS
      && extractMentions(c.body).some((m) => m.accountId === toId));
    if (alreadyBriefed) return;

    const [newOwner, previousOwner] = await Promise.all([
      getUser(toId, { asApp: true }).then((u) => ({ accountId: u.accountId, displayName: u.displayName })),
      getUser(fromId, { asApp: true }).then((u) => ({ accountId: u.accountId, displayName: u.displayName })).catch(() => null),
    ]);

    const ctx = await buildIssueContext(key, { asApp: true, light: true });
    // Only brief when there is real context to pass on.
    if (!ctx.decisions.length && !ctx.openQuestions.length && !ctx.nextSteps.length && ctx.stats.comments === 0) return;

    await postBrief(key, { asApp: true, newOwner, previousOwner });
  } catch (e) {
    console.error(`${RELAY_MARKER} trigger failed`, e);
  }
}
