import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  Box, Stack, Inline, Heading, Text, Strong, Em, Lozenge, SectionMessage, Spinner, Button, LoadingButton,
  User, Link, Tabs, TabList, Tab, TabPanel, List, ListItem, EmptyState, xcss, useProductContext,
} from '@forge/react';
import { invoke, rovo, showFlag } from '@forge/bridge';

const RISK_UI = {
  high: { appearance: 'warning', lozenge: 'removed', label: 'High' },
  medium: { appearance: 'information', lozenge: 'moved', label: 'Medium' },
  low: { appearance: 'success', lozenge: 'success', label: 'Low' },
};

const ROLE_LABEL = {
  assignee: 'Current owner',
  'previous assignee': 'Worked on it before',
  commented: 'In the discussion',
  reporter: 'Reporter',
  mentioned: 'Mentioned',
  'moved status': 'Moved it along',
};

const cardStyle = xcss({
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'border.radius',
  padding: 'space.150',
});

const fmtDate = (iso) => (iso ? iso.slice(0, 10) : '');

function Section({ title, count, children }) {
  return (
    <Stack space="space.075">
      <Inline space="space.075" alignBlock="center">
        <Heading size="xsmall">{title}</Heading>
        {typeof count === 'number' ? <Lozenge>{count}</Lozenge> : null}
      </Inline>
      {children}
    </Stack>
  );
}

function Attributed({ textValue, who, when }) {
  return (
    <Text>
      {textValue}
      {who || when ? <Em>{` — ${who || 'unknown'}${when ? `, ${fmtDate(when)}` : ''}`}</Em> : null}
    </Text>
  );
}

function BriefTab({ ctx }) {
  const nothing = !ctx.decisions.length && !ctx.openQuestions.length && !ctx.nextSteps.length && !ctx.blockers.length;
  return (
    <Stack space="space.200">
      {nothing ? (
        <SectionMessage appearance="discovery" title="No recorded context yet">
          <Text>
            No decisions, questions or next steps are written down on this work item. If someone else had to pick it up tomorrow,
            they would start from zero. Add a comment with what was decided and what happens next.
          </Text>
        </SectionMessage>
      ) : null}

      {ctx.decisions.length ? (
        <Section title="Decisions already made" count={ctx.decisions.length}>
          <List type="unordered">
            {ctx.decisions.map((d, i) => (
              <ListItem key={`d${i}`}><Attributed textValue={d.text} who={d.author?.displayName} when={d.at} /></ListItem>
            ))}
          </List>
        </Section>
      ) : null}

      {ctx.openQuestions.length ? (
        <Section title="Open questions" count={ctx.openQuestions.length}>
          <List type="unordered">
            {ctx.openQuestions.map((q, i) => (
              <ListItem key={`q${i}`}><Attributed textValue={q.text} who={q.author?.displayName} when={q.at} /></ListItem>
            ))}
          </List>
        </Section>
      ) : null}

      {ctx.nextSteps.length ? (
        <Section title="Next steps" count={ctx.nextSteps.length}>
          <List type="unordered">
            {ctx.nextSteps.map((n, i) => (
              <ListItem key={`n${i}`}><Text>{n.text}</Text></ListItem>
            ))}
          </List>
        </Section>
      ) : null}

      {ctx.blockers.length ? (
        <Section title="Blocked by" count={ctx.blockers.length}>
          <List type="unordered">
            {ctx.blockers.map((b) => (
              <ListItem key={b.key}>
                <Text><Strong>{b.key}</Strong>{` ${b.summary || ''} `}<Em>{`(${b.status})`}</Em></Text>
              </ListItem>
            ))}
          </List>
        </Section>
      ) : null}

      {ctx.links.length ? (
        <Section title="Linked knowledge" count={ctx.links.length}>
          <List type="unordered">
            {ctx.links.map((l, i) => (
              <ListItem key={`l${i}`}>
                {l.url ? <Link href={l.url} openNewTab>{l.title}</Link> : <Text>{l.title}</Text>}
              </ListItem>
            ))}
          </List>
        </Section>
      ) : null}
    </Stack>
  );
}

