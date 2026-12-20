import React, { useEffect, useMemo, useState } from 'react';
import ForgeReconciler, {
  Box, Stack, Inline, Heading, Text, Strong, Em, Lozenge, SectionMessage, Button, LoadingButton, User,
  UserPicker, Select, DatePicker, Toggle, Label, Link, DynamicTable, Tabs, TabList, Tab, TabPanel, List, ListItem,
  EmptyState, xcss, useProductContext,
} from '@forge/react';
import { invoke, rovo } from '@forge/bridge';

const REASONS = ['Vacation', 'Parental leave', 'Sick leave', 'Leaving the company', 'Changing teams', 'Moving to another project']
  .map((r) => ({ label: r, value: r }));

const RISK_LOZENGE = { high: 'removed', medium: 'moved', low: 'success' };

const statCard = xcss({
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'border.radius',
  padding: 'space.200',
  minWidth: '150px',
});

const pageStyle = xcss({ maxWidth: '1100px', padding: 'space.300' });

function Stat({ value, label, tone }) {
  return (
    <Box xcss={statCard}>
      <Stack space="space.050">
        <Heading size="large" color={tone === 'danger' && value > 0 ? 'color.text.danger' : undefined}>{String(value)}</Heading>
        <Text size="small" color="color.text.subtle">{label}</Text>
      </Stack>
    </Box>
  );
}

