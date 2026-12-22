import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SECURITY_HEADERS } from "../src/security-headers";

describe("public/_headers", () => {
  it("gives static assets the same headers the Worker gives /api/*", () => {
    const lines = readFileSync("public/_headers", "utf8")
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    expect(lines[0]).toBe("/*");
    const given = Object.fromEntries(
      lines.slice(1).map((l) => {
        const i = l.indexOf(": ");
        return [l.slice(0, i), l.slice(i + 2)];
      }),
    );
    expect(given).toEqual(SECURITY_HEADERS);
  });
  it("has a CSP that blocks framing, plugins and foreign connections", () => {
    const csp = SECURITY_HEADERS["Content-Security-Policy"];
    for (const d of [
      "default-src 'self'",
      "frame-ancestors 'none'",
      "object-src 'none'",
      "connect-src 'self'",
      "img-src 'self' data:",
    ]) {
      expect(csp).toContain(d);
    }
  });
});

describe("CI workflow", () => {
  const ci = readFileSync(".github/workflows/ci.yml", "utf8");
  it("is read-only and does not keep the checkout token", () => {
    expect(ci).toMatch(/^permissions:\n {2}contents: read$/m);
    expect(ci).toContain("persist-credentials: false");
  });
  it("pins every action by full commit SHA", () => {
    const uses = [...ci.matchAll(/uses: (\S+)/g)].map((m) => m[1]);
    expect(uses.length).toBeGreaterThan(0);
    for (const u of uses) expect(u).toMatch(/^[\w./-]+@[0-9a-f]{40}$/);
  });
});
