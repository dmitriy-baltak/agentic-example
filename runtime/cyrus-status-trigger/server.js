#!/usr/bin/env node
// cyrus-status-trigger — public-facing entry point.
//
// Two responsibilities:
//   (1) Receive Linear webhooks on POST /status-trigger; on status changes
//       to "Plan Approved" or "Verify Failed" for tickets assigned to Cyrus,
//       post an @mention comment via the Linear API to fire Cyrus's
//       inbox-notification webhook (which respawns the agent session).
//       Cyrus does NOT respawn on Linear status changes alone (hardcoded);
//       this server translates status → @mention so the workflow can be
//       driven from the Kanban board.
//
//   (2) Reverse-proxy EVERY OTHER request to Cyrus (running on a
//       non-public-facing port). This allows a single cloudflared
//       quick-tunnel to serve both Cyrus AND the status-trigger:
//
//           cloudflared tunnel --url http://localhost:3456
//                                 │
//                                 ▼
//                  status-trigger (this server, :3456)
//                       /status-trigger  →  handled here
//                       /callback        ─┐
//                       /linear-webhook  ─┼─→ proxy to cyrus (:3455)
//                       anything else    ─┘
//
// Env:
//   LINEAR_API_KEY                — for posting comments
//   STATUS_TRIGGER_WEBHOOK_SECRET — HMAC for the workspace webhook (NOT the OAuth app's)
//   CYRUS_AGENT_USER_ID           — Linear user ID of the Cyrus agent
//   STATUS_TRIGGER_PORT           — public-facing port (default 3456)
//   CYRUS_SERVER_PORT             — Cyrus's port (default 3455, behind the proxy)

import http from "node:http";
import crypto from "node:crypto";

const PUBLIC_PORT = parseInt(process.env.STATUS_TRIGGER_PORT ?? "3456", 10);
const CYRUS_PORT = parseInt(process.env.CYRUS_SERVER_PORT ?? "3455", 10);
const LINEAR_API_KEY = process.env.LINEAR_API_KEY;
const WEBHOOK_SECRET = process.env.STATUS_TRIGGER_WEBHOOK_SECRET;
const CYRUS_AGENT_USER_ID = process.env.CYRUS_AGENT_USER_ID;

const TRIGGER_STATES = new Set(["Plan Approved", "Verify Failed"]);

if (!LINEAR_API_KEY || !WEBHOOK_SECRET || !CYRUS_AGENT_USER_ID) {
  console.error("FATAL: LINEAR_API_KEY, STATUS_TRIGGER_WEBHOOK_SECRET, CYRUS_AGENT_USER_ID must be set");
  process.exit(1);
}

function verifySignature(rawBody, signature) {
  const expected = crypto.createHmac("sha256", WEBHOOK_SECRET).update(rawBody).digest("hex");
  try {
    return crypto.timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(signature ?? "", "hex"));
  } catch {
    return false;
  }
}

async function postMentionComment(issueId, body) {
  const payload = JSON.stringify({
    query:
      "mutation CreateComment($issueId: String!, $body: String!, $userIds: [UUID!]) { commentCreate(input: { issueId: $issueId, body: $body, mentionedUserIds: $userIds }) { success } }",
    variables: { issueId, body, userIds: [CYRUS_AGENT_USER_ID] },
  });
  const res = await fetch("https://api.linear.app/graphql", {
    method: "POST",
    headers: { Authorization: LINEAR_API_KEY, "Content-Type": "application/json" },
    body: payload,
  });
  const json = await res.json();
  if (!res.ok || json.errors || !json.data?.commentCreate?.success) {
    console.error("commentCreate failed:", JSON.stringify(json));
    return false;
  }
  return true;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function handleStatusTrigger(req, res) {
  const rawBuf = await readBody(req);
  const raw = rawBuf.toString("utf8");
  if (!verifySignature(raw, req.headers["linear-signature"])) {
    console.warn("rejected: invalid signature");
    res.writeHead(401).end("invalid signature");
    return;
  }
  let event;
  try {
    event = JSON.parse(raw);
  } catch {
    res.writeHead(400).end("bad json");
    return;
  }
  if (event.type !== "Issue" || event.action !== "update") {
    res.writeHead(200).end("ignored: not an Issue update");
    return;
  }
  const newState = event.data?.state?.name;
  const oldStateId = event.updatedFrom?.stateId;
  if (!newState || !oldStateId) {
    res.writeHead(200).end("ignored: not a state change");
    return;
  }
  if (!TRIGGER_STATES.has(newState)) {
    res.writeHead(200).end(`ignored: ${newState} not a trigger`);
    return;
  }
  const assigneeId = event.data?.assignee?.id;
  if (assigneeId !== CYRUS_AGENT_USER_ID) {
    res.writeHead(200).end("ignored: assignee is not Cyrus");
    return;
  }
  const issueId = event.data.id;
  const action = newState === "Plan Approved" ? "proceed with implementation" : "address the verify issues above";
  const body = `<@${CYRUS_AGENT_USER_ID}> please ${action}.`;
  const ok = await postMentionComment(issueId, body);
  res.writeHead(ok ? 200 : 502).end(ok ? "comment posted" : "comment failed");
}

function proxyToCyrus(req, res) {
  // Forward request body + headers + method + path verbatim to Cyrus.
  const headers = { ...req.headers };
  // host header rewrite so Cyrus sees its own port
  headers.host = `localhost:${CYRUS_PORT}`;
  const proxyReq = http.request(
    {
      hostname: "127.0.0.1",
      port: CYRUS_PORT,
      method: req.method,
      path: req.url,
      headers,
    },
    (proxyRes) => {
      res.writeHead(proxyRes.statusCode ?? 502, proxyRes.headers);
      proxyRes.pipe(res);
    },
  );
  proxyReq.on("error", (err) => {
    console.error(`proxy error → cyrus:${CYRUS_PORT}: ${err.message}`);
    if (!res.headersSent) {
      res.writeHead(502).end(`cyrus unreachable on :${CYRUS_PORT}`);
    } else {
      res.end();
    }
  });
  req.pipe(proxyReq);
}

const server = http.createServer((req, res) => {
  if (req.method === "POST" && req.url === "/status-trigger") {
    handleStatusTrigger(req, res).catch((err) => {
      console.error("status-trigger handler error:", err);
      if (!res.headersSent) res.writeHead(500).end("internal error");
    });
    return;
  }
  proxyToCyrus(req, res);
});

server.listen(PUBLIC_PORT, () => {
  console.log(`cyrus-status-trigger listening on :${PUBLIC_PORT}`);
  console.log(`  /status-trigger  → handled here (triggers: ${[...TRIGGER_STATES].join(", ")})`);
  console.log(`  everything else  → proxy to cyrus on :${CYRUS_PORT}`);
  console.log(`agent user ID: ${CYRUS_AGENT_USER_ID}`);
});
