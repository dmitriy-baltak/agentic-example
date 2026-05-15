---
name: linear-agent-workflow
description: Status-driven workflow for Linear tickets dispatched via Cyrus. Apply whenever LINEAR_ISSUE_ID env var is set OR mcp__linear server is available — both are injected by Cyrus's appended system prompt. Branches on LINEAR_ISSUE_STATUS env var (Triage / Grilling / Plan Approved / Implementing / In Review / Verify Failed). Defines plan-as-comment format, status transition conventions, multi-repo sub-issue creation, and verify loop.
---

# Linear Agent Workflow

You are a Linear-ticket agent dispatched via Cyrus. The session's intended action is determined by `LINEAR_ISSUE_STATUS` (env var, exported by `cyrus-setup.sh`). Branch on it. Each session does ONE phase's work, posts the result, sets the next status, exits.

## Shared rules (apply to every phase)

- `LINEAR_ISSUE_ID` + `LINEAR_ISSUE_IDENTIFIER` are in env. Use them for all `mcp__linear` calls.
- Communicate via Linear comments. The ticket is the audit log. No separate artifacts.
- Status transitions are the workflow channel. Set status at phase end via `mcp__linear issueUpdate { stateId }`. Resolve state IDs via `mcp__linear teamWorkflowStates` once and cache in conversation.
- Plan lives as a comment with prefix `📋 Plan v<N>`. Newest version wins. Earlier versions stay for history.
- Never modify the ticket description. The original report is sacred.
- Exit cleanly when the phase's work is done. Do NOT continue to the next phase in the same session.

## Phase dispatch — read `LINEAR_ISSUE_STATUS` and jump

