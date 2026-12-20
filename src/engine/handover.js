// Person-level handover: what is in flight, what is at risk, who should take it.
import { buildIssueContext, suggestOwner, RELAY_MARKER } from './context';
import {
  searchIssues, createIssue, linkIssues, addComment, assignIssue, getIssueTypes, getLinkTypes, getUser, getMyself,
} from './jira';
import {
  doc, paragraph, heading, text, strong, em, link, mention, bulletList, panel, table, rule,
} from './adf';

const RISK_ORDER = { high: 0, medium: 1, low: 2 };

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next;
      next += 1;
      try {
        results[i] = await fn(items[i], i);
      } catch (e) {
        results[i] = { error: e.message, key: items[i]?.key };
      }
    }
  });
  await Promise.all(workers);
  return results;
}

export async function resolvePerson(accountId, { asApp } = {}) {
  if (!accountId) {
    const me = await getMyself({ asApp });
    return { accountId: me.accountId, displayName: me.displayName };
  }
  const u = await getUser(accountId, { asApp });
  return { accountId: u.accountId, displayName: u.displayName };
}

/**
 * Everything a person is currently responsible for, with handover risk per item.
 */
export async function buildHandoverPlan(accountId, { asApp = false, siteUrl, limit = 25 } = {}) {
  const person = await resolvePerson(accountId, { asApp });
  const jql = `assignee = "${person.accountId}" AND statusCategory != Done ORDER BY priority DESC, duedate ASC, updated DESC`;
  const issues = await searchIssues(jql, { maxResults: limit, fields: 'summary', asApp });

  const contexts = await mapLimit(issues, 5, (i) => buildIssueContext(i.key, { asApp, light: true, siteUrl }));
  const items = contexts
    .filter((c) => c && !c.error)
    .map((ctx) => ({
      key: ctx.issue.key,
      url: ctx.issue.url,
      summary: ctx.issue.summary,
      status: ctx.issue.status,
      statusCategory: ctx.issue.statusCategory,
      priority: ctx.issue.priority,
      dueDate: ctx.issue.dueDate,
      project: ctx.issue.project,
      risk: ctx.risk,
      tldr: ctx.tldr,
      decisions: ctx.decisions.map((d) => ({ text: d.text, by: d.author?.displayName, on: (d.at || '').slice(0, 10) })),
      openQuestions: ctx.openQuestions.map((q) => ({ text: q.text, by: q.author?.displayName })),
      nextSteps: ctx.nextSteps.map((n) => n.text),
      blockers: ctx.blockers.map((b) => b.key),
      suggestedOwner: suggestOwner(ctx, person.accountId),
    }))
    .sort((a, b) => RISK_ORDER[a.risk.level] - RISK_ORDER[b.risk.level] || b.risk.score - a.risk.score);

  const totals = {
    items: items.length,
    high: items.filter((i) => i.risk.level === 'high').length,
    medium: items.filter((i) => i.risk.level === 'medium').length,
    soleContext: items.filter((i) => i.risk.contextHolders === 0).length,
    decisions: items.reduce((n, i) => n + i.decisions.length, 0),
    openQuestions: items.reduce((n, i) => n + i.openQuestions.length, 0),
    overdue: items.filter((i) => i.risk.reasons.some((r) => r.startsWith('Overdue'))).length,
    withoutOwner: items.filter((i) => !i.suggestedOwner).length,
  };

  const headline = totals.items === 0
    ? `${person.displayName} has no open work assigned. Nothing to hand over.`
    : `${person.displayName} has ${totals.items} open item${totals.items === 1 ? '' : 's'}. `
      + `${totals.soleContext} of them depend only on ${person.displayName}'s knowledge`
      + `${totals.decisions ? `, and ${totals.decisions} decision${totals.decisions === 1 ? '' : 's'} need to be passed on` : ''}.`;

  return { person, totals, headline, items, failed: contexts.filter((c) => c?.error).map((c) => c.key) };
}

// ---------------- Writing back to Jira ----------------

/** ADF comment that briefs the next owner of a single work item. */
export function briefCommentAdf(ctx, { newOwner, previousOwner, reason } = {}) {
  const intro = [strong(RELAY_MARKER)];
  if (newOwner) intro.push(text(' for '), mention(newOwner.accountId, newOwner.displayName));
  if (previousOwner) intro.push(text(` — picking up from ${previousOwner.displayName}`));
  if (reason) intro.push(text(` (${reason})`));

  const blocks = [paragraph(...intro), paragraph(em(ctx.tldr))];
  if (ctx.decisions.length) {
    blocks.push(paragraph(strong('Decisions already made')));
    blocks.push(bulletList(ctx.decisions.slice(-4).map((d) => [text(d.text), em(` — ${d.author?.displayName || 'unknown'}, ${(d.at || '').slice(0, 10)}`)])));
  }
  if (ctx.openQuestions.length) {
    blocks.push(paragraph(strong('Open questions')));
    blocks.push(bulletList(ctx.openQuestions.slice(-3).map((q) => [text(q.text), em(` — asked by ${q.author?.displayName || 'unknown'}`)])));
  }
  if (ctx.nextSteps.length) {
    blocks.push(paragraph(strong('Next steps')));
    blocks.push(bulletList(ctx.nextSteps.slice(-4).map((n) => n.text)));
  }
  if (ctx.blockers.length) {
    blocks.push(paragraph(strong('Blocked by: '), text(ctx.blockers.map((b) => `${b.key} (${b.status})`).join(', '))));
  }
  const askable = ctx.people.filter((p) => p.accountId !== newOwner?.accountId).slice(0, 3);
  if (askable.length) {
    const who = [strong('Who to ask: ')];
    askable.forEach((p, i) => {
      if (i) who.push(text(', '));
      who.push(mention(p.accountId, p.displayName));
      who.push(text(` (${p.roles[0]})`));
    });
    blocks.push(paragraph(...who));
  }
  if (ctx.risk.reasons.length) {
    blocks.push(panel(ctx.risk.level === 'high' ? 'warning' : 'note', paragraph(strong(`Handover risk: ${ctx.risk.level.toUpperCase()}. `), text(ctx.risk.reasons.join(' · ')))));
  }
  blocks.push(paragraph(em('Generated by Relay from this work item\'s history. Open the Relay panel for the full context.')));
  return doc(...blocks);
}

