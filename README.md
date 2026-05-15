# VEED Agent Sketch

A demo-quality Linear-board-driven agentic workflow built to anchor a team discussion at VEED on org-scale agentic development. Tickets created on a private Linear workspace flow through three logical stages (Grilling → Implementing → Verifying) driven by Linear status changes. Workflow rules live in a single Claude Code Skill, installed per worktree via `npx skills add` from this orchestrator repo. Multi-repo work splits into Linear sub-issues with `blockedByRelations`; Cyrus auto-gates them. Minimum custom surface, maximum OSS leverage — built on Linear's Agent Platform + Cyrus + Cloudflare Tunnel + `vercel-labs/skills`.

## Goal

Showcase a working prototype the team can run end-to-end:

- Create a ticket in the demo Linear workspace
- Assign it to the Cyrus agent
- Watch it flow through Linear statuses automatically, with each stage posting its work as ticket comments
- Verify-fail loops back to Implementing with an issue list; Verify-pass goes to Done
- Multi-repo tickets fan out into sub-issues that fire in dependency order without manual coordination

The point: make the **status-driven workflow** + **multi-repo coordination via Linear's native primitives** visible. The workflow is a single skill; the substrate is Cyrus's built-in routing + `blockedByRelations`. Almost no custom code.

## Architecture

```mermaid
flowchart TD
    New[New ticket: Triage] -->|assign Cyrus| Grill[Grilling<br/>agent asks questions<br/>posts 📋 Plan v1]
    Grill --> Await[Awaiting Plan Approval]
    Await -->|human: status → Plan Approved| Trig[status-trigger server<br/>posts @mention]
    Trig --> Impl[Implementing<br/>agent writes code<br/>opens PR]
    Impl --> Review[In Review<br/>agent verifies PR]
    Review -->|pass| Done[Done]
    Review -->|fail| TrigF[status-trigger<br/>posts @mention]
    TrigF --> Impl

    subgraph Multi-repo[Multi-repo: parent fans out into sub-issues]
        Plan[Plan declares multi-repo] -.-> SubBE[Sub-issue routing:be<br/>Plan Approved]
        Plan -.-> SubFE[Sub-issue routing:fe<br/>blockedBy: BE<br/>auto-parked by Cyrus]
        SubBE -->|Done| Wake[Cyrus auto-wakes FE]
        Wake --> SubFE
    end
```

### Layer 1 — OSS substrate (zero custom code)