function PeopleTab({ ctx }) {
  if (!ctx.people.length) {
    return <EmptyState header="Nobody has engaged with this work item yet" description="Once people comment or work on it, Relay will show who to ask." />;
  }
  return (
    <Stack space="space.150">
      <Text>
        {ctx.risk.contextHolders === 0 && ctx.issue.assignee
          ? `Only ${ctx.issue.assignee.displayName} has context on this work. Ask them to write down decisions before they hand it over.`
          : 'Ranked by how involved each person has been.'}
      </Text>
      {ctx.people.map((p) => (
        <Box key={p.accountId} xcss={cardStyle}>
          <Inline spread="space-between" alignBlock="center" shouldWrap>
            <User accountId={p.accountId} />
            <Inline space="space.050" shouldWrap>
              {p.roles.map((r) => <Lozenge key={r}>{ROLE_LABEL[r] || r}</Lozenge>)}
            </Inline>
          </Inline>
          {p.lastActive ? <Text size="small" color="color.text.subtlest">{`Last active here ${fmtDate(p.lastActive)}`}</Text> : null}
        </Box>
      ))}
    </Stack>
  );
}

function TimelineTab({ ctx }) {
  return (
    <List type="unordered">
      {ctx.timeline.slice().reverse().map((t, i) => (
        <ListItem key={`t${i}`}>
          <Text>
            <Strong>{fmtDate(t.at)}</Strong>
            {` ${t.text}`}
            {t.actor ? <Em>{` — ${t.actor.displayName}`}</Em> : null}
          </Text>
        </ListItem>
      ))}
    </List>
  );
}

function App() {
  const context = useProductContext();
  const issueKey = context?.extension?.issue?.key;
  const [ctx, setCtx] = useState(null);
  const [error, setError] = useState(null);
  const [rovoEnabled, setRovoEnabled] = useState(false);
  const [posting, setPosting] = useState(false);

  const load = useCallback(async () => {
    if (!issueKey) return;
    setError(null);
    try {
      setCtx(await invoke('getIssueContext', { issueKey }));
    } catch (e) {
      setError(e.message || String(e));
    }
  }, [issueKey]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { rovo.isEnabled().then(setRovoEnabled).catch(() => setRovoEnabled(false)); }, []);

  if (error) {
    return (
      <SectionMessage appearance="error" title="Relay could not read this work item">
        <Text>{error}</Text>
        <Button onClick={load}>Try again</Button>
      </SectionMessage>
    );
  }
  if (!ctx) {
    return (
      <Inline space="space.100" alignBlock="center">
        <Spinner size="small" />
        <Text>Reading this work item's history…</Text>
      </Inline>
    );
  }

  const risk = RISK_UI[ctx.risk.level];

  const askRelay = () => rovo.open({
    type: 'forge',
    agentKey: 'relay-agent',
    agentName: 'Relay',
    prompt: `I'm picking up ${ctx.issue.key}. Give me the handover brief.`,
  });

  const postBrief = async () => {
    setPosting(true);
    try {
      await invoke('postBrief', { issueKey: ctx.issue.key });
      showFlag({ id: 'relay-brief', title: 'Handover brief posted', description: `The next owner of ${ctx.issue.key} will find it in the comments.`, type: 'success', isAutoDismiss: true });
    } catch (e) {
      showFlag({ id: 'relay-brief-err', title: 'Could not post the brief', description: e.message, type: 'error', isAutoDismiss: true });
    } finally {
      setPosting(false);
    }
  };

  return (
    <Stack space="space.200">
      <SectionMessage appearance={risk.appearance} title={`Handover risk: ${risk.label}`}>
        <Stack space="space.100">
          <Text>{ctx.tldr}</Text>
          {ctx.risk.reasons.length ? (
            <Inline space="space.050" shouldWrap>
              {ctx.risk.reasons.map((r) => <Lozenge key={r} appearance={risk.lozenge} maxWidth={420}>{r}</Lozenge>)}
            </Inline>
          ) : null}
        </Stack>
      </SectionMessage>

      <Inline space="space.100" shouldWrap>
        {rovoEnabled ? <Button appearance="primary" onClick={askRelay}>Ask Relay</Button> : null}
        <LoadingButton isLoading={posting} onClick={postBrief}>Post brief for next owner</LoadingButton>
        <Button appearance="subtle" onClick={load}>Refresh</Button>
      </Inline>

      <Tabs id="relay-tabs">
        <TabList>
          <Tab>Brief</Tab>
          <Tab>{`Who to ask (${ctx.people.length})`}</Tab>
          <Tab>Timeline</Tab>
        </TabList>
        <TabPanel>
          <Box paddingBlockStart="space.150"><BriefTab ctx={ctx} /></Box>
        </TabPanel>
        <TabPanel>
          <Box paddingBlockStart="space.150"><PeopleTab ctx={ctx} /></Box>
        </TabPanel>
        <TabPanel>
          <Box paddingBlockStart="space.150"><TimelineTab ctx={ctx} /></Box>
        </TabPanel>
      </Tabs>
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