/** Post a brief on one issue. */
export async function postBrief(key, { asApp = false, newOwner, previousOwner, reason, siteUrl } = {}) {
  const ctx = await buildIssueContext(key, { asApp, siteUrl });
  await addComment(key, briefCommentAdf(ctx, { newOwner, previousOwner, reason }), { asApp });
  return { key, posted: true, risk: ctx.risk.level };
}

async function pickIssueType(projectKey, asApp) {
  const types = await getIssueTypes(projectKey, { asApp });
  const preferred = ['Task', 'Story', 'Item', 'Request'];
  return types.find((t) => preferred.includes(t.name)) || types[0];
}

async function pickRelatesLinkType(asApp) {
  const types = await getLinkTypes({ asApp });
  const relates = types.find((t) => /relat/i.test(t.name)) || types.find((t) => !/block|clone|duplicat/i.test(t.name)) || types[0];
  return relates?.name;
}

/**
 * Create a handover work item that collects every in-flight item, links them,
 * and optionally briefs (and reassigns) each item.
 */
export async function createHandoverPack({
  accountId, projectKey, reason = 'Time off', returnDate, owners = {}, postBriefs = true, reassign = false, asApp = false, siteUrl,
}) {
  const plan = await buildHandoverPlan(accountId, { asApp, siteUrl });
  if (!plan.items.length) return { created: false, message: plan.headline };

  const targetProject = projectKey || plan.items[0].project?.key;
  const issueType = await pickIssueType(targetProject, asApp);
  if (!issueType) throw new Error(`No usable issue type in project ${targetProject}`);

  const ownerFor = (item) => owners[item.key] || item.suggestedOwner || null;
  const { person, totals } = plan;

  const description = doc(
    panel('info', paragraph(
      strong(`${person.displayName} is handing over ${totals.items} open item${totals.items === 1 ? '' : 's'}`),
      text(` · Reason: ${reason}`),
      text(returnDate ? ` · Back on ${returnDate}` : ''),
    )),
    paragraph(text(plan.headline)),
    heading(3, 'At a glance'),
    bulletList([
      [strong(`${totals.high}`), text(' high-risk items')],
      [strong(`${totals.soleContext}`), text(` items where only ${person.displayName} has context`)],
      [strong(`${totals.decisions}`), text(' decisions to pass on')],
      [strong(`${totals.openQuestions}`), text(' open questions')],
      [strong(`${totals.withoutOwner}`), text(' items with no obvious new owner')],
    ]),
    heading(3, 'Handover table'),
    table(
      ['Work item', 'Risk', 'Why', 'Suggested owner'],
      plan.items.map((i) => {
        const o = ownerFor(i);
        return [
          [siteUrl ? link(i.key, `${siteUrl}/browse/${i.key}`) : strong(i.key), text(` ${i.summary}`)],
          i.risk.level.toUpperCase(),
          i.risk.reasons.join(' · ') || 'Low risk',
          o ? [mention(o.accountId, o.displayName), text(o.why ? ` (${o.why})` : '')] : 'Needs an owner',
        ];
      }),
    ),
    rule(),
    heading(3, 'Context per item'),
    ...plan.items.flatMap((i) => [
      heading(4, `${i.key} — ${i.summary}`),
      paragraph(em(i.tldr)),
      i.decisions.length ? bulletList(i.decisions.map((d) => [strong('Decided: '), text(d.text), em(` — ${d.by || 'unknown'} ${d.on}`)])) : null,
      i.openQuestions.length ? bulletList(i.openQuestions.map((q) => [strong('Open: '), text(q.text)])) : null,
      i.nextSteps.length ? bulletList(i.nextSteps.map((n) => [strong('Next: '), text(n)])) : null,
    ]),
    paragraph(em('Generated by Relay. Each item above also has a handover brief in its comments.')),
  );

  const created = await createIssue({
    project: { key: targetProject },
    issuetype: { id: issueType.id },
    summary: `Handover: ${person.displayName} — ${reason}${returnDate ? ` (back ${returnDate})` : ''}`,
    description,
    labels: ['relay-handover'],
  }, { asApp });

  const linkType = await pickRelatesLinkType(asApp);
  const results = await mapLimit(plan.items, 4, async (item) => {
    const o = ownerFor(item);
    const out = { key: item.key, linked: false, briefed: false, reassigned: false, errors: [] };
    const attempt = async (label, fn) => {
      try {
        await fn();
        return true;
      } catch (e) {
        console.error(`Relay: ${label} failed for ${item.key}: ${e.message}`);
        out.errors.push(`${label}: ${e.message}`);
        return false;
      }
    };
    if (linkType) out.linked = await attempt('link', () => linkIssues(linkType, created.key, item.key, { asApp }));
    if (postBriefs) out.briefed = await attempt('brief', () => postBrief(item.key, { asApp, newOwner: o, previousOwner: person, reason, siteUrl }));
    if (reassign && o) out.reassigned = await attempt('reassign', () => assignIssue(item.key, o.accountId, { asApp }));
    return out;
  });

  return {
    created: true,
    key: created.key,
    url: siteUrl ? `${siteUrl}/browse/${created.key}` : null,
    totals,
    results,
  };
}