function HandoverTab({ me, siteUrl, projects, rovoEnabled }) {
  const [person, setPerson] = useState(null);
  const [reason, setReason] = useState(REASONS[0]);
  const [returnDate, setReturnDate] = useState('');
  const [plan, setPlan] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [project, setProject] = useState(null);
  const [postBriefs, setPostBriefs] = useState(true);
  const [reassign, setReassign] = useState(false);
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState(null);

  const accountId = person?.id || me?.accountId;
  const personName = person?.name || me?.displayName || 'this person';

  const analyse = async () => {
    setLoading(true);
    setError(null);
    setCreated(null);
    try {
      const result = await invoke('getHandoverPlan', { accountId });
      setPlan(result);
      const firstProject = result.items[0]?.project?.key;
      if (firstProject) {
        const match = projects.find((p) => p.key === firstProject);
        setProject(match ? { label: `${match.name} (${match.key})`, value: match.key } : null);
      }
    } catch (e) {
      setError(e.message || String(e));
    } finally {
      setLoading(false);
    }
  };

  const create = async () => {
    setCreating(true);
    setError(null);
    try {
      const res = await invoke('createHandoverPack', {
        accountId,
        projectKey: project?.value,
        reason: reason?.value,
        returnDate: returnDate || undefined,
        postBriefs,
        reassign,
      });
      setCreated(res);
    } catch (e) {
      setError(e.message || String(e));
    } finally {
      setCreating(false);
    }
  };

  const askRelay = () => rovo.open({
    type: 'forge',
    agentKey: 'relay-agent',
    agentName: 'Relay',
    prompt: `${personName === me?.displayName ? "I'm" : `${personName} is`} going away (${reason?.value || 'time off'}). Prepare the handover plan.`,
  });

  const rows = useMemo(() => (plan?.items || []).map((i) => ({
    key: i.key,
    cells: [
      {
        key: 'item',
        content: (
          <Stack space="space.025">
            {siteUrl ? <Link href={`${siteUrl}/browse/${i.key}`} openNewTab>{i.key}</Link> : <Strong>{i.key}</Strong>}
            <Text>{i.summary}</Text>
            <Text size="small" color="color.text.subtlest">{`${i.status}${i.dueDate ? ` · due ${i.dueDate}` : ''}`}</Text>
          </Stack>
        ),
      },
      { key: 'risk', content: <Lozenge appearance={RISK_LOZENGE[i.risk.level]} isBold={i.risk.level === 'high'}>{i.risk.level}</Lozenge> },
      {
        key: 'why',
        content: (
          <Stack space="space.025">
            {(i.risk.reasons.length ? i.risk.reasons : ['Low risk']).map((r) => <Text key={r} size="small">{r}</Text>)}
            {i.decisions[0] ? <Text size="small"><Strong>Decided: </Strong>{i.decisions[0].text}</Text> : null}
            {i.openQuestions[0] ? <Text size="small"><Strong>Open: </Strong>{i.openQuestions[0].text}</Text> : null}
          </Stack>
        ),
      },
      {
        key: 'owner',
        content: i.suggestedOwner ? (
          <Stack space="space.025">
            <User accountId={i.suggestedOwner.accountId} />
            <Text size="small" color="color.text.subtlest">{i.suggestedOwner.why}</Text>
          </Stack>
        ) : <Lozenge appearance="removed">Needs an owner</Lozenge>,
      },
    ],
  })), [plan, siteUrl]);

  return (
    <Stack space="space.300">
      <Text>
        Before someone goes away, Relay finds everything they are responsible for, shows which work depends only on their
        knowledge, and turns it into a handover the next owners can act on.
      </Text>

      <Inline space="space.200" alignBlock="end" shouldWrap>
        <Box xcss={xcss({ minWidth: '260px' })}>
          <UserPicker
            label="Who is handing over?"
            name="person"
            defaultValue={me?.accountId}
            placeholder="Search for a person"
            onChange={(u) => { setPerson(u); setPlan(null); setCreated(null); }}
          />
        </Box>
        <Box xcss={xcss({ minWidth: '220px' })}>
          <Label labelFor="reason">Reason</Label>
          <Select inputId="reason" options={REASONS} value={reason} onChange={setReason} />
        </Box>
        <Box xcss={xcss({ minWidth: '180px' })}>
          <Label labelFor="return">Back on (optional)</Label>
          <DatePicker id="return" value={returnDate} placeholder="Pick a date" onChange={(v) => setReturnDate(v || '')} />
        </Box>
        <LoadingButton appearance="primary" isLoading={loading} onClick={analyse}>Analyze handover</LoadingButton>
        {rovoEnabled ? <Button onClick={askRelay}>Ask Relay</Button> : null}
      </Inline>

      {error ? <SectionMessage appearance="error" title="Something went wrong"><Text>{error}</Text></SectionMessage> : null}

      {plan && plan.items.length === 0 ? (
        <EmptyState header="Nothing to hand over" description={plan.headline} />
      ) : null}

      {plan && plan.items.length > 0 ? (
        <Stack space="space.250">
          <SectionMessage appearance={plan.totals.soleContext > 0 ? 'warning' : 'information'} title="Knowledge at risk">
            <Text>{plan.headline}</Text>
          </SectionMessage>

          <Inline space="space.150" shouldWrap>
            <Stat value={plan.totals.items} label="Open work items" />
            <Stat value={plan.totals.high} label="High handover risk" tone="danger" />
            <Stat value={plan.totals.soleContext} label={`Only ${plan.person.displayName} knows`} tone="danger" />
            <Stat value={plan.totals.decisions} label="Decisions to pass on" />
            <Stat value={plan.totals.openQuestions} label="Open questions" />
            <Stat value={plan.totals.withoutOwner} label="Need a new owner" tone="danger" />
          </Inline>

          <DynamicTable
            caption="Everything in flight, riskiest first"
            head={{
              cells: [
                { key: 'item', content: 'Work item' },
                { key: 'risk', content: 'Risk' },
                { key: 'why', content: 'Why it matters' },
                { key: 'owner', content: 'Suggested owner' },
              ],
            }}
            rows={rows}
          />

          <Box xcss={statCard}>
            <Stack space="space.200">
              <Heading size="small">Create the handover pack</Heading>
              <Text>
                Relay creates one handover work item that links everything above with its context, and posts a brief on each
                item so the next owner sees the decisions, open questions and who to ask.
              </Text>
              <Inline space="space.300" alignBlock="end" shouldWrap>
                <Box xcss={xcss({ minWidth: '260px' })}>
                  <Label labelFor="project">Create the handover in</Label>
                  <Select
                    inputId="project"
                    options={projects.map((p) => ({ label: `${p.name} (${p.key})`, value: p.key }))}
                    value={project}
                    onChange={setProject}
                    placeholder="Choose a project"
                  />
                </Box>
              </Inline>
              <Stack space="space.050">
                <Inline space="space.100" alignBlock="center">
                  <Toggle id="briefs" isChecked={postBriefs} onChange={() => setPostBriefs(!postBriefs)} label="Post a brief on each item" />
                  <Label labelFor="briefs">Post a handover brief on each item</Label>
                </Inline>
                <Inline space="space.100" alignBlock="center">
                  <Toggle id="reassign" isChecked={reassign} onChange={() => setReassign(!reassign)} label="Reassign to suggested owners" />
                  <Label labelFor="reassign">Reassign items to their suggested owners</Label>
                </Inline>
              </Stack>
              <Inline>
                <LoadingButton appearance="primary" isLoading={creating} isDisabled={!project} onClick={create}>
                  Create handover pack
                </LoadingButton>
              </Inline>
              {created && created.created ? (
                <SectionMessage appearance="success" title={`Handover ${created.key} created`}>
                  <Stack space="space.100">
                    <Text>
                      {`Linked ${created.results.filter((r) => r.linked).length} items, posted ${created.results.filter((r) => r.briefed).length} briefs`}
                      {created.results.some((r) => r.reassigned) ? `, reassigned ${created.results.filter((r) => r.reassigned).length} items` : ''}
                      .
                    </Text>
                    {created.url ? <Link href={created.url} openNewTab>{`Open ${created.key}`}</Link> : null}
                    {created.results.some((r) => r.errors?.length) ? (
                      <Text size="small" color="color.text.warning">
                        {`Some steps did not complete: ${created.results.filter((r) => r.errors?.length).map((r) => r.key).join(', ')}. You can post their briefs from each work item's Relay panel.`}
                      </Text>
                    ) : null}
                  </Stack>
                </SectionMessage>
              ) : null}
              {created && !created.created ? <SectionMessage appearance="information"><Text>{created.message}</Text></SectionMessage> : null}
            </Stack>
          </Box>
        </Stack>
      ) : null}
    </Stack>
  );
}

