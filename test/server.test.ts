import { beforeEach, describe, expect, it, vi } from "vitest";

const routeAgentRequest = vi.hoisted(() => vi.fn());
vi.mock("agents", () => ({ routeAgentRequest }));
vi.mock("../src/agent", () => ({ FactoryAgent: class {} }));
vi.mock("../src/budget", () => ({ DemoBudget: class {} }));
vi.mock("../src/workflow", () => ({ ShiftReportWorkflow: class {} }));

import server from "../src/server";
import { accessToken } from "../src/access";
import { resetWarnings } from "../src/guards";

const UUID = "3f2b8a4e-5c1d-4e7a-9b6f-0a1b2c3d4e5f";
const ok = { limit: async () => ({ success: true }) };

function env(extra: Record<string, unknown> = {}) {
  return { CHAT_RATE: ok, CONNECT_RATE: ok, ...extra } as unknown as Env;
}
const get = (path: string, init?: RequestInit) =>
  server.fetch(new Request(`https://demo.undrd.app${path}`, init), env());

beforeEach(() => {
  routeAgentRequest.mockReset();
  routeAgentRequest.mockResolvedValue(new Response("agent"));
  resetWarnings();
});

describe("routing (criterion 11)", () => {
  it.each([
    "/agents/factory-agent/default",
    "/agents/demo-budget/global",
    "/agents/factory-agent",
    "/agents/factory-agent/not-a-uuid",
    "/agents/other/" + UUID,
    "/agents/",
    "/nope",
  ])("404s %s without reaching the agent router", async (path) => {
    expect((await get(path)).status).toBe(404);
    expect(routeAgentRequest).not.toHaveBeenCalled();
  });

  it("passes a v4 UUID session, with a sub-path and a WebSocket upgrade, to the router", async () => {
    expect((await get(`/agents/factory-agent/${UUID}`)).status).toBe(200);
    await get(`/agents/factory-agent/${UUID}/get-messages`);
    const ws = new Request(
      `https://demo.undrd.app/agents/factory-agent/${UUID}`,
      {
        headers: { Upgrade: "websocket" },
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

describe("connect rate limit", () => {
  it("answers 429 when CONNECT_RATE refuses, keyed on the client address", async () => {
    const limit = vi.fn(async () => ({ success: false }));
    const res = await server.fetch(
      new Request(`https://demo.undrd.app/agents/factory-agent/${UUID}`, {
        headers: { "CF-Connecting-IP": "203.0.113.9" },
      }),
      env({ CONNECT_RATE: { limit } }),
    );
    expect(res.status).toBe(429);
    expect(limit).toHaveBeenCalledWith({ key: "203.0.113.9" });
    expect(routeAgentRequest).not.toHaveBeenCalled();
  });

  it("fails open, with one warning, when the binding is missing or throws", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const request = () =>
      new Request(`https://demo.undrd.app/agents/factory-agent/${UUID}`);
    const missing = { CHAT_RATE: ok } as unknown as Env;
    expect((await server.fetch(request(), missing)).status).toBe(200);
    const throws = {
      CONNECT_RATE: {
        limit: async () => {
          throw new Error("boom");
        },
      },
    } as unknown as Env;
    expect((await server.fetch(request(), throws)).status).toBe(200);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});

describe("passcode gate (criterion 13)", () => {
  const post = (body: string, e: Env) =>
    server.fetch(
      new Request("https://demo.undrd.app/api/access", {
        method: "POST",
        body,
      }),
      e,
    );

  it("is off when DEMO_PASSCODE is unset", async () => {
    expect(await (await get("/api/access-status")).json()).toEqual({
      required: false,
      granted: true,
    });
    expect((await get(`/agents/factory-agent/${UUID}`)).status).toBe(200);
  });

  it("gates /agents/* when set", async () => {
    const e = env({ DEMO_PASSCODE: "s3cret" });
    const url = `https://demo.undrd.app/agents/factory-agent/${UUID}`;
    expect((await server.fetch(new Request(url), e)).status).toBe(401);
    const bad = new Request(url, { headers: { Cookie: "cnc_access=nope" } });
    expect((await server.fetch(bad, e)).status).toBe(401);
    const token = await accessToken("s3cret");
    const good = new Request(url, {
      headers: { Cookie: `cnc_access=${token}` },
    });
    expect((await server.fetch(good, e)).status).toBe(200);
    expect(
      await (
        await server.fetch(
          new Request("https://demo.undrd.app/api/access-status"),
          e,
        )
      ).json(),
    ).toEqual({ required: true, granted: false });
  });

  it("sets the cookie for the right passcode and refuses a wrong one", async () => {
    const e = env({ DEMO_PASSCODE: "s3cret" });
    const right = await post(JSON.stringify({ passcode: "s3cret" }), e);
    expect(right.status).toBe(204);
    expect(right.headers.get("Set-Cookie")).toBe(
      `cnc_access=${await accessToken("s3cret")}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=2592000`,
    );
    const wrong = await post(JSON.stringify({ passcode: "guess" }), e);
    expect(wrong.status).toBe(401);
    expect(wrong.headers.get("Set-Cookie")).toBeNull();
    expect((await post("not json", e)).status).toBe(400);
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
