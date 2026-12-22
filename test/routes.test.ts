import { describe, expect, it } from "vitest";
import { classifyRequest } from "../src/routes";

const id = "3f2b8c1e-9d4a-4e7b-8a1c-5d6e7f8a9b0c";
const kind = (path: string) =>
  classifyRequest(`https://demo.undrd.app${path}`).kind;

describe("classifyRequest", () => {
  it("routes the api paths", () => {
    expect(kind("/api/health")).toBe("health");
    expect(kind("/api/access-status")).toBe("access-status");
    expect(kind("/api/access")).toBe("access");
    expect(kind("/api/other")).toBe("reject");
  });
  it("accepts only factory-agent with a v4 uuid", () => {
    expect(kind(`/agents/factory-agent/${id}`)).toBe("agent");
    expect(kind(`/agents/factory-agent/${id}/get-messages`)).toBe("agent");
    expect(kind(`/agents/factory-agent/${id}/`)).toBe("agent");
  });
  it("rejects a sub-agent path", () => {
    expect(kind(`/agents/factory-agent/${id}/sub/other-agent/x`)).toBe(
      "reject",
    );
    expect(kind(`/agents/factory-agent/${id}/sub`)).toBe("reject");
    expect(kind(`/agents/factory-agent/${id}/submit`)).toBe("agent");
  });
  it("rejects everything else under /agents", () => {
    expect(kind("/agents/factory-agent/default")).toBe("reject");
    expect(kind("/agents/demo-budget/global")).toBe("reject");
    expect(kind(`/agents/demo-budget/${id}`)).toBe("reject");
    expect(kind("/agents/factory-agent")).toBe("reject");
    expect(
      kind(`/agents/factory-agent/${id.replace("-4e7b-", "-1e7b-")}`),
    ).toBe("reject");
    expect(kind(`/agents/factory-agent/${id.toUpperCase()}`)).toBe("reject");
    expect(kind(`/agents/factory-agent/${id}x`)).toBe("reject");
    expect(kind("/agents/")).toBe("reject");
  });
});
