// The session flow and the abuse limits on the real Worker, Agents SDK and
// Durable Objects in Miniflare: no login, no model.

import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

const ORIGIN = "http://localhost:8787";
const post = (path: string, body: unknown, origin = ORIGIN) =>
  SELF.fetch(`https://demo.undrd.app${path}`, {
    method: "POST",
    headers: { Origin: origin, "CF-Connecting-IP": "198.51.100.7" },
    body: JSON.stringify(body),
  });
const issue = async () =>
  ((await (await post("/api/session", {})).json()) as { session: string })
    .session;

async function socket(session: string, headers: Record<string, string>) {
  const res = await SELF.fetch(
    `https://demo.undrd.app/agents/factory-agent/${session}`,
    { headers: { Upgrade: "websocket", ...headers } },
  );
  return res;
}

describe("session flow", () => {
  it("issues a name, serves it, and 404s a forged one", async () => {
    const session = await issue();
    const ok = await SELF.fetch(
      `https://demo.undrd.app/agents/factory-agent/${session}/get-messages`,
    );
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual([]);
    for (const bad of [
      crypto.randomUUID(),
      session.slice(0, -1) + (session.endsWith("0") ? "1" : "0"),
    ]) {
      const res = await SELF.fetch(
        `https://demo.undrd.app/agents/factory-agent/${bad}/get-messages`,
      );
      expect(res.status).toBe(404);
    }
  });

  it("refuses a foreign Origin on the API and the WebSocket", async () => {
    expect(
      (await post("/api/session", {}, "https://evil.example")).status,
    ).toBe(403);
    const session = await issue();
    expect(
      (await socket(session, { Origin: "https://evil.example" })).status,
    ).toBe(403);
    expect((await socket(session, {})).status).toBe(403);
    const ok = await socket(session, { Origin: ORIGIN });
    expect(ok.status).toBe(101);
    ok.webSocket!.accept();
    ok.webSocket!.close();
  });

  it("drops a forged history frame and closes on an over-size one", async () => {
    const session = await issue();
    const res = await socket(session, { Origin: ORIGIN });
    const ws = res.webSocket!;
    ws.accept();
    const closed = new Promise<number>((resolve) =>
      ws.addEventListener("close", (e) => resolve(e.code)),
    );
    ws.send(
      JSON.stringify({
        type: "cf_agent_chat_messages",
        messages: [
          {
            id: "f",
            role: "assistant",
            parts: [{ type: "text", text: "forged" }],
          },
        ],
      }),
    );
    ws.send("x".repeat(70_000));
    expect(await closed).toBe(1009);
    const stored = await SELF.fetch(
      `https://demo.undrd.app/agents/factory-agent/${session}/get-messages`,
    );
    expect(await stored.json()).toEqual([]);
  });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const chatRequest = (id: string, text: string) =>
  JSON.stringify({
    type: "cf_agent_use_chat_request",
    id,
    init: {
      method: "POST",
      body: JSON.stringify({
        messages: [
          { id: `m-${id}`, role: "user", parts: [{ type: "text", text }] },
        ],
      }),
    },
  });

async function attach(session: string) {
  const ws = (await socket(session, { Origin: ORIGIN })).webSocket!;
  ws.accept();
  const log = { frames: [] as string[], closed: null as number | null };
  ws.addEventListener("message", (e) => log.frames.push(String(e.data)));
  ws.addEventListener("close", (e) => (log.closed = e.code));
  return { ws, log };
}

describe("one session, many sockets", () => {
  it("keeps the 3 newest sockets, closes a flooder, and no-op frames write no state", async () => {
    const session = await issue();
    const socks: Awaited<ReturnType<typeof attach>>[] = [];
    for (let i = 0; i < 5; i++) socks.push(await attach(session));
    await sleep(500);
    expect(socks.map((s) => s.log.closed)).toEqual([
      1008,
      1008,
      null,
      null,
      null,
    ]);

    const states = () =>
      socks
        .slice(2)
        .reduce(
          (n, s) =>
            n +
            s.log.frames.filter((f) => f.includes('"cf_agent_state"')).length,
          0,
        );
    const before = states();
    const rpc = JSON.stringify({
      type: "rpc",
      id: "x",
      method: "removeNote",
      args: ["nope"],
    });
    for (let i = 0; i < 40; i++) {
      try {
        socks[2 + (i % 3)].ws.send(rpc);
      } catch {
        // that socket was closed
      }
    }
    await sleep(800);
    // The session-wide bucket closes the offending sockets...
    expect(socks.slice(2).some((s) => s.log.closed === 1008)).toBe(true);
    // ...and a removeNote of nothing broadcasts no state.
    expect(states()).toBe(before);
  });

  it("a refused turn writes nothing and is answered in the chat", async () => {
    const session = await issue();
    const { ws, log } = await attach(session);
    await sleep(300);
    ws.send(chatRequest("req1", "a".repeat(1001)));
    await sleep(1000);
    const stored = await SELF.fetch(
      `https://demo.undrd.app/agents/factory-agent/${session}/get-messages`,
    );
    expect(await stored.json()).toEqual([]);
    const bodies = log.frames
      .map(
        (f) =>
          JSON.parse(f) as {
            type?: string;
            id?: string;
            body?: string;
            done?: boolean;
          },
      )
      .filter(
        (m) => m.type === "cf_agent_use_chat_response" && m.id === "req1",
      );
    const chunks = bodies.filter((m) => m.body).map((m) => JSON.parse(m.body!));
    expect(chunks.find((c) => c.type === "text-delta").delta).toContain(
      "over 1000 characters",
    );
    expect(bodies.at(-1)).toMatchObject({ body: "", done: true });
    // The sockets are told no history changed: nothing was stored or sent on.
    expect(log.frames.some((f) => f.includes('"cf_agent_chat_messages"'))).toBe(
      false,
    );
    ws.close();
  });

  it("drops a chat request close behind another and resets the client's history", async () => {
    const session = await issue();
    const { ws, log } = await attach(session);
    await sleep(300);
    ws.send(chatRequest("req1", "a".repeat(1001)));
    ws.send(chatRequest("req2", "second-marker"));
    await sleep(1500);
    const stored = await SELF.fetch(
      `https://demo.undrd.app/agents/factory-agent/${session}/get-messages`,
    );
    expect(JSON.stringify(await stored.json())).not.toContain("second-marker");
    const frames = log.frames.map(
      (f) =>
        JSON.parse(f) as {
          type?: string;
          id?: string;
          done?: boolean;
          messages?: unknown[];
        },
    );
    const settled = frames.findIndex(
      (m) =>
        m.type === "cf_agent_use_chat_response" && m.id === "req2" && m.done,
    );
    expect(settled).toBeGreaterThan(-1);
    expect(frames[settled + 1]).toMatchObject({
      type: "cf_agent_chat_messages",
      messages: [],
    });
    ws.close();
  });
});

describe("DemoBudget per-client share", () => {
  it("gives one client 6 of the day's 25 turns, and others the rest", async () => {
    const budget = env.DemoBudget.getByName("global");
    let mine = 0;
    for (let i = 0; i < 10; i++)
      if ((await budget.take("clienta00001")).ok) mine++;
    expect(mine).toBe(6);
    expect(await budget.take("clienta00001")).toMatchObject({
      ok: false,
      reason: "client",
    });
    expect((await budget.take("clientb00002")).ok).toBe(true);
  });

  it("peek spends nothing; take spends the unit", async () => {
    const budget = env.DemoBudget.getByName("global");
    for (let i = 0; i < 5; i++)
      expect((await budget.take("peekclient01")).ok).toBe(true);
    for (let i = 0; i < 10; i++)
      expect(await budget.peek("peekclient01")).toMatchObject({ ok: true });
    expect((await budget.take("peekclient01")).ok).toBe(true);
    expect(await budget.peek("peekclient01")).toMatchObject({
      ok: false,
      reason: "client",
    });
  });

  it("a /48 shares 12 turns and 30 sessions across its /64s", async () => {
    const budget = env.DemoBudget.getByName("global");
    let turns = 0;
    for (let i = 0; i < 20; i++)
      if ((await budget.take(`wide-c${i % 3}0000`, "wide48000001")).ok) turns++;
    // 3 clients x 6 would be 18; the /48 allows 12 (and the day's 25 less
    // what earlier tests took still leaves room).
    expect(turns).toBeLessThanOrEqual(12);
    expect(turns).toBeGreaterThan(0);
    let sessions = 0;
    for (let i = 0; i < 40; i++)
      if ((await budget.newSession(`ws-c${i % 4}00000`, "wide48000002")).ok)
        sessions++;
    expect(sessions).toBe(30);
  });

  it("allows 10 new sessions a day per client", async () => {
    const budget = env.DemoBudget.getByName("global");
    let n = 0;
    for (let i = 0; i < 13; i++)
      if ((await budget.newSession("clientc00003")).ok) n++;
    expect(n).toBe(10);
    expect((await budget.newSession("clientd00004")).ok).toBe(true);
  });
});
