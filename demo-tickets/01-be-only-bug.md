# Demo ticket 01: BE-only bug

**Routing**: `routing:be`
**Demo expectation**: Triage decides no-grill (criteria explicit, repro provided). Flow: Triage → Grilling (skip-grill, post plan as `📋 Plan v1`) → Awaiting Plan Approval → human approves → Implementing → In Review → Done. Showcases the straight-through path on a single repo.

**Paste into Linear** (only what's below the separator):

---

# Bug: `/api/users/:id` returns 500 when `id` is non-numeric

## Reproduction

1. `curl http://localhost:3000/api/users/abc` (any non-numeric string)
2. Expected: 400 Bad Request with body `{"error": "id must be a positive integer"}`
3. Actual: 500 Internal Server Error, stack trace in logs (`ParseIntError`)

## Acceptance criteria

- Endpoint validates that `id` is a positive integer before lookup
- On invalid `id`: respond 400 with the body shown above
- On valid `id` but user not found: respond 404 (existing behavior unchanged)
- Add a unit test for each: valid numeric id, non-numeric id, negative id, zero, valid id pointing to a missing user
