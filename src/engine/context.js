// Builds the handover context for a single Jira work item.
// Everything here is deterministic and grounded in Jira data, so the panel,
// the Rovo agent, the MCP tools and the reassignment trigger all agree.
import {
  adfToText, sentences, extractOpenTasks, extractDecisionItems, extractMentions, extractUrls,
} from './adf';
import { getIssue, getChangelog, getComments, getRemoteLinks } from './jira';

const DAY = 24 * 60 * 60 * 1000;

// Comments are where teams record what they decided, so we accept a broad set of signals there.
const DECISION_RE = /\b(decided|decision|agreed|we agree|going with|go with|we'll use|we will use|approved|signed off|chose|chosen|settled on|instead of|ruled out|rejected|won't|will not|final call|confirmed|requires? [\w ]{0,20}approval|needs? [\w ]{0,20}approval)\b/i;
// Descriptions are usually specs and requirements ("must", "only with"), so only explicit decision verbs count.
const STRONG_DECISION_RE = /\b(we decided|it was decided|decided to|agreed|signed off|ruled out|we chose|settled on|we are going with|we're going with|final call)\b/i;
const NEXT_STEP_RE = /\b(next step|todo|to-do|action item|need to|needs to|must|remaining|follow[- ]up|pending|before (we|the)|by (mon|tue|wed|thu|fri|sat|sun|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec))/i;
const QUESTION_RE = /\?\s*$/;
// Headings and form labels ("Decision to rollback") are not decisions or steps.
const MIN_STATEMENT_WORDS = 5;
const wordCount = (s) => s.split(/\s+/).filter(Boolean).length;

const isHuman = (user) => user && user.accountType !== 'app' && user.accountId;

export const RELAY_MARKER = '🔁 Relay handover brief';
export const isRelayComment = (comment) => adfToText(comment?.body).startsWith(RELAY_MARKER);

function personRef(user) {
  return user ? { accountId: user.accountId, displayName: user.displayName || 'Unknown' } : null;
}

// "Decision: we will…" → "We will…" (the section heading already says what it is).
const LABEL_PREFIX_RE = /^(decision|decided|agreed|next steps?|todo|to-do|action items?|open question|question)\s*[:\-–]\s*/i;

function clip(value, max = 280) {
  let s = (value || '').replace(/\s+/g, ' ').trim().replace(LABEL_PREFIX_RE, '');
  s = s.charAt(0).toUpperCase() + s.slice(1);
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function uniqueBy(items, keyFn) {
  const seen = new Set();
  return items.filter((item) => {
    const k = keyFn(item);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/**
 * Fetch everything Relay needs about an issue.
 * @param {string} key issue key
 * @param {{asApp?: boolean, light?: boolean, siteUrl?: string}} opts
 */
export async function buildIssueContext(key, opts = {}) {
  const { asApp = false, light = false } = opts;
  const [issue, changelog, comments, remoteLinks] = await Promise.all([
    getIssue(key, { asApp }),
    getChangelog(key, { asApp }),
    getComments(key, { asApp }),
    light ? Promise.resolve([]) : getRemoteLinks(key, { asApp }),
  ]);
  return analyse(issue, changelog, comments, remoteLinks, opts);
}

export function analyse(issue, changelog, comments, remoteLinks, opts = {}) {
  const now = opts.now || Date.now();
  const f = issue.fields || {};
  const assignee = personRef(f.assignee);
  const reporter = personRef(f.reporter);

  // ---- Description
  const descriptionText = adfToText(f.description);

  // ---- People with context
  const people = new Map();
  const touch = (user, role, at, weight = 1) => {
    if (!isHuman(user)) return;
    const p = people.get(user.accountId) || {
      accountId: user.accountId,
      displayName: user.displayName || 'Unknown',
      roles: new Set(),
      score: 0,
      touches: 0,
      lastActive: null,
    };
    p.roles.add(role);
    p.score += weight;
    p.touches += 1;
    if (at && (!p.lastActive || at > p.lastActive)) p.lastActive = at;
    if (user.displayName) p.displayName = user.displayName;
    people.set(user.accountId, p);
  };

  touch(f.reporter, 'reporter', f.created, 1);
  touch(f.assignee, 'assignee', f.updated, 2);

  // ---- Timeline from changelog
  const timeline = [{ at: f.created, kind: 'created', text: `Created by ${reporter?.displayName || 'someone'}` }];
  let reassignments = 0;
  let statusChanges = 0;
  for (const entry of changelog) {
    for (const item of entry.items || []) {
      if (item.field === 'status') {
        statusChanges += 1;
        timeline.push({ at: entry.created, kind: 'status', text: `${item.fromString || '—'} → ${item.toString || '—'}`, actor: personRef(entry.author) });
        touch(entry.author, 'moved status', entry.created, 1);
      } else if (item.field === 'assignee') {
        reassignments += 1;
        timeline.push({ at: entry.created, kind: 'assignee', text: `Assignee: ${item.fromString || 'Unassigned'} → ${item.toString || 'Unassigned'}`, actor: personRef(entry.author) });
        if (item.from) touch({ accountId: item.from, displayName: item.fromString, accountType: 'atlassian' }, 'previous assignee', entry.created, 3);
      } else if (['resolution', 'priority', 'duedate', 'Sprint', 'Fix Version'].includes(item.field)) {
        timeline.push({ at: entry.created, kind: 'field', text: `${item.field}: ${item.fromString || '—'} → ${item.toString || '—'}`, actor: personRef(entry.author) });
      }
    }
  }

  // ---- Comments: decisions, questions, next steps
  const decisions = [];
  const questions = [];
  const nextSteps = [];
  const links = [];
  const commentAuthors = [];

  const scanText = (body, author, at, source) => {
    const plain = adfToText(body);
    extractDecisionItems(body).forEach((d) => decisions.push({ text: clip(d), author, at, source, explicit: true }));
    extractOpenTasks(body).forEach((t) => nextSteps.push({ text: clip(t), author, at, source }));
    extractUrls(body).forEach((u) => links.push({ ...u, kind: classifyUrl(u.url) }));
    const parts = sentences(plain);
    for (let i = 0; i < parts.length; i += 1) {
      const s = parts[i];
      // Short questions ("Has Legal confirmed it?") need the sentence before them to make sense.
      const withLead = i > 0 && s.split(/\s+/).length < 14 && !QUESTION_RE.test(parts[i - 1]) ? `${parts[i - 1]} ${s}` : s;
      const decisionRe = source === 'description' ? STRONG_DECISION_RE : DECISION_RE;
      const substantial = wordCount(s) >= MIN_STATEMENT_WORDS;
      if (QUESTION_RE.test(s)) questions.push({ text: clip(withLead), author, at, source });
      else if (substantial && decisionRe.test(s)) decisions.push({ text: clip(s), author, at, source, explicit: false });
      else if (substantial && NEXT_STEP_RE.test(s)) nextSteps.push({ text: clip(s), author, at, source });
    }
    return plain;
  };

  if (f.description) scanText(f.description, reporter, f.created, 'description');
  extractMentions(f.description).forEach((m) => touch({ ...m, accountType: 'atlassian' }, 'mentioned', f.created, 1));

  comments.forEach((c, index) => {
    const author = personRef(c.author);
    if (!isHuman(c.author)) return; // skip app comments
    if (isRelayComment(c)) return; // skip Relay briefs posted on a user's behalf
    touch(c.author, 'commented', c.created, 2);
    commentAuthors.push({ accountId: c.author.accountId, at: c.created, index });
    timeline.push({ at: c.created, kind: 'comment', text: clip(adfToText(c.body), 140), actor: author });
    scanText(c.body, author, c.created, 'comment');
    extractMentions(c.body).forEach((m) => touch({ ...m, accountType: 'atlassian' }, 'mentioned', c.created, 1));
  });

  // A question counts as open when nobody else commented after it was asked.
  const openQuestions = questions.filter((q) => {
    if (q.source === 'description') return !commentAuthors.some((c) => c.accountId !== q.author?.accountId);
    return !commentAuthors.some((c) => c.at > q.at && c.accountId !== q.author?.accountId);
  });

  // ---- Linked knowledge
  for (const rl of remoteLinks || []) {
    const url = rl.object?.url;
    if (url) links.push({ url, title: rl.object?.title || url, kind: classifyUrl(url, rl.application?.type) });
  }

  // ---- Blockers & dependencies
  const blockers = [];
  const dependents = [];
  for (const l of f.issuelinks || []) {
    const name = (l.type?.name || '').toLowerCase();
    const other = l.inwardIssue || l.outwardIssue;
    if (!other) continue;
    const otherDone = other.fields?.status?.statusCategory?.key === 'done';
    const ref = { key: other.key, summary: other.fields?.summary, status: other.fields?.status?.name, done: otherDone };
    if (name === 'blocks') {
      if (l.inwardIssue && !otherDone) blockers.push({ ...ref, relation: l.type.inward || 'is blocked by' });
      if (l.outwardIssue) dependents.push({ ...ref, relation: l.type.outward || 'blocks' });
    } else {
      links.push({ url: null, issueKey: other.key, title: `${other.key} — ${other.fields?.summary || ''}`, kind: 'issue', relation: l.inwardIssue ? l.type?.inward : l.type?.outward });
    }
  }

  // ---- Risk
  const statusCategory = f.status?.statusCategory?.key;
  const isDone = statusCategory === 'done';
  const updatedAt = Date.parse(f.updated);
  const daysSinceUpdate = Math.floor((now - updatedAt) / DAY);
  // Compare calendar dates, not timestamps, so "due yesterday" is always 1 day overdue.
  const today = Date.parse(new Date(now).toISOString().slice(0, 10));
  const daysToDue = f.duedate ? Math.round((Date.parse(f.duedate) - today) / DAY) : null;
  const holders = [...people.values()].filter((p) => p.accountId !== assignee?.accountId && (p.roles.has('commented') || p.roles.has('previous assignee') || p.roles.has('reporter') || p.roles.has('moved status')));
  const documented = links.some((l) => l.kind === 'confluence' || l.kind === 'doc');

  const reasons = [];
  // Weights are tuned so that "only one person knows" alone is not an alarm,
  // but combined with deadlines, blockers or open questions it becomes one.
  let score = 0;
  if (!isDone && assignee && holders.length === 0) {
    score += 2;
    reasons.push(`Only ${assignee.displayName} has context on this work`);
  }
  if (!isDone && /^(highest|high|critical|blocker|urgent)$/i.test(f.priority?.name || '')) {
    score += 1;
    reasons.push(`${f.priority.name} priority`);
  }
  if (!isDone && daysToDue !== null && daysToDue < 0) {
    score += 2;
    reasons.push(overdueText(daysToDue, f.duedate));
  } else if (!isDone && daysToDue !== null && daysToDue <= 7) {
    score += 1;
    reasons.push(`Due in ${daysToDue} day${daysToDue === 1 ? '' : 's'}`);
  }
  if (blockers.length) {
    score += 2;
    reasons.push(`Blocked by ${blockers.map((b) => b.key).join(', ')}`);
  }
  if (openQuestions.length) {
    score += 1;
    reasons.push(`${openQuestions.length} unanswered question${openQuestions.length === 1 ? '' : 's'}`);
  }
  if (decisions.length && !documented) {
    score += 1;
    reasons.push('Decisions live only in comments');
  }
  if (!isDone && daysSinceUpdate >= 14) {
    score += 1;
    reasons.push(`No activity for ${daysSinceUpdate} days`);
  }
  const level = isDone ? 'low' : score >= 5 ? 'high' : score >= 3 ? 'medium' : 'low';

  const peopleList = [...people.values()]
    .map((p) => ({ ...p, roles: [...p.roles] }))
    .sort((a, b) => b.score - a.score || (b.lastActive || '').localeCompare(a.lastActive || ''));

  const result = {
    issue: {
      key: issue.key,
      id: issue.id,
      url: opts.siteUrl ? `${opts.siteUrl}/browse/${issue.key}` : null,
      summary: f.summary,
      status: f.status?.name,
      statusCategory,
      type: f.issuetype?.name,
      priority: f.priority?.name,
      assignee,
      reporter,
      created: f.created,
      updated: f.updated,
      dueDate: f.duedate || null,
      labels: f.labels || [],
      project: f.project ? { key: f.project.key, name: f.project.name } : null,
      parent: f.parent ? { key: f.parent.key, summary: f.parent.fields?.summary } : null,
    },
    description: clip(descriptionText, 600),
    stats: {
      ageDays: Math.floor((now - Date.parse(f.created)) / DAY),
      daysSinceUpdate,
      daysToDue,
      comments: commentAuthors.length,
      reassignments,
      statusChanges,
    },
    decisions: uniqueBy(decisions, (d) => d.text.toLowerCase()).slice(-8),
    openQuestions: uniqueBy(openQuestions, (q) => q.text.toLowerCase()).slice(-6),
    nextSteps: uniqueBy(nextSteps, (n) => n.text.toLowerCase()).slice(-8),
    blockers,
    dependents,
    people: peopleList.slice(0, 8),
    links: uniqueBy(links, (l) => l.url || l.issueKey).slice(0, 10),
    timeline: timeline.sort((a, b) => (a.at || '').localeCompare(b.at || '')).slice(-12),
    risk: { level, score, reasons, contextHolders: holders.length },
  };
  result.tldr = buildTldr(result);
  return result;
}

function classifyUrl(url, appType) {
  if (appType === 'com.atlassian.confluence' || /\/wiki\//.test(url || '')) return 'confluence';
  if (/docs\.google|notion\.so|sharepoint|dropbox|\.pdf$/i.test(url || '')) return 'doc';
  if (/\/browse\/[A-Z][A-Z0-9]+-\d+/.test(url || '')) return 'issue';
  return 'web';
}

// "Overdue by 2 days" reads well; "Overdue by 896 days" does not, so long delays show the date.
function overdueText(daysToDue, dueDate) {
  const late = Math.abs(daysToDue);
  return late > 60 ? `Overdue since ${dueDate}` : `Overdue by ${late} day${late === 1 ? '' : 's'}`;
}

function buildTldr(ctx) {
  const { issue, stats, decisions, openQuestions, blockers } = ctx;
  const parts = [];
  parts.push(`${issue.key} is "${issue.status}"${issue.assignee ? ` with ${issue.assignee.displayName}` : ' and unassigned'}`);
  if (stats.daysToDue !== null && issue.statusCategory !== 'done') {
    parts.push(stats.daysToDue < 0 ? overdueText(stats.daysToDue, issue.dueDate).toLowerCase() : `due in ${stats.daysToDue}d`);
  }
  const facts = [];
  if (decisions.length) facts.push(`${decisions.length} decision${decisions.length === 1 ? '' : 's'} recorded`);
  if (openQuestions.length) facts.push(`${openQuestions.length} open question${openQuestions.length === 1 ? '' : 's'}`);
  if (blockers.length) facts.push(`blocked by ${blockers.map((b) => b.key).join(', ')}`);
  let s = `${parts.join(', ')}.`;
  if (facts.length) {
    const sentence = facts.join(', ');
    s += ` ${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}.`;
  }
  return s;
}

/** Best candidate to take over, excluding the person who is leaving. */
export const looksLikeBot = (name) => /(^|[\s\-_])(bot|automation|integration|system|service account)([\s\-_]|$)|atlassian|bitbucket|confluence|\bjira\b|\d/i.test(name || '');

export function suggestOwner(ctx, excludeAccountId) {
  const candidate = ctx.people.find((p) => p.accountId !== excludeAccountId && !looksLikeBot(p.displayName) && (p.roles.includes('commented') || p.roles.includes('previous assignee') || p.roles.includes('reporter') || p.roles.includes('mentioned')));
  if (!candidate) return null;
  const why = candidate.roles.includes('previous assignee') ? 'worked on it before'
    : candidate.roles.includes('commented') ? 'involved in the discussion'
      : candidate.roles.includes('reporter') ? 'reported it'
        : 'mentioned in the discussion';
  return { accountId: candidate.accountId, displayName: candidate.displayName, why };
}

/** Compact shape for Rovo / MCP consumers (smaller payload, same facts). */
export function toAgentPayload(ctx) {
  const who = (p) => (p ? p.displayName : null);
  return {
    issue: { ...ctx.issue, assignee: who(ctx.issue.assignee), reporter: who(ctx.issue.reporter) },
    tldr: ctx.tldr,
    description: ctx.description,
    risk: ctx.risk,
    decisions: ctx.decisions.map((d) => ({ text: d.text, by: who(d.author), on: (d.at || '').slice(0, 10) })),
    openQuestions: ctx.openQuestions.map((q) => ({ text: q.text, askedBy: who(q.author), on: (q.at || '').slice(0, 10) })),
    nextSteps: ctx.nextSteps.map((n) => n.text),
    blockers: ctx.blockers,
    whoToAsk: ctx.people.map((p) => ({ name: p.displayName, roles: p.roles, lastActive: (p.lastActive || '').slice(0, 10) })),
    linkedKnowledge: ctx.links.map((l) => ({ title: l.title, url: l.url, kind: l.kind })),
    recentTimeline: ctx.timeline.slice(-6).map((t) => ({ on: (t.at || '').slice(0, 10), what: t.text })),
  };
}
