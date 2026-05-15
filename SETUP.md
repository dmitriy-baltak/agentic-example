# Setup — VEED Agent Sketch

> **First-time setup**: prefer `BOOTSTRAP.md` (automated, sets up Linear statuses + labels + tickets + webhook + repos in one pass). This file is the manual reference for understanding each step or recovering when BOOTSTRAP partially failed.

## Prerequisites

- macOS (Linux: adapt commands)
- Personal Linear workspace (NOT work): <https://linear.app/agentic-example>
- Node.js 18+ (for `npx`)
- `gh` authenticated for the personal account (`gh auth status` — for multi-account setups, force the right one: `gh auth switch --user <personal>` and verify with `gh api user --jq .login`)
- `jq`, `curl`, `cloudflared`
- Anthropic API key OR `claude` CLI authenticated
- Two demo target repos on GitHub: one FE (frontend), one BE (backend)

No Cloudflare account required — defaults to `trycloudflare` quick-tunnel.

## Step 1 — Install

```bash
brew install jq gh cloudflared
```

Cyrus install — pick one:

```bash
# Option A — global (cyrus binary on PATH)
npm install -g cyrus-ai

# Option B — local to the orchestrator repo (no global write, binary at ./node_modules/.bin/cyrus)
cd /path/to/agentic-example
npm init -y
npm install cyrus-ai
```

BOOTSTRAP.md defaults to Option B.

## Step 2 — Start cloudflared quick-tunnel

```bash
cloudflared tunnel --url http://localhost:3456
```

Copy the `https://<random>.trycloudflare.com` URL — used in Steps 3 + 5. Keep this terminal running.

For routing both Cyrus AND the status-trigger server through cloudflared, a second tunnel is needed (cloudflared quick-tunnel takes only one `--url`):

```bash
cloudflared tunnel --url http://localhost:3457
```

Or use a named-tunnel with two ingress rules — see "Alternative tunnel paths".

## Step 3 — Linear OAuth app

**Linear → Settings → API → OAuth Applications → Create new**

Replace `<URL>` with the trycloudflare URL from Step 2:

- **Name**: `Cyrus`
- **Callback URLs**: `<URL>/callback`
- **Enable Client credentials**: ON
- **Enable Webhooks**: ON
- **Webhook URL**: `<URL>/linear-webhook`
- **App events**: Agent session events, Inbox notifications, Permission changes

Save. Copy Client ID, Client Secret, Webhook Signing Secret → `.env` in Step 5.

> Restart cloudflared → new URL → update Callback + Webhook URLs here. RUN.md automates this via the chrome browser tool.

## Step 4 — Linear Personal API key

**Linear → Settings → API → Personal API keys → Create key**

Name `agentic-example-bootstrap`. Copy `lin_api_...` → `.env` as `LINEAR_API_KEY`. **Confirm the key is bound to your personal account** by running:

```bash
curl -sS -X POST https://api.linear.app/graphql \
  -H "Authorization: $LINEAR_API_KEY" -H 'Content-Type: application/json' \
  --data '{"query":"query { viewer { email } }"}' | jq
```

The email returned MUST be the personal one. Otherwise regenerate the key under the right account.

## Step 5 — Create Linear statuses + labels

Create 7 workflow statuses (one-time, per team):

- `Triage`, `Grilling`, `Awaiting Plan Approval` — backlog/unstarted type
- `Plan Approved`, `Implementing`, `Verify Failed` — started type
- `In Review` — started or review type
- `Done` — exists by default

Create 3 labels:

- `routing:fe` — routes tickets to the FE repo
- `routing:be` — routes tickets to the BE repo
- `needs-human-input` — agent escapes to humans

Either via Linear UI or via `mcp__linear` `workflowStateCreate` + `issueLabelCreate`. BOOTSTRAP.md does this via API.

## Step 6 — Create the Linear workspace webhook (status-trigger)

Create a workspace-level webhook subscription pointing at `<tunnel>/status-trigger`, subscribing to `Issue` events. Returns a `secret` — save it as `STATUS_TRIGGER_WEBHOOK_SECRET` in `.env`.

Via Linear API (BOOTSTRAP does this):

```bash
curl -sS -X POST https://api.linear.app/graphql \
  -H "Authorization: $LINEAR_API_KEY" -H 'Content-Type: application/json' \
  --data '{"query":"mutation { webhookCreate(input: { teamId: \"<TEAM_ID>\", url: \"<TUNNEL>/status-trigger\", resourceTypes: [\"Issue\"], allPublicTeams: false }) { success webhook { id secret } } }"}'
```

## Step 7 — Configure Cyrus

```bash
mkdir -p ~/.cyrus
cp cyrus/env.example ~/.cyrus/.env
cp cyrus/config.example.json ~/.cyrus/config.json
chmod 600 ~/.cyrus/.env
```

Edit `~/.cyrus/.env`:

- `CYRUS_BASE_URL` = trycloudflare URL from Step 2
- `LINEAR_CLIENT_ID`, `LINEAR_CLIENT_SECRET`, `LINEAR_WEBHOOK_SECRET` (Step 3)
- `LINEAR_API_KEY` (Step 4)
- `STATUS_TRIGGER_WEBHOOK_SECRET` (Step 6)
- `ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN`
- `CYRUS_AGENT_USER_ID` = set by RUN.md after `cyrus self-auth-linear`

Edit `~/.cyrus/config.json`:

