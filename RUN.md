# RUN.md — Start the demo

Starts cloudflared, updates Linear OAuth + workspace webhook URLs (via chrome browser tool + Linear API), runs `cyrus self-auth-linear`, discovers Cyrus's agent user ID, starts cyrus + the status-trigger server as background processes, optionally auto-assigns the demo tickets. Idempotent — safe to re-run after a tunnel restart.

Open a Claude Code session in this repo (or be chained in from BOOTSTRAP.md Phase 4). Say:

> Read RUN.md and execute it.

## Hard expectations

- `gh` active = `dmitriy-baltak` for any gh op
- Linear API key valid (validate before proceeding)
- chrome browser tool (`mcp__claude-in-chrome__*`) MUST be available for OAuth URL automation; fall back to manual paste if not
- run from the canonical clone (`~/Projects/agentic-example`); RUN.md auto-detects + redirects if invoked elsewhere

## Phase 1 — Pre-flight

```bash
[ -f ~/.cyrus/.env ] && [ -f ~/.cyrus/config.json ] || { echo "Run BOOTSTRAP.md first"; exit 1; }
[ -x ~/.veed-agent/cyrus-setup.sh ] || { echo "Runtime missing — re-run BOOTSTRAP.md"; exit 1; }

# Conductor / fresh-worktree guard: if .demo-state.json is absent here, probe canonical clones.
if [ ! -f .demo-state.json ]; then
  for CANON in "$HOME/Projects/agentic-example" "$HOME/code/agentic-example" "$HOME/projects/agentic-example"; do
    if [ -f "$CANON/.demo-state.json" ]; then
      echo "ERROR: .demo-state.json not in $(pwd) but found at $CANON"
      echo "Run from the canonical clone:  cd $CANON && <re-execute RUN.md>"
      exit 1
    fi
  done
  echo ".demo-state.json missing and no canonical clone found — re-run BOOTSTRAP.md"
  exit 1
fi

command -v cloudflared jq curl npx >/dev/null || { echo "Install per SETUP.md Step 1"; exit 1; }

source ~/.cyrus/.env
TUNNEL_MODE=$(jq -r '.tunnel_mode' .demo-state.json)
WORKSPACE_SLUG=$(jq -r '.linear_workspace_slug' .demo-state.json)
CYRUS_BIN=$(jq -r '.cyrus_binary_path' .demo-state.json)
AUTO_ASSIGN=$(jq -r '.auto_assign_tickets' .demo-state.json)
OAUTH_APP_ID=$(jq -r '.linear_oauth_app_id // empty' .demo-state.json)
WEBHOOK_ID=$(jq -r '.linear_workspace_webhook_id // empty' .demo-state.json)

[ -x "$CYRUS_BIN" ] || { echo "cyrus binary missing at $CYRUS_BIN — re-run BOOTSTRAP.md Phase 3.3"; exit 1; }
```

## Phase 2 — Start cloudflared (quick-tunnel)

cloudflared points at `STATUS_TRIGGER_PORT` (3456) — NOT Cyrus's port. The status-trigger server is the public face; it handles `/status-trigger` itself and reverse-proxies everything else to Cyrus on `CYRUS_SERVER_PORT` (3455). One tunnel, one URL, both endpoints served.

```bash
if [ -f /tmp/cloudflared.pid ]; then
  kill "$(cat /tmp/cloudflared.pid)" 2>/dev/null || true
  rm -f /tmp/cloudflared.pid
fi

cloudflared tunnel --url http://localhost:3456 > /tmp/cloudflared.log 2>&1 &
echo $! > /tmp/cloudflared.pid

for i in {1..30}; do
  TUNNEL_URL=$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' /tmp/cloudflared.log | head -1)
  [ -n "$TUNNEL_URL" ] && break
  sleep 1
done
[ -z "$TUNNEL_URL" ] && { echo "ERROR: cloudflared timeout"; exit 1; }

sed -i.bak "s|^CYRUS_BASE_URL=.*|CYRUS_BASE_URL=$TUNNEL_URL|" ~/.cyrus/.env
echo "Tunnel: $TUNNEL_URL (routes to status-trigger :3456 → cyrus :3455 + /status-trigger handler)"
```