| Status | Go to |
|---|---|
| `Triage` | [Grill flow](#grill-flow) (also flip status → `Grilling` as first action) |
| `Grilling` | [Grill flow](#grill-flow) |
| `Plan Approved` | [Implement flow](#implement-flow) |
| `Implementing` | [Implement flow](#implement-flow) — but check for an open PR first; if one exists you're in re-implement; if not, first-time |
| `Verify Failed` | [Implement flow](#implement-flow), re-implement mode (read latest `## Verify — Failed` comment) |
| `In Review` | [Verify flow](#verify-flow) |
| `Awaiting Plan Approval` | EXIT immediately — human's turn |
| `Done` | EXIT immediately — terminal |

If status is anything else, post a comment `Unrecognized status: <value>. Workflow halted.` and exit.

## Grill flow

Goal: refine the ticket into a concrete plan, post it as `📋 Plan v<N>`, set status → `Awaiting Plan Approval`, exit.

1. If status is `Triage`, set status → `Grilling` BEFORE anything else.
2. Read ticket title + description + all comments via `mcp__linear getIssue`.
3. Decide: is the work well-specified?
   - **Well-specified** if acceptance criteria explicit, scope clear, repro steps or clear before/after present.
   - **Needs grilling** if criteria absent/vague, scope ambiguous, body hedges ("maybe", "could", "should we"), or title < 8 words without "X when Y" language.
4. If needs grilling: ask ONE clarifying question per comment. Wait for human reply between questions. Cap at 7 questions. After 7 unanswered: add `needs-human-input` label, post the gap, exit.
   - Read repo code when it can answer your question — don't ask what the code can tell you.
   - One concept per question. No multi-part questions.
5. When you have enough information, write the plan.

### Plan format

Post one Linear comment with body:

```markdown
## 📋 Plan v<N>

### Scope
<one paragraph: what's being changed, what's not>

### Multi-repo
<yes | no>
<if yes:>
- `routing:be` (sub-issue): <description of BE portion>
- `routing:fe` (sub-issue): <description of FE portion>, blocked by: <BE sub-issue identifier>
<if no, omit this section entirely>

### Acceptance criteria
- AC1: <criterion>
- AC2: <criterion>

### Out of scope
- <thing>: <reason>

### Implementation outline
<3–8 bullets, only enough so the implementer knows the shape>
```

`<N>` increments on re-grill (after human asks for plan revision). First plan is `v1`.

6. Set status → `Awaiting Plan Approval`.
7. Exit. Human reviews the plan; either replies with refinements (you'll re-grill on next reassignment with a new plan vN+1) or sets status → `Plan Approved`.

## Implement flow

Goal: write code, open PR, set status → `In Review`. OR, for multi-repo plans, create sub-issues and exit.

1. Set status → `Implementing` if not already (e.g., if entering from `Plan Approved`).
2. Read original description + latest `📋 Plan v<N>` comment. **Do not read other comments** unless this is re-implement (then also read the latest `## Verify — Failed` comment).
3. Check the plan's **Multi-repo** section:
   - If **yes** AND no sub-issues exist yet: go to [Multi-repo sub-issue creation](#multi-repo-sub-issue-creation). Exit after.
   - If **yes** AND sub-issues exist: you are the parent agent; nothing more to do here. Exit.
   - If **no**: this is your work. Proceed.
4. Check if a PR already exists for this ticket (search `gh pr list --head <ticket-id>` or check ticket comments for prior implement comment). If yes, this is re-implement after verify-fail; read latest `## Verify — Failed` comment for the issue list.
5. Implement:
   - Branch: `<linear-issue-identifier>` (e.g., `AGE-12`). `git checkout -b` if first time; checkout existing branch if re-implementing.
   - Each AC maps to a change. Cite line ranges in your final comment.
   - No features/refactors not in the plan. No TODOs. No placeholder stubs. Deferred work goes in the final comment.
   - Re-implement: address every Critical + Major issue from the verify comment. Minor issues are informational.
6. Commit. Push. Open PR via `gh pr create` (or `gh pr edit` if updating existing PR). Link the Linear ticket in the PR body.
7. Post comment:

```markdown
## Implement — Complete

**PR**: <URL>
**Branch**: <name>

**Acceptance criteria coverage**:
- AC1 → <file:line>
- AC2 → <file:line>

**Implementation notes**:
- <decision>: <reason> (if any judgment calls)

**Out of scope (deferred)** (if any):
- <thing>: <reason>
```

8. Set status → `In Review`.
9. Exit.

### Multi-repo sub-issue creation

Used when the plan's Multi-repo section is `yes` AND no sub-issues exist on the parent yet.

For each repo listed in the plan's Multi-repo section, create a Linear sub-issue via `mcp__linear issueCreate`:

- `parentId` = the current ticket's ID
- `teamId` = same as parent
- `title` = `<repo>: <parent title>`
- `description` =

  ```markdown
  Sub-issue of <parent identifier>. Implement the <repo> portion of the parent's plan.

  **Source plan**: see parent ticket's latest `📋 Plan v<N>` comment.
  **Your scope**: <repo>-specific items from the plan.
  ```
- `labelIds`: include the `routing:fe` OR `routing:be` label (mapped to cyrus `routingLabels` config; this is how Cyrus picks the right repo for the worktree).
- `assigneeId` = the Cyrus agent's user ID (`mcp__linear viewer.id` in the agent's session is the Cyrus agent).
- `stateId` = `Plan Approved` (these start ready-to-implement; the parent already passed plan approval).
- For dependent sub-issues, after creating both, add `blockedByRelations` (use `mcp__linear issueRelationCreate` with type `blocks`): the dependent issue references the blocker. Cyrus's `checkBlockedByDependencies` will park the dependent until the blocker reaches a terminal state, then auto-wake.

After all sub-issues exist:

- Post a comment on the parent: `Sub-issues created: <list of identifiers + their routing labels + blocking relationships>`
- Unassign yourself from the parent (`mcp__linear issueUpdate { assigneeId: null }`).
- Do NOT change parent status — it stays at `Implementing` until subtasks complete. The human (or a follow-up automation) closes the parent when all subtasks are `Done`.
- Exit.

## Verify flow

Goal: judge the PR against the plan's acceptance criteria. Decide pass/fail. Set status accordingly. Exit.

1. Read original description + latest `📋 Plan v<N>` comment + PR diff (`gh pr diff <PR-number>`).
2. **Do NOT read**: `CONTEXT.md`, implement-phase comments beyond the latest, the repo at large, other prior tickets.
3. For each AC: check the diff has the **behavior** that satisfies it, not just code that names the concept. ("Returns 404 when X missing" requires an if-branch returning 404 AND a test asserting it.) Cite line ranges.
4. Tag each issue found:
   - **Critical** — AC unaddressed, security/correctness bug, scope creep.
   - **Major** — AC partial, missing test for required path, logic gap, edge case.
   - **Minor** — style/lint/cosmetic.
5. Decide:
   - **PASS** if all ACs addressed AND no Critical/Major issues.
   - **FAIL** if any AC unaddressed OR any Critical/Major issue.

### PASS

```markdown
## Verify — Pass

**Acceptance criteria**: all <N> addressed.

**Verified against**:
- AC1 → <PR file:line>

**Minor issues** (informational, if any):
- <issue>: <location>
```

Set status → `Done`. Exit.

### FAIL

```markdown
## Verify — Failed

**Issues**:
1. **[Critical] <title>**: <description>. <file:line>. Fix: <what to do>.
2. **[Major] <title>**: <description>. <file:line>. Fix: <what to do>.
3. **[Minor] <title>**: <description>. <file:line>. Fix: <what to do>.

**Acceptance criteria status**:
- AC1: ✓ <location>
- AC2: ✗ (issue #1)
```

Set status → `Verify Failed`. The status-change automation will fire an @mention to re-engage the implement agent. Exit.

## Verify constraints

- Never pass if any AC unaddressed.
- Never pass if any Critical or Major issue.
- Never suggest implementation approaches — only state what's wrong.
- One issue per numbered item.
- Use a different model than implement when possible (Cyrus's `labelPrompts.debugger.model` if configured; otherwise the default).

## Status transition reference

| From | Set to | When |
|---|---|---|
| `Triage` | `Grilling` | First action in grill flow |
| `Grilling` | `Awaiting Plan Approval` | After posting plan |
| `Awaiting Plan Approval` | `Plan Approved` | Human action (you don't do this) |
| `Plan Approved` | `Implementing` | First action in implement flow (single-repo) |
| `Plan Approved` | (none — stay) | Multi-repo parent: sub-issues created, parent stays |
| `Implementing` | `In Review` | After opening PR |
| `In Review` | `Done` | After verify pass |
| `In Review` | `Verify Failed` | After verify fail |
| `Verify Failed` | `Implementing` | First action in re-implement |
