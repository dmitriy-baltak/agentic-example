#!/usr/bin/env bash
# Cyrus global_setup_script. Per Cyrus docs/SETUP_SCRIPTS.md it MUST be at the
# top level of ~/.cyrus/config.json (NOT inside repositories[]). Runs in the
# worktree directory before Cyrus spawns Claude Code.
#
# Does three things:
#   1. Install the linear-agent-workflow skill into the worktree's .claude/skills/
#      (NO -g flag — per-session install from the canonical source repo)
#   2. Query Linear for the issue's current state.name; export LINEAR_ISSUE_STATUS
#      so the skill can branch on it
#   3. npm install for stacks that need it (deferred to runtime per phase)
#
# Required env (set by Cyrus): LINEAR_ISSUE_ID, LINEAR_API_KEY.
# Optional env: SKILL_SOURCE_REPO (defaults to dmitriy-baltak/agentic-example).

set -euo pipefail

WORKTREE_DIR="$(pwd)"
SKILL_SOURCE_REPO="${SKILL_SOURCE_REPO:-dmitriy-baltak/agentic-example}"

: "${LINEAR_ISSUE_ID:?LINEAR_ISSUE_ID not set}"
: "${LINEAR_API_KEY:?LINEAR_API_KEY required (linear.app/settings/api)}"

# 1. Install the linear-agent-workflow skill into the worktree's .claude/skills/.
#    Uses the official @vercel-labs/skills CLI. Flags:
#      -y (npx)     auto-accept npm package install
#      -s NAME      install only the named skill (the source repo may have others)
#      -a claude-code  target Claude Code agent → ./.claude/skills/
#      --copy       copy files (don't symlink); ensures zero user-level state
#                   (no ~/.skills/ cache); worktree owns the install fully
#      -y (skills)  skip the CLI's interactive prompts
echo "Installing linear-agent-workflow skill from $SKILL_SOURCE_REPO..."
if ! npx -y skills add "$SKILL_SOURCE_REPO" \
  -s linear-agent-workflow \
  -a claude-code \
  --copy \
  -y 2>&1; then
  echo "WARNING: npx skills add failed; the agent will run without the workflow skill"
fi

# 2. Discover current Linear state.name.
QUERY='{"query":"query Q($id: String!) { issue(id: $id) { state { name } identifier } }","variables":{"id":"'"$LINEAR_ISSUE_ID"'"}}'
STATUS_RESP=$(curl -sS -X POST https://api.linear.app/graphql \
  -H "Authorization: $LINEAR_API_KEY" \
  -H "Content-Type: application/json" \
  --data-raw "$QUERY" || echo '{}')
LINEAR_ISSUE_STATUS=$(echo "$STATUS_RESP" | jq -r '.data.issue.state.name // empty')

if [ -z "$LINEAR_ISSUE_STATUS" ]; then
  echo "WARNING: could not resolve issue status from Linear; defaulting to Triage"
  LINEAR_ISSUE_STATUS="Triage"
fi

export LINEAR_ISSUE_STATUS
echo "LINEAR_ISSUE_STATUS=$LINEAR_ISSUE_STATUS"

# 3. npm install if a package.json is present and node_modules absent.
#    Skipped for grill-y statuses (no code execution needed) to keep them fast.
if [ -f "$WORKTREE_DIR/package.json" ] && [ ! -d "$WORKTREE_DIR/node_modules" ]; then
  case "$LINEAR_ISSUE_STATUS" in
    "Plan Approved"|"Implementing"|"In Review"|"Verify Failed")
      echo "Installing node deps for status=$LINEAR_ISSUE_STATUS..."
      (cd "$WORKTREE_DIR" && npm install --prefer-offline --no-audit --no-fund) || \
        echo "WARNING: npm install failed; agent must run manually"
      ;;
  esac
fi

echo "cyrus-setup.sh complete."