## Phase 3 — Update Linear OAuth Callback + Webhook URLs (chrome browser)

### 3a. Discover OAuth app UUID if not cached

If `OAUTH_APP_ID` empty: navigate chrome to `https://linear.app/<WORKSPACE_SLUG>/settings/api`, find the "Cyrus" OAuth Application's Edit link via `mcp__claude-in-chrome__read_page` (filter: interactive). Extract the UUID from the href `/settings/api/applications/<UUID>/edit`. Persist:

```bash
jq --arg id "$OAUTH_APP_ID" '.linear_oauth_app_id = $id' .demo-state.json > /tmp/dstate.json && mv /tmp/dstate.json .demo-state.json
```

### 3b. Navigate to OAuth app edit page

```
https://linear.app/<WORKSPACE_SLUG>/settings/api/applications/<OAUTH_APP_ID>/edit
```

### 3c. Update Callback URLs textarea

Find via `mcp__claude-in-chrome__find` (query: "Callback URLs textarea"). Set value to `<TUNNEL_URL>/callback` (replace, do not append).

### 3d. Update Webhook URL field

Find "Webhook URL" textbox. Set value to `<TUNNEL_URL>/linear-webhook`.

### 3e. Click Save

Find "Save" button → click → wait 1s → verify save indicator via `get_page_text`.

### 3f. Fallback

If chrome MCP unavailable, print manual paste instructions; wait for user `done`.

## Phase 4 — Update Linear workspace webhook URL (status-trigger)

```bash
NEW_URL="$TUNNEL_URL/status-trigger"
curl -sS -X POST https://api.linear.app/graphql \
  -H "Authorization: $LINEAR_API_KEY" -H 'Content-Type: application/json' \
  --data "{\"query\":\"mutation { webhookUpdate(id: \\\"$WEBHOOK_ID\\\", input: { url: \\\"$NEW_URL\\\" }) { success } }\"}" | jq
```

## Phase 5 — cyrus self-auth-linear + discover CYRUS_AGENT_USER_ID

```bash
"$CYRUS_BIN" self-auth-linear
```

User clicks Authorize in the opened browser. After:

```bash
# The Cyrus OAuth app's actor user ID is what we mention to fire a respawn.
# Query Linear API for organizationsUsers filtered by isAgent or by the app's developer name.
AGENT_RESP=$(curl -sS -X POST https://api.linear.app/graphql \
  -H "Authorization: $LINEAR_API_KEY" -H 'Content-Type: application/json' \
  --data '{"query":"query { users(filter: { active: { eq: true } }) { nodes { id name email displayName } } }"}')
CYRUS_AGENT_USER_ID=$(echo "$AGENT_RESP" | jq -r '.data.users.nodes[] | select(.name | test("Cyrus"; "i")) | .id' | head -1)
[ -n "$CYRUS_AGENT_USER_ID" ] || { echo "WARNING: could not find Cyrus agent user; status-trigger will not work until set manually"; }

# Update ~/.cyrus/.env
sed -i.bak "s|^CYRUS_AGENT_USER_ID=.*|CYRUS_AGENT_USER_ID=$CYRUS_AGENT_USER_ID|" ~/.cyrus/.env
```

## Phase 6 — Start cyrus on CYRUS_SERVER_PORT (background)

Cyrus binds to a non-public port (default 3455). The status-trigger server (next phase) is the public face on :3456.

```bash
if [ -f /tmp/cyrus.pid ]; then
  kill "$(cat /tmp/cyrus.pid)" 2>/dev/null || true
  rm -f /tmp/cyrus.pid
fi
source ~/.cyrus/.env    # ensure CYRUS_SERVER_PORT=3455 is in env
cd "$(dirname "$CYRUS_BIN")/../.."   # cyrus binary's package root
"$CYRUS_BIN" > /tmp/cyrus.log 2>&1 &
echo $! > /tmp/cyrus.pid
for i in {1..30}; do
  curl -s "http://localhost:${CYRUS_SERVER_PORT:-3455}" >/dev/null 2>&1 && break
  sleep 1
done
```

