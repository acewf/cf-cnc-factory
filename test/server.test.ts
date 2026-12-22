import { beforeEach, describe, expect, it, vi } from "vitest";

const routeAgentRequest = vi.hoisted(() => vi.fn());
vi.mock("agents", () => ({ routeAgentRequest }));
vi.mock("../src/agent", () => ({ FactoryAgent: class {} }));
vi.mock("../src/budget", () => ({ DemoBudget: class {} }));
vi.mock("../src/workflow", () => ({ ShiftReportWorkflow: class {} }));

import server from "../src/server";
import { accessToken, ACCESS_COOKIE } from "../src/access";
import { resetWarnings } from "../src/guards";
import { SECURITY_HEADERS } from "../src/security-headers";
import { clientHash, verifySession } from "../src/session-token";
import { ALLOWED_ORIGINS, ORIGIN, SECRET, signedName } from "./session-fixture";

const ok = { limit: async () => ({ success: true }) };
let newSession: ReturnType<typeof vi.fn>;

function env(extra: Record<string, unknown> = {}) {
  return {
    CHAT_RATE: ok,
    CONNECT_RATE: ok,
    SESSION_SECRET: SECRET,
    ALLOWED_ORIGINS,
    DemoBudget: { getByName: () => ({ newSession }) },
    ...extra,
  } as unknown as Env;
}
const get = (path: string, init?: RequestInit, e: Env = env()) =>
  server.fetch(new Request(`https://demo.undrd.app${path}`, init), e);
const post = (
  path: string,
  body: unknown,
  headers: HeadersInit = {},
  e = env(),
) =>
  get(
    path,
    {
      method: "POST",
      body: typeof body === "string" ? body : JSON.stringify(body),
      headers: { Origin: ORIGIN, ...headers },
    },
    e,
  );

let NAME: string;
beforeEach(async () => {
  routeAgentRequest.mockReset();
  routeAgentRequest.mockResolvedValue(new Response("agent"));
  newSession = vi.fn(() => ({ ok: true }));
  resetWarnings();
  NAME = await signedName();
});

describe("routing (criterion 11)", () => {
  it.each([
    "/agents/factory-agent/default",
    "/agents/demo-budget/global",
    "/agents/factory-agent",
    "/agents/factory-agent/not-a-uuid",
    "/agents/factory-agent/3f2b8a4e-5c1d-4e7a-9b6f-0a1b2c3d4e5f",
    "/agents/other/x",
    "/agents/",
    "/nope",
  ])("404s %s without reaching the agent router", async (path) => {
    expect((await get(path)).status).toBe(404);
    expect(routeAgentRequest).not.toHaveBeenCalled();
  });

  it("404s a well-formed name that this Worker did not sign", async () => {
    const forged = NAME.slice(0, -1) + (NAME.endsWith("0") ? "1" : "0");
    expect((await get(`/agents/factory-agent/${forged}`)).status).toBe(404);
    const other = await signedName("198.51.100.1");
    const swapped = `${NAME.slice(0, 32)}-${other.slice(33, 45)}-${NAME.slice(46)}`;
    expect((await get(`/agents/factory-agent/${swapped}`)).status).toBe(404);
    expect(routeAgentRequest).not.toHaveBeenCalled();
  });

  it("fails closed for agent routes without SESSION_SECRET", async () => {
    const res = await get(
      `/agents/factory-agent/${NAME}`,
      undefined,
      env({ SESSION_SECRET: undefined }),
    );
    expect(res.status).toBe(404);
    expect(routeAgentRequest).not.toHaveBeenCalled();
  });

  it("passes a signed session, with a sub-path and a WebSocket upgrade, to the router", async () => {
    expect((await get(`/agents/factory-agent/${NAME}`)).status).toBe(200);
    await get(`/agents/factory-agent/${NAME}/get-messages`);
    const ws = new Request(
      `https://demo.undrd.app/agents/factory-agent/${NAME}`,
      {
        headers: { Upgrade: "websocket", Origin: ORIGIN },
      },
    );
    await server.fetch(ws, env());
    expect(routeAgentRequest).toHaveBeenCalledTimes(3);
    expect(routeAgentRequest.mock.calls[2][0]).toBe(ws);
  });

  it("answers /api/health", async () => {
    expect(await (await get("/api/health")).json()).toEqual({ ok: true });
  });
});

