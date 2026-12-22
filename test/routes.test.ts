import { describe, expect, it } from "vitest";
import { classifyRequest, withoutInternalHeaders } from "../src/routes";

const id = `${"3f2b8c1e9d4a4e7b8a1c5d6e7f8a9b0c"}-aabbccddeeff-112233445566-20000-${"0123456789abcdef0123456789abcdef"}`;
const kind = (path: string) =>
  classifyRequest(`https://demo.undrd.app${path}`).kind;

describe("classifyRequest", () => {
  it("routes the api paths", () => {
    expect(kind("/api/health")).toBe("health");
    expect(kind("/api/access-status")).toBe("access-status");
    expect(kind("/api/access")).toBe("access");
    expect(kind("/api/session")).toBe("session");
    expect(kind("/api/other")).toBe("reject");
  });
  it("accepts only factory-agent with a session-shaped name", () => {
    expect(kind(`/agents/factory-agent/${id}`)).toBe("agent");
    expect(kind(`/agents/factory-agent/${id}/get-messages`)).toBe("agent");
    expect(kind(`/agents/factory-agent/${id}/`)).toBe("agent");
    expect(classifyRequest(`https://x/agents/factory-agent/${id}/a`).name).toBe(
      id,
    );
  });
  it("rejects a sub-agent path", () => {
    expect(kind(`/agents/factory-agent/${id}/sub/other-agent/x`)).toBe(
      "reject",
    );
    expect(kind(`/agents/factory-agent/${id}/sub`)).toBe("reject");
    expect(kind(`/agents/factory-agent/${id}/submit`)).toBe("agent");
  });
  it("rejects everything else under /agents, a bare UUID included", () => {
    expect(kind("/agents/factory-agent/default")).toBe("reject");
    expect(kind("/agents/demo-budget/global")).toBe("reject");
    expect(kind(`/agents/demo-budget/${id}`)).toBe("reject");
    expect(kind("/agents/factory-agent")).toBe("reject");
    expect(
      kind("/agents/factory-agent/3f2b8c1e-9d4a-4e7b-8a1c-5d6e7f8a9b0c"),
    ).toBe("reject");
    expect(kind(`/agents/factory-agent/${id.toUpperCase()}`)).toBe("reject");
    expect(kind(`/agents/factory-agent/${id}x`)).toBe("reject");
    expect(kind("/agents/")).toBe("reject");
  });
});

describe("withoutInternalHeaders", () => {
  it("removes x-cf-agents-* and x-partykit-* and keeps the rest", () => {
    const req = new Request("https://demo.undrd.app/agents/x", {
      headers: {
        "X-CF-Agents-SubAgent-Url": "https://evil/",
        "x-partykit-props": "{}",
        "x-partykit-room": "r",
        Origin: "https://demo.undrd.app",
        Upgrade: "websocket",
      },
    });
    const out = withoutInternalHeaders(req);
    expect([...out.headers.keys()].sort()).toEqual(["origin", "upgrade"]);
    expect(out.url).toBe(req.url);
  });
  it("returns the same request when there is nothing to remove", () => {
    const req = new Request("https://demo.undrd.app/agents/x");
    expect(withoutInternalHeaders(req)).toBe(req);
  });
});