function DemoTab({ projects, siteUrl }) {
  const [project, setProject] = useState(null);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);

  const seed = async () => {
    setLoading(true);
    setError(null);
    try {
      setResult(await invoke('seedDemo', { projectKey: project.value }));
    } catch (e) {
      setError(e.message || String(e));
    } finally {
      setLoading(false);
    }
  };

  return (
    <Stack space="space.250">
      <Text>
        Want to see Relay in action right away? This creates six realistic work items for a business team (a customer renewal,
        a pricing experiment, a payroll vendor switch and more), assigned to you, with real decisions, open questions,
        deadlines and a blocker written into their comments. Everything is labelled <Strong>relay-demo</Strong>.
      </Text>
      <Inline space="space.200" alignBlock="end" shouldWrap>
        <Box xcss={xcss({ minWidth: '300px' })}>
          <Label labelFor="demo-project">Project</Label>
          <Select
            inputId="demo-project"
            options={projects.map((p) => ({ label: `${p.name} (${p.key})`, value: p.key }))}
            value={project}
            onChange={setProject}
            placeholder="Choose a project"
          />
        </Box>
        <LoadingButton appearance="primary" isLoading={loading} isDisabled={!project} onClick={seed}>Load demo scenario</LoadingButton>
      </Inline>
      {error ? <SectionMessage appearance="error" title="Could not create the demo data"><Text>{error}</Text></SectionMessage> : null}
      {result ? (
        <SectionMessage appearance="success" title="Demo scenario ready">
          <Stack space="space.100">
            <Text>{result.message}</Text>
            <Inline space="space.100" shouldWrap>
              {result.keys.map((k) => (siteUrl ? <Link key={k} href={`${siteUrl}/browse/${k}`} openNewTab>{k}</Link> : <Text key={k}>{k}</Text>))}
            </Inline>
            <Text>
              Open any of them to see the Relay panel, or go to <Strong>Prepare a handover</Strong> and click Analyze handover.
            </Text>
          </Stack>
        </SectionMessage>
      ) : null}
    </Stack>
  );
}

function HowTab() {
  return (
    <Stack space="space.200">
      <Text>
        Every team loses knowledge when work changes hands. Relay reads the history of each work item (comments, status and
        assignee changes, links) and turns it into a handover anyone can act on.
      </Text>
      <List type="unordered">
        <ListItem><Text><Strong>Relay panel on every work item:</Strong> decisions already made, open questions, next steps, blockers, who to ask and a handover risk score.</Text></ListItem>
        <ListItem><Text><Strong>Prepare a handover:</Strong> everything a person is responsible for, riskiest first, with suggested new owners and a one-click handover pack.</Text></ListItem>
        <ListItem><Text><Strong>Automatic briefs:</Strong> when a work item is reassigned, the new owner gets a brief in the comments.</Text></ListItem>
        <ListItem><Text><Strong>Relay agent in Rovo:</Strong> ask "I'm picking up PROJ-123, what do I need to know?" or "Prepare my handover".</Text></ListItem>
        <ListItem><Text><Strong>MCP tools:</Strong> the same handover tools are available to external AI agents through the Atlassian MCP server.</Text></ListItem>
      </List>
      <Text><Em>Relay only reads what people already wrote in Jira. Nothing is invented, and every decision is shown with who made it and when.</Em></Text>
    </Stack>
  );
}

function App() {
  const context = useProductContext();
  const siteUrl = context?.siteUrl;
  const [me, setMe] = useState(null);
  const [projects, setProjects] = useState([]);
  const [rovoEnabled, setRovoEnabled] = useState(false);

  useEffect(() => {
    if (context?.accountId && !me) setMe({ accountId: context.accountId, displayName: 'you' });
  }, [context, me]);
  useEffect(() => { invoke('getProjects').then(setProjects).catch(() => setProjects([])); }, []);
  useEffect(() => { rovo.isEnabled().then(setRovoEnabled).catch(() => setRovoEnabled(false)); }, []);

  return (
    <Box xcss={pageStyle}>
      <Stack space="space.300">
        <Heading size="medium" color="color.text.subtle">Never lose context when work changes hands.</Heading>
        <Tabs id="relay-global-tabs">
          <TabList>
            <Tab>Prepare a handover</Tab>
            <Tab>Load demo data</Tab>
            <Tab>How it works</Tab>
          </TabList>
          <TabPanel>
            <Box paddingBlockStart="space.250">
              {me ? <HandoverTab me={me} siteUrl={siteUrl} projects={projects} rovoEnabled={rovoEnabled} /> : <Text>Loading…</Text>}
            </Box>
          </TabPanel>
          <TabPanel>
            <Box paddingBlockStart="space.250"><DemoTab projects={projects} siteUrl={siteUrl} /></Box>
          </TabPanel>
          <TabPanel>
            <Box paddingBlockStart="space.250"><HowTab /></Box>
          </TabPanel>
        </Tabs>
      </Stack>
    </Box>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