describe("origin allow-list", () => {
  const upgrade = (origin?: string) =>
    get(`/agents/factory-agent/${NAME}`, {
      headers: { Upgrade: "websocket", ...(origin ? { Origin: origin } : {}) },
    });

  it("rejects a WebSocket upgrade from a foreign or missing Origin", async () => {
    expect((await upgrade("https://evil.example")).status).toBe(403);
    expect((await upgrade()).status).toBe(403);
    expect(routeAgentRequest).not.toHaveBeenCalled();
  });
  it("accepts the site's origin and any localhost port", async () => {
    expect((await upgrade(ORIGIN)).status).toBe(200);
    expect((await upgrade("http://localhost:5173")).status).toBe(200);
  });
  it("does not ask a plain GET for an Origin", async () => {
    expect(
      (await get(`/agents/factory-agent/${NAME}/get-messages`)).status,
    ).toBe(200);
  });
  it("rejects a foreign or missing Origin on POST /api/session and /api/access", async () => {
    for (const path of ["/api/session", "/api/access"]) {
      expect(
        (await post(path, {}, { Origin: "https://evil.example" })).status,
      ).toBe(403);
      const none = await get(path, { method: "POST", body: "{}" });
      expect(none.status).toBe(403);
    }
    expect(newSession).not.toHaveBeenCalled();
  });
});

describe("security headers and errors", () => {
  it("are on every /api/* answer, errors included", async () => {
    for (const res of [
      await get("/api/health"),
      await get("/api/access-status"),
      await get("/api/access"),
      await post("/api/session", {}, { Origin: "https://evil.example" }),
    ]) {
      for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
        expect(res.headers.get(k)).toBe(v);
      }
    }
  });
  it("hides an agent's stack trace behind a generic 500", async () => {
    routeAgentRequest.mockResolvedValue(
      new Response("Error: boom\n    at FactoryAgent.onStart (agent.ts:1)", {
        status: 500,
      }),
    );
    const res = await get(`/agents/factory-agent/${NAME}/get-messages`);
    expect(res.status).toBe(500);
    expect(await res.text()).toBe("Internal error");
  });
});

describe("internal SDK headers", () => {
  it("are not forwarded to the agent router", async () => {
    await get(`/agents/factory-agent/${NAME}`, {
      headers: {
        "x-cf-agents-subagent-url": "https://evil/",
        "x-partykit-props": "{}",
      },
    });
    const forwarded = routeAgentRequest.mock.calls[0][0] as Request;
    expect(forwarded.headers.get("x-cf-agents-subagent-url")).toBeNull();
    expect(forwarded.headers.get("x-partykit-props")).toBeNull();
  });
});

