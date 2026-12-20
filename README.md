# Relay: never lose context when work changes hands

Relay is an Atlassian Forge app for Jira with a Rovo agent. Whenever work changes hands (a vacation, parental leave,
someone leaving the company, a reassignment), Relay turns the history of each work item into a handover the next
owner can act on: decisions already made (with who and when), unanswered questions, next steps, blockers, who to ask,
and a handover risk score.

## What's inside

| Surface | Forge module | What it does |
|---|---|---|
| Relay on every work item | `jira:issueContext` (automatic, right sidebar) and `jira:issuePanel` (optional wide view) | Handover risk, TL;DR, decisions, open questions, next steps, blockers, who to ask, timeline |
| Relay page | `jira:globalPage` | "Prepare a handover" for any person, riskiest work first, suggested new owners, one-click handover pack; demo data loader |
| Relay agent | `rovo:agent` + 5 `action`s | "I'm picking up PROJ-123, what do I need to know?" / "Prepare my handover" |
| Automatic briefs | `trigger` on `avi:jira:assigned:issue` | When a work item is reassigned, the new owner gets a brief in the comments |
| MCP tools | `rovo:mcp` | The three read-only handover tools are available to Rovo Studio agents and, if a site admin enables it, external MCP clients |

All facts come from Jira data (comments, changelog, links, mentions). Relay never invents content, and it stores no data.

## Architecture

```
src/
├── engine/
│   ├── context.js   # one work item → decisions, questions, next steps, blockers, people, risk
│   ├── handover.js  # one person → handover plan, handover pack, brief comments
│   ├── seed.js      # demo scenario loader
│   ├── jira.js      # Jira REST API wrappers
│   └── adf.js       # Atlassian Document Format read/write helpers
├── frontend/
│   ├── issue-panel.jsx   # UI Kit
│   └── global-page.jsx   # UI Kit
└── index.js         # resolvers, Rovo actions, trigger
prompts/relay-agent.md  # Rovo agent instructions
```

The panel, the page, the Rovo agent, the MCP tools and the trigger all use the same engine, so they always agree.

## Install and test (for judges)

1. Open the installation link from the Devpost submission, choose your site and install Relay into **Jira**. You need to be a site admin.
2. In Jira, open **Apps → Relay**, go to **Load demo data**, pick any project and click **Load demo scenario**.
   This creates six realistic work items labelled `relay-demo`, assigned to you, with decisions, open questions,
   deadlines and a blocker in their comments. If other people exist on your site, up to three of them are mentioned in
   the discussions, so Relay can suggest them as new owners.
3. Open one of the created work items (for example the "Northwind Traders renewal"). **Relay · Handover brief** appears
   automatically in the right-hand sidebar under **Apps**; click it to expand. It shows the handover risk, decisions,
   open questions, next steps and who to ask. (For a wider view, click **Apps** under the title and add the
   **Relay handover brief** panel.)
4. Back on **Apps → Relay → Prepare a handover**, click **Analyze handover**, then **Create handover pack**. Relay creates
   a handover work item that links every open item and posts a brief on each one.
5. **Rovo agent:** click **Ask Relay** in the panel, or open Rovo chat and pick the **Relay** agent. Try
   "I'm picking up <KEY>. What do I need to know?" or "I'm going on vacation. Prepare my handover." Rovo must be enabled on
   the site. The Rovo sidebar needs a reasonably wide browser window.
6. **Automatic brief:** reassign one of the demo work items to another person. Within a few seconds Relay posts a brief
   that mentions the new owner.

Relay works on your existing work items too: just open any work item that has some history.

## Permissions

`read:jira-work`, `write:jira-work` (comments, handover work item, links, optional reassignment), `read:jira-user`
(names for "who to ask"). No external egress, no stored data. The app is eligible for the Runs on Atlassian program.

## Development

```bash
nvm use            # Node 22.24
npm install
forge deploy -e development
forge install --upgrade
```
