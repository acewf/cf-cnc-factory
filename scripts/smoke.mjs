// Login-free runtime smoke test: runs the BUILT Worker under `wrangler dev`
// (wrangler.test.jsonc: no Workers AI binding, no route) and probes it over
// HTTP and WebSocket. Needs `npm run build` first (`npm run smoke` does it).
// It catches what unit tests with a fake SDK cannot: a version mismatch
// between agents and @cloudflare/ai-chat shows up here as a 500.

import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PORT = 8799;
const BASE = `127.0.0.1:${PORT}`;
const session = crypto.randomUUID();
const persist = mkdtempSync(join(tmpdir(), "cnc-smoke-"));
let log = "";

const child = spawn(
  "node_modules/.bin/wrangler",
  [
    "dev",
    "-c",
    "wrangler.test.jsonc",
    "--port",
    String(PORT),
    "--ip",
    "127.0.0.1",
    "--persist-to",
    persist,
  ],
  { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, CI: "1" } },
);
child.stdout.on("data", (d) => (log += d));
child.stderr.on("data", (d) => (log += d));

function stop() {
  if (!child.killed) child.kill("SIGTERM");
  rmSync(persist, { recursive: true, force: true });
}

let failures = 0;
function check(name, ok, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  ${detail}`}`);
  if (!ok) failures++;
}

async function waitUp() {
  for (let i = 0; i < 120; i++) {
    if (child.exitCode !== null) throw new Error("wrangler dev exited");
    try {
      if ((await fetch(`http://${BASE}/api/health`)).ok) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("wrangler dev did not start in 60 s");
}

function chatOverWebSocket(text) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://${BASE}/agents/factory-agent/${session}`);
    const id = crypto.randomUUID();
    let opened = false;
    let body = "";
    const timer = setTimeout(() => {
      ws.close();
      reject(
        new Error(`timeout, opened=${opened}, body=${body.slice(0, 200)}`),
      );
    }, 20000);
    ws.onopen = () => {
      opened = true;
      ws.send(
        JSON.stringify({
          type: "cf_agent_use_chat_request",
          id,
          init: {
            method: "POST",
            body: JSON.stringify({
              messages: [
                {
                  id: crypto.randomUUID(),
                  role: "user",
                  parts: [{ type: "text", text }],
                },
              ],
            }),
          },
        }),
      );
    };
    ws.onmessage = (e) => {
      let m;
      try {
        m = JSON.parse(String(e.data));
      } catch {
        return;
      }
      if (m.type === "cf_agent_use_chat_response" && m.id === id) {
        body += m.body ?? "";
        if (m.done) {
          clearTimeout(timer);
          ws.close();
          resolve({ opened, body });
        }
      }
    };
    ws.onerror = () => {
      clearTimeout(timer);
      reject(new Error(`websocket error, opened=${opened}`));
    };
  });
}

try {
  // Workflow callbacks find the agent by class name, so the bundle must keep
  // the names (criterion 19).
  const bundle = readFileSync("dist/cf_cnc_factory/index.js", "utf8");
  check(
    "bundle keeps the class names FactoryAgent and ShiftReportWorkflow",
    /\bFactoryAgent\s*=\s*class\b/.test(bundle) &&
      /\bShiftReportWorkflow\s*=\s*class\b/.test(bundle) &&
      /export\s*\{[^}]*\bShiftReportWorkflow\b/.test(bundle),
  );
  await waitUp();
  const get = (path) => fetch(`http://${BASE}${path}`);

  check("GET /api/health is 200", (await get("/api/health")).status === 200);
  check(
    "default session is 404",
    (await get("/agents/factory-agent/default/get-messages")).status === 404,
  );
  const gm = await get(`/agents/factory-agent/${session}/get-messages`);
  check(
    "GET get-messages is 200",
    gm.status === 200,
    `status ${gm.status}: ${(await gm.text()).slice(0, 200)}`,
  );
  try {
    const { opened, body } = await chatOverWebSocket("x".repeat(1001));
    check("WebSocket upgrade succeeds", opened);
    check(
      "a >1000-character message gets the fixed reply, with no AI call",
      body.includes("over 1000 characters"),
      body.slice(0, 300),
    );
  } catch (e) {
    check("WebSocket chat round trip", false, String(e));
  }
} catch (e) {
  check("wrangler dev starts", false, String(e));
} finally {
  stop();
}

if (failures) {
  console.log("\n--- wrangler output ---\n" + log.slice(-3000));
  process.exit(1);
}
console.log("smoke ok");