describe("POST /api/session", () => {
  it("issues a signed name bound to the client network, counting it", async () => {
    const res = await post(
      "/api/session",
      {},
      { "CF-Connecting-IP": "203.0.113.9" },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const { session } = (await res.json()) as { session: string };
    const client = await clientHash(SECRET, "203.0.113.9");
    expect(await verifySession(SECRET, session)).toEqual({
      client,
      coarse: await clientHash(SECRET, "203.0.113.9"),
    });
    expect(newSession).toHaveBeenCalledWith(client, expect.any(String));
    expect(session).not.toContain("203.0.113.9");
  });
  it("keys IPv6 by /64 and by the wider /48", async () => {
    const ips = ["2001:db8:1:2::1", "2001:db8:1:3::1", "2001:db8:2:2::1"];
    for (const ip of ips)
      await post("/api/session", {}, { "CF-Connecting-IP": ip });
    const [a, b, c] = newSession.mock.calls;
    expect(a[0]).not.toBe(b[0]);
    expect(a[1]).toBe(b[1]);
    expect(a[1]).not.toBe(c[1]);
  });
  it("groups IPv6 by /64", async () => {
    await post("/api/session", {}, { "CF-Connecting-IP": "2001:db8:1:2::1" });
    await post(
      "/api/session",
      {},
      { "CF-Connecting-IP": "2001:db8:1:2:ffff::9" },
    );
    expect(newSession.mock.calls[0][0]).toBe(newSession.mock.calls[1][0]);
  });
  it("returns a stored name that still verifies, without counting", async () => {
    const res = await post("/api/session", { session: NAME });
    expect(await res.json()).toEqual({ session: NAME });
    expect(newSession).not.toHaveBeenCalled();
  });
  it("replaces a stored name that does not verify", async () => {
    const stale = "3f2b8a4e-5c1d-4e7a-9b6f-0a1b2c3d4e5f";
    const res = await post("/api/session", { session: stale });
    const { session } = (await res.json()) as { session: string };
    expect(session).not.toBe(stale);
    expect(await verifySession(SECRET, session)).not.toBeNull();
    expect(newSession).toHaveBeenCalledTimes(1);
  });
  it("answers 429 when the network's daily sessions are used", async () => {
    newSession.mockReturnValue({ ok: false, reason: "client" });
    const res = await post("/api/session", {});
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: "network_limit" });
  });
  it("says so apart when the demo's day cap is what refused", async () => {
    newSession.mockReturnValue({ ok: false, reason: "global" });
    const res = await post("/api/session", {});
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: "daily_limit" });
  });
  it("still hands back a stored name when the day's cap is used up", async () => {
    newSession.mockReturnValue({ ok: false, reason: "global" });
    expect(
      await (await post("/api/session", { session: NAME })).json(),
    ).toEqual({
      session: NAME,
    });
  });
  it("fails closed without SESSION_SECRET", async () => {
    const res = await post(
      "/api/session",
      {},
      {},
      env({ SESSION_SECRET: undefined }),
    );
    expect(res.status).toBe(503);
  });
  it("refuses a bad body and other methods", async () => {
    expect((await post("/api/session", "not json")).status).toBe(400);
    expect((await get("/api/session")).status).toBe(405);
  });
  it("needs the passcode cookie when the gate is on", async () => {
    const e = env({ DEMO_PASSCODE: "s3cret" });
    expect((await post("/api/session", {}, {}, e)).status).toBe(401);
    const token = await accessToken({
      DEMO_PASSCODE: "s3cret",
      SESSION_SECRET: SECRET,
    });
    const res = await post(
      "/api/session",
      {},
      { Cookie: `${ACCESS_COOKIE}=${token}` },
      e,
    );
    expect(res.status).toBe(200);
  });
});