## Phase 7 — Start status-trigger server on STATUS_TRIGGER_PORT (background)

Public-facing on :3456 (the cloudflared target). Path `/status-trigger` is handled in-process; everything else proxies to Cyrus on :3455.

```bash
if [ -f /tmp/cyrus-status-trigger.pid ]; then
  kill "$(cat /tmp/cyrus-status-trigger.pid)" 2>/dev/null || true
  rm -f /tmp/cyrus-status-trigger.pid
fi
source ~/.cyrus/.env   # picks up CYRUS_AGENT_USER_ID + ports
(cd runtime/cyrus-status-trigger && node server.js) > /tmp/cyrus-status-trigger.log 2>&1 &
echo $! > /tmp/cyrus-status-trigger.pid
sleep 1
curl -s "http://localhost:${STATUS_TRIGGER_PORT:-3456}" >/dev/null 2>&1 || { tail /tmp/cyrus-status-trigger.log; echo "WARNING: status-trigger may not have started"; }
```

## Phase 8 — Auto-assign tickets (if `auto_assign_tickets=true`)

```bash
if [ "$AUTO_ASSIGN" = "true" ] && [ -n "$CYRUS_AGENT_USER_ID" ]; then
  for TICKET_ID in $(jq -r '.linear_ticket_ids[]' .demo-state.json); do
    curl -sS -X POST https://api.linear.app/graphql \
      -H "Authorization: $LINEAR_API_KEY" -H 'Content-Type: application/json' \
      --data "{\"query\":\"mutation { issueUpdate(id: \\\"$TICKET_ID\\\", input: { assigneeId: \\\"$CYRUS_AGENT_USER_ID\\\" }) { success } }\"}" | jq -r '.data.issueUpdate.success'
  done
fi
```

## Phase 9 — Report

```
Demo running.

  cloudflared PID:           <PID> (log: /tmp/cloudflared.log)
  cyrus PID:                 <PID> (log: /tmp/cyrus.log, binary: <CYRUS_BIN>)
  status-trigger PID:        <PID> (log: /tmp/cyrus-status-trigger.log)
  Tunnel URL:                <URL>
  Linear OAuth Webhook URL:  <TUNNEL_URL>/linear-webhook
  Linear workspace webhook:  <NEW_URL>
  Cyrus agent user ID:       <CYRUS_AGENT_USER_ID>
  Auto-assign:               <on|off>

Tail logs:  tail -f /tmp/cyrus.log /tmp/cyrus-status-trigger.log
```

## How to stop

```bash
kill $(cat /tmp/cloudflared.pid) $(cat /tmp/cyrus.pid) $(cat /tmp/cyrus-status-trigger.pid) 2>/dev/null
rm -f /tmp/cloudflared.pid /tmp/cyrus.pid /tmp/cyrus-status-trigger.pid
```

## Troubleshooting

- **Cyrus session doesn't respawn on `Plan Approved` status change** → check status-trigger log; verify `CYRUS_AGENT_USER_ID` matches the actual Cyrus user (post `cyrus self-auth-linear`); verify the workspace webhook URL is reachable from Linear.
- **Webhook never fires for any event** → OAuth app Webhook URL ≠ current tunnel URL. Re-run Phase 3.
- **`npx skills add` fails inside the worktree** → check internet reachability from the cyrus host; verify `dmitriy-baltak/agentic-example` is public OR the host has `gh` credentials cached for it.
- **Multi-repo: FE sub-issue never wakes after BE completes** → confirm `blockedByRelations` was created correctly (`mcp__linear` `issueRelationCreate` with type `blocks`); confirm BE sub-issue reached `Done` (Linear terminal state).
- **chrome browser tool missing** → Phase 3 falls back to manual paste.