- **[Linear Agent Platform](https://linear.app/developers/agents)** — agents as first-class workspace members (assignable + @-mentionable), webhook + posting API
- **[Cyrus](https://github.com/cyrusagents/cyrus)** — registers Claude Code as a Linear agent, isolated git worktree per ticket, ROUTING by team / project / label, auto-blocking via `blockedByRelations`, auto-wake on blocker completion
- **Claude Code** — agent runtime; loads Skills natively
- **[`vercel-labs/skills`](https://github.com/vercel-labs/skills)** — npm CLI for installing agent Skills from any git repo (`npx skills add owner/repo`)
- **[Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/)** — exposes local Cyrus + status-trigger to Linear webhooks (`trycloudflare` quick-tunnel default)

### Layer 2 — Custom (one skill + one tiny webhook server + one setup script)

| Artifact | Purpose | Lines |
|---|---|---|
| `skills/linear-agent-workflow/SKILL.md` | The workflow. Branches on `LINEAR_ISSUE_STATUS`. Each phase posts a comment, sets next status, exits. | ~150 |
| `runtime/cyrus-setup.sh` | Per-worktree `npx skills add` + Linear state query + `npm install`. | ~50 |
| `runtime/cyrus-status-trigger/server.js` | Listens for Linear `issue.update`; on status → `Plan Approved` / `Verify Failed`, posts an @mention comment to fire Cyrus's inbox-notification webhook (which respawns the agent session — since status changes alone don't respawn Cyrus). | ~80 |

That's the entirety of the custom surface. Each phase's behavior, the plan format, the multi-repo sub-issue creation pattern, and the status transition rules live exclusively in the skill.

### Status → behavior mapping

| Linear status | Skill action | Status set after |
|---|---|---|
| `Triage` | start grilling | `Grilling` |
| `Grilling` | ask clarifying Qs in comments, write `📋 Plan v<N>` when ready | `Awaiting Plan Approval` |
| `Awaiting Plan Approval` | exit; human's turn | (no change — human acts) |
| `Plan Approved` | implement (single-repo) OR create sub-issues (multi-repo) | `Implementing` (or stay) |
| `Implementing` | write code, open PR | `In Review` |
| `In Review` | verify PR against plan | `Done` or `Verify Failed` |
| `Verify Failed` | re-implement addressing issues | `In Review` |
| `Done` | terminal | — |

### Multi-repo via sub-issues

Grill agent decides single-repo or multi-repo from the plan it writes. If multi-repo:

- Agent creates one Linear sub-issue per repo via `mcp__linear`, each with the right `routing:fe`/`routing:be` label + explicit Cyrus assignment + `Plan Approved` initial status
- Dependent sub-issues declare `blockedByRelations` (e.g., FE blocked by BE)
- Cyrus's `checkBlockedByDependencies` automatically parks blocked sub-issues
- When a blocker reaches `Done`, Cyrus's `handleIssueStateChange` automatically wakes parked dependents

Net: human approves once at parent level; subtasks fire in dependency order without further human action.

### Trace + artifact format

Each phase ends with one Markdown comment. The latest `📋 Plan v<N>` comment is the canonical spec. Implement reads only original description + latest plan. Verify reads only plan + PR diff. No `BUSINESS.md` / `CONTEXT.md` artifacts — the ticket IS the record.

**Plan example:**

```markdown
## 📋 Plan v1

### Scope
Add a `/health` endpoint that reports dependency status.

### Multi-repo
no

### Acceptance criteria
- AC1: `GET /health` → 200 `{"status":"ok"}` when all deps reachable
- AC2: `GET /health` → 503 `{"status":"degraded","reasons":[...]}` when any dep unreachable
- AC3: integration tests for all 4 paths (healthy, db unreachable, redis unreachable, high disk)

### Out of scope
- Auth on the endpoint (deferred)

### Implementation outline
- New route `src/routes/health.ts`
- Extend `src/deps.ts` probes with timeout + disk-usage helpers
- Use `serviceUnavailable` from `src/errors.ts` for the 503 shape
```

## Hardware / Platform Targets

None — pure software prototype.

## Demo plan

Three example tickets seeded in the demo workspace exercise different paths:

1. **BE-only bug** (`agentic-example-demo-be`) — Triage → no-grill → Plan Approved → Implementing → In Review → Done. Showcases the straight-through single-repo path.
2. **FE-only feature** (`agentic-example-demo-fe`) — Triage → grill (3-5 questions) → Plan Approved → Implementing → In Review → Done. Showcases the grilling phase as a live ticket comment thread.
3. **FE+BE coordinated** — parent ticket grills, plan declares multi-repo, agent creates 2 sub-issues (BE + FE with FE blocked by BE), parent unassigned. BE fires → Done. Cyrus auto-wakes FE → Done. Showcases multi-repo auto-coordination.

Demo flow: walk the team through the Linear Kanban board, create or assign each ticket live, watch the status transitions + ticket comments stream in.

## References

- Demo Linear workspace: <https://linear.app/agentic-example>
- Linear Agent Platform: <https://linear.app/developers/agents>
- Linear webhook docs: <https://developers.linear.app/docs/graphql/webhooks>
- Cyrus: <https://github.com/cyrusagents/cyrus>
- Cyrus CONFIG_FILE: <https://github.com/cyrusagents/cyrus/blob/main/docs/CONFIG_FILE.md>
- Cyrus SETUP_SCRIPTS: <https://github.com/cyrusagents/cyrus/blob/main/docs/SETUP_SCRIPTS.md>
- `vercel-labs/skills` CLI: <https://github.com/vercel-labs/skills>
- Claude Code Skills: <https://code.claude.com/docs/en/skills>
- Cloudflare quick-tunnel docs: <https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/do-more-with-tunnels/trycloudflare/>

## Layout

```
veed-agent-sketch/
├── README.md                              # design doc (this file)
├── SETUP.md                               # manual step-by-step (reference)
├── BOOTSTRAP.md                           # one-shot automated setup
├── RUN.md                                 # start the demo
├── skills/
│   └── linear-agent-workflow/
│       └── SKILL.md                       # the workflow (installed per-worktree by cyrus-setup.sh)
├── runtime/
│   ├── cyrus-setup.sh                     # → ~/.veed-agent/cyrus-setup.sh (Cyrus global_setup_script)
│   └── cyrus-status-trigger/
│       ├── server.js                      # Linear webhook receiver; posts @mention on status triggers
│       └── package.json
├── cyrus/
│   ├── env.example                        # → ~/.cyrus/.env
│   └── config.example.json                # → ~/.cyrus/config.json (2 repos + top-level global_setup_script)
├── cloudflared/
│   └── config.example.yml                 # → ~/.cloudflared/config.yml (named-tunnel only)
├── demo-target-fe-skeleton/               # → seeded to agentic-example-demo-fe at bootstrap
│   ├── CLAUDE.md                          #   stack rules ONLY (no agent workflow)
│   └── ...                                #   Vite + React + Vitest
├── demo-target-be-skeleton/               # → seeded to agentic-example-demo-be at bootstrap
│   ├── CLAUDE.md                          #   stack rules ONLY
│   └── ...                                #   Express + Vitest
└── demo-tickets/
    ├── 01-be-only-bug.md                  # routing:be
    ├── 02-fe-only-feature.md              # routing:fe
    └── 03-fe-be-coordinated.md            # parent, fans out into 2 sub-issues
```

Originally drafted in <https://github.com/dmitriy-baltak/kb/pull/566>; redesigned in <https://github.com/dmitriy-baltak/kb/pull/584>.
