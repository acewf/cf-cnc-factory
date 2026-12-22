import { describe, expect, it } from "vitest";
import { staticReply } from "../src/reply";

describe("staticReply", () => {
  it("streams the fixed text as a UI message", async () => {
    const res = staticReply("Allowance used up.");
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const body = await res.text();
    expect(body).toContain('"type":"text-start"');
    expect(body).toContain('"delta":"Allowance used up."');
    expect(body).toContain('"type":"text-end"');
  });
});