describe("connect rate limit", () => {
  it("answers 429 when CONNECT_RATE refuses, keyed on the client network", async () => {
    const limit = vi.fn(async () => ({ success: false }));
    const res = await server.fetch(
      new Request(`https://demo.undrd.app/agents/factory-agent/${NAME}`, {
        headers: { "CF-Connecting-IP": "203.0.113.9" },
      }),
      env({ CONNECT_RATE: { limit } }),
    );
    expect(res.status).toBe(429);
    expect(limit).toHaveBeenCalledWith({ key: "203.0.113.9" });
    expect(routeAgentRequest).not.toHaveBeenCalled();
  });

  it("meters every /api route, IPv6 as its /64", async () => {
    const limit = vi.fn(async () => ({ success: true }));
    const e = env({ CONNECT_RATE: { limit } });
    const ip = { "CF-Connecting-IP": "2001:db8:1:2:dead:beef:0:1" };
    await get("/api/health", { headers: ip }, e);
    await get("/api/access-status", { headers: ip }, e);
    await get("/api/session", { headers: ip }, e);
    await get("/api/access", { headers: ip }, e);
    expect(limit.mock.calls.map((c) => (c as unknown[])[0])).toEqual([
      { key: "v6:2001:0db8:0001:0002" },
      { key: "v6:2001:0db8:0001:0002" },
      { key: "v6:2001:0db8:0001:0002" },
      { key: "access:v6:2001:0db8:0001:0002" },
    ]);
    expect(
      (
        await get(
          "/api/health",
          undefined,
          env({ CONNECT_RATE: { limit: async () => ({ success: false }) } }),
        )
      ).status,
    ).toBe(429);
  });

  it("fails open, with one warning, when the binding is missing or throws", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const request = () =>
      new Request(`https://demo.undrd.app/agents/factory-agent/${NAME}`);
    const missing = env({ CONNECT_RATE: undefined });
    expect((await server.fetch(request(), missing)).status).toBe(200);
    const throws = env({
      CONNECT_RATE: {
        limit: async () => {
          throw new Error("boom");
        },
      },
    });
    expect((await server.fetch(request(), throws)).status).toBe(200);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});

describe("passcode gate (criterion 13)", () => {
  const gated = () => env({ DEMO_PASSCODE: "s3cret" });

  it("is off when DEMO_PASSCODE is unset", async () => {
    expect(await (await get("/api/access-status")).json()).toEqual({
      required: false,
      granted: true,
    });
    expect((await get(`/agents/factory-agent/${NAME}`)).status).toBe(200);
  });

  it("gates /agents/* when set", async () => {
    const e = gated();
    const url = `https://demo.undrd.app/agents/factory-agent/${NAME}`;
    expect((await server.fetch(new Request(url), e)).status).toBe(401);
    const bad = new Request(url, {
      headers: { Cookie: `${ACCESS_COOKIE}=nope` },
    });
    expect((await server.fetch(bad, e)).status).toBe(401);
    const token = await accessToken({
      DEMO_PASSCODE: "s3cret",
      SESSION_SECRET: SECRET,
    });
    const good = new Request(url, {
      headers: { Cookie: `${ACCESS_COOKIE}=${token}` },
    });
    expect((await server.fetch(good, e)).status).toBe(200);
    expect(
      await (await get("/api/access-status", undefined, e)).json(),
    ).toEqual({ required: true, granted: false });
  });

  it("sets an expiring cookie for the right passcode and refuses a wrong one", async () => {
    const e = gated();
    const right = await post("/api/access", { passcode: "s3cret" }, {}, e);
    expect(right.status).toBe(204);
    expect(right.headers.get("Set-Cookie")).toMatch(
      /^__Host-cnc_access=\d{10}\.[0-9a-f]{64}; HttpOnly; Secure; SameSite=Strict; Path=\/; Max-Age=86400$/,
    );
    const wrong = await post("/api/access", { passcode: "guess" }, {}, e);
    expect(wrong.status).toBe(401);
    expect(wrong.headers.get("Set-Cookie")).toBeNull();
    expect((await post("/api/access", "not json", {}, e)).status).toBe(400);
  });

  it("cannot grant access without SESSION_SECRET", async () => {
    const e = env({ DEMO_PASSCODE: "s3cret", SESSION_SECRET: undefined });
    expect(
      (await post("/api/access", { passcode: "s3cret" }, {}, e)).status,
    ).toBe(503);
  });

  it("only takes POST", async () => {
    expect((await get("/api/access")).status).toBe(405);
  });
});

describe("exports (criterion 19)", () => {
  it("exports the agent, the budget and the workflow classes", async () => {
    const m = await import("../src/server");
    expect(Object.keys(m)).toEqual(
      expect.arrayContaining([
        "FactoryAgent",
        "DemoBudget",
        "ShiftReportWorkflow",
      ]),
    );
  });
});
