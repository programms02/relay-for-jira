// One-click demo scenario so judges (or any new user) see Relay working on
// realistic data in their own site within seconds.
import {
  createIssue, addComment, linkIssues, getMyself, getAssignableUsers, getIssueTypes, getLinkTypes,
} from './jira';
import { doc, paragraph, text, mention } from './adf';
import { looksLikeBot } from './context';

const day = (offset) => {
  const d = new Date(Date.now() + offset * 24 * 60 * 60 * 1000);
  return d.toISOString().slice(0, 10);
};

// `@A`, `@B`, `@C` in a comment become real mentions of different teammates when they exist.
const SCENARIO = [
  {
    id: 'renewal',
    summary: 'Northwind Traders renewal: negotiate 2-year term',
    priority: 'High',
    due: 5,
    description: 'Northwind\'s contract (ARR $84k) renews on Jan 15. They asked for a 15% discount. Usage grew 40% this year and their VP Ops is our champion.',
    comments: [
      'Call with Finance today: we agreed the maximum discount is 12%, and only in exchange for a 2-year term. Anything above 12% needs CFO approval.',
      'Northwind procurement wants to add their own DPA clause 7.3. Has Legal confirmed whether we can accept it?',
      '@A ran the Northwind QBR in October and has the usage deck. Next step: send the revised order form with the 2-year option by Jan 8.',
    ],
  },
  {
    id: 'pricing',
    summary: 'Q1 EU pricing page experiment',
    priority: 'Medium',
    due: 12,
    description: 'Test a simplified pricing page for EU visitors in Q1 to lift self-serve conversion.',
    comments: [
      'Decision: we will test 3 tiers instead of 4. @B ran the November interviews, where the 4-tier version confused 6 of 8 people.',
      'We ruled out local-currency prices for this test because Billing cannot support it before March.',
      'Do we run the test on mobile too, or desktop only?',
    ],
  },
  {
    id: 'payroll',
    summary: 'Switch payroll provider before the Feb 28 contract end',
    priority: 'High',
    due: 20,
    description: 'Our current payroll contract ends on Feb 28. Two vendors were shortlisted after the December demos.',
    comments: [
      'We are going with the vendor that supports multi-country payroll. @C from HR signed off on Dec 12.',
      'Need to migrate employee data before Feb 1, which is waiting on the Legal DPA review.',
    ],
  },
  {
    id: 'dpa',
    summary: 'Legal review: payroll vendor DPA',
    priority: 'Medium',
    due: -2,
    description: 'The new payroll vendor sent their Data Processing Agreement. It must be reviewed before any employee data is shared.',
    comments: ['Who on Legal owns vendor DPAs now that the team was reorganised?'],
  },
  {
    id: 'onboarding',
    summary: 'Onboarding plan for 3 new support hires (start Jan 6)',
    priority: 'Medium',
    due: 10,
    description: 'Three support specialists start on Jan 6. Next step: request laptops from IT by Dec 30. We need to assign an onboarding buddy for each hire.',
    comments: ['Agreed with @A: each new hire shadows tier-1 tickets for their first week before taking their own queue.'],
  },
  {
    id: 'refund',
    summary: 'Update refund policy for annual plans',
    priority: 'Low',
    due: -5,
    description: 'Annual plans currently have no pro-rated refunds. Support gets about 20 tickets a month about it.',
    comments: [],
  },
];

function commentAdf(raw, teammates) {
  const parts = raw.split(/(@[ABC])\b/);
  const content = parts.filter(Boolean).map((part) => {
    const slot = { '@A': 0, '@B': 1, '@C': 2 }[part];
    if (slot === undefined) return text(part);
    const person = teammates[slot] || teammates[0];
    return person ? mention(person.accountId, person.displayName) : text('a teammate');
  });
  return doc(paragraph(...content));
}

export async function seedDemo(projectKey) {
  const me = await getMyself();
  const [types, linkTypes, assignable] = await Promise.all([
    getIssueTypes(projectKey),
    getLinkTypes(),
    getAssignableUsers(projectKey).catch(() => []),
  ]);
  const issueType = types.find((t) => ['Task', 'Story', 'Item'].includes(t.name)) || types[0];
  if (!issueType) throw new Error(`Project ${projectKey} has no usable issue types.`);
  const teammates = assignable.filter((u) => u.accountId !== me.accountId && !looksLikeBot(u.displayName)).slice(0, 3);

  // Items are created in parallel (keeps us well inside the function time limit);
  // comments on each item stay sequential so their order is realistic.
  const created = {};
  await Promise.all(SCENARIO.map(async (item) => {
    const base = {
      project: { key: projectKey },
      issuetype: { id: issueType.id },
      summary: item.summary,
      description: doc(paragraph(text(item.description))),
      assignee: { accountId: me.accountId },
      labels: ['relay-demo'],
    };
    let issue;
    try {
      issue = await createIssue({ ...base, duedate: day(item.due), priority: { name: item.priority } });
    } catch (e) {
      // Some projects hide due date or priority on the create screen.
      try {
        issue = await createIssue({ ...base, duedate: day(item.due) });
      } catch (e2) {
        issue = await createIssue(base);
      }
    }
    created[item.id] = issue.key;
    for (const c of item.comments) {
      await addComment(issue.key, commentAdf(c, teammates));
    }
  }));

  const blocks = linkTypes.find((t) => t.name === 'Blocks');
  if (blocks) {
    await linkIssues('Blocks', created.dpa, created.payroll).catch(() => {});
  }

  return {
    projectKey,
    keys: SCENARIO.map((s) => created[s.id]).filter(Boolean),
    teammates: teammates.map((t) => t.displayName),
    message: `Created ${Object.keys(created).length} realistic work items assigned to ${me.displayName}${teammates.length ? `, with ${teammates.map((t) => t.displayName).join(', ')} involved in the discussions` : ''}.`,
  };
}