- **TOP-LEVEL** `global_setup_script` = absolute path to `~/.veed-agent/cyrus-setup.sh` (MUST be at root, NOT inside repositories[]; Cyrus silently ignores it if nested)
- `repositories[0]` (BE): repo paths + `routingLabels: ["routing:be"]`
- `repositories[1]` (FE): repo paths + `routingLabels: ["routing:fe"]`
- Both: `linearWorkspaceId`, `teamKeys`, `id`

```bash
cyrus self-auth-linear
```

Approve in browser. After auth, query Linear for the Cyrus agent user ID and add it to `~/.cyrus/.env` as `CYRUS_AGENT_USER_ID`.

## Step 8 — Install runtime files

```bash
mkdir -p ~/.veed-agent
cp runtime/cyrus-setup.sh ~/.veed-agent/
chmod +x ~/.veed-agent/cyrus-setup.sh
```

Confirm the `global_setup_script` path in `~/.cyrus/config.json` matches `~/.veed-agent/cyrus-setup.sh`.

NOTE: no `~/.veed-agent/templates/` directory — the workflow is a Skill installed per-worktree via `npx skills add` (done by cyrus-setup.sh).

## Step 9 — Seed demo target repos

For each of FE / BE, copy the skeleton into the cloned target repo:

```bash
cd /path/to/agentic-example-demo-fe
cp -R /path/to/veed-agent-sketch/demo-target-fe-skeleton/* .
cp /path/to/veed-agent-sketch/demo-target-fe-skeleton/.gitignore .
git checkout -b main || git branch -m master main
git add -A
git commit -m "feat: seed FE skeleton"
git push -u origin main

# repeat for BE with demo-target-be-skeleton/
```

## Step 10 — Create demo tickets

Linear → New issue. For each `demo-tickets/0*.md`, paste the body below the `---` separator. Apply the routing label. Set status to `Triage`. Optionally assign to Cyrus.

## Step 11 — Start cyrus + status-trigger

New terminals:

```bash
# Terminal 1: cyrus (keep cloudflared running too)
cd /path/to/agentic-example
./node_modules/.bin/cyrus   # or just `cyrus` if installed globally
```

```bash
# Terminal 2: status-trigger
cd /path/to/agentic-example/runtime/cyrus-status-trigger
source ~/.cyrus/.env
node server.js
```

Flow per ticket:

1. Assigned to Cyrus → Cyrus creates worktree → `cyrus-setup.sh` runs:
   - `npx skills add dmitriy-baltak/agentic-example -s linear-agent-workflow -a claude-code --copy -y` — installs the skill into `<worktree>/.claude/skills/`
   - Queries Linear for the issue's status → exports `LINEAR_ISSUE_STATUS`
   - `npm install` if needed
2. Claude Code spawns → loads the skill via auto-selection (the skill description matches the Linear context Cyrus injects)
3. Skill branches on `LINEAR_ISSUE_STATUS`, performs the phase's work, sets next status, exits
4. Status change → status-trigger server fires → posts `@Cyrus please proceed` → Cyrus respawns the session with the new status
5. Cycle repeats until status → `Done`

## Troubleshooting

- **`npx skills add` not running in cyrus-setup.sh** → check `global_setup_script` is at the **top level** of `~/.cyrus/config.json`, NOT inside `repositories[]`. Cyrus silently ignores nested.
- **Status-trigger not posting @mention** → check `CYRUS_AGENT_USER_ID` env var matches the actual Cyrus user (run `mcp__linear users` filter; the Cyrus user appears post `cyrus self-auth-linear`).
- **Cyrus not respawning on status change** → status changes alone DON'T respawn Cyrus. The status-trigger server is what translates the status change into an @mention that Cyrus respawns on. Confirm both processes are running.
- **Multi-repo: FE sub-issue never wakes after BE completes** → confirm `blockedByRelations` was created with type `blocks`; confirm BE sub-issue reached `Done` (Linear terminal state).
- **Workflow skill not loading inside the session** → check `<worktree>/.claude/skills/linear-agent-workflow/SKILL.md` exists. If not, cyrus-setup.sh failed; check `/tmp/cyrus.log` for `npx skills add` output.

## Alternative tunnel paths

For persistent named tunnel (requires Cloudflare account + domain):

```bash
cloudflared tunnel login
cloudflared tunnel create agentic-example
cloudflared tunnel route dns agentic-example agentic-example.<your-domain>
cp cloudflared/config.example.yml ~/.cloudflared/config.yml
# fill in tunnel UUID + credentials path; configure two ingress rules:
#   - path /status-trigger → http://localhost:3457
#   - default → http://localhost:3456
cloudflared service install
```

## References

- Linear Agents: <https://linear.app/developers/agents>
- Linear webhooks: <https://developers.linear.app/docs/graphql/webhooks>
- Cyrus: <https://github.com/cyrusagents/cyrus>
- Cyrus CONFIG_FILE: <https://github.com/cyrusagents/cyrus/blob/main/docs/CONFIG_FILE.md>
- Cyrus SETUP_SCRIPTS: <https://github.com/cyrusagents/cyrus/blob/main/docs/SETUP_SCRIPTS.md>
- `vercel-labs/skills` CLI: <https://github.com/vercel-labs/skills>
- Claude Code Skills: <https://code.claude.com/docs/en/skills>
- Cloudflare quick-tunnel docs: <https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/do-more-with-tunnels/trycloudflare/>
