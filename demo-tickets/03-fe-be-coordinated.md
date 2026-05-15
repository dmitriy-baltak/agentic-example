# Demo ticket 03: FE+BE coordinated (multi-repo, dependency-ordered)

**Routing**: parent ticket has NO routing label (it's a planning umbrella). Grill creates two sub-issues — one `routing:be`, one `routing:fe`. FE sub-issue declares `blockedByRelations` referencing the BE sub-issue.

**Demo expectation**:
1. Triage on parent → no-grill (criteria explicit) → posts plan
2. Plan declares **Multi-repo: yes** with BE work + FE work, FE blocked by BE
3. Human approves parent → agent creates 2 sub-issues with the right labels + blocking relation, unassigns from parent, exits
4. BE sub-issue starts immediately (unblocked) → full single-repo flow ending in `Done`
5. **Cyrus auto-wakes** the FE sub-issue when BE reaches `Done` (the parked-by-blocker session resumes automatically; this is the showcase moment)
6. FE sub-issue runs its full single-repo flow ending in `Done`
7. Parent stays at `Implementing` until human closes it (manual)

Showcases multi-repo coordination via Linear sub-issues + `blockedByRelations` — no manual gating between BE and FE.

**Paste into Linear** (only what's below the separator):

---

# Feature: per-user theme preference persisted across sessions

Users should be able to pick light or dark theme, and their choice should survive a page reload + browser restart.

## Acceptance criteria

### Backend (`agentic-example-demo-be`)
- `GET /api/users/:id/preferences` → 200 with body `{ "theme": "light" | "dark" }`; defaults to `light` if not set
- `PUT /api/users/:id/preferences` → 200 with the saved body; accepts `{ "theme": "light" | "dark" }`; 400 on invalid theme value
- Storage may be in-memory for the demo (no database setup required)
- Add unit tests for: default (no prior PUT), GET after PUT, PUT with invalid theme, GET for unknown user (404 unchanged)

### Frontend (`agentic-example-demo-fe`)
- On app mount, call `GET /api/users/1/preferences`; apply the returned theme to `<html data-theme="...">`
- "Toggle theme" button calls `PUT /api/users/1/preferences` with the new theme + updates local state
- Loading state acceptable; offline / error state shows the current theme without crashing
- Add component tests for: initial theme load, toggle persists via PUT, error path doesn't crash

## Dependencies

The FE work depends on the BE endpoints existing. Implement BE first; FE second.
