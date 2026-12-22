import { describe, expect, it } from "vitest";
import { REPLACED_REASON, wasReplaced } from "../src/client/socket";

describe("wasReplaced", () => {
  it("is true only for the server's replaced-by-a-newer-socket close", () => {
    expect(wasReplaced(1008, REPLACED_REASON)).toBe(true);
    expect(wasReplaced(1008, "Too many messages")).toBe(false);
    expect(wasReplaced(1000, REPLACED_REASON)).toBe(false);
    expect(wasReplaced(1006, "")).toBe(false);
  });
  it("matches the reason the agent sends", async () => {
    const src = (await import("node:fs")).readFileSync("src/agent.ts", "utf8");
    expect(src).toContain(`"${REPLACED_REASON}"`);
  });
});
