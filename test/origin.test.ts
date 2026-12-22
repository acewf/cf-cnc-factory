import { describe, expect, it } from "vitest";
import { originAllowed } from "../src/origin";

const list = "https://demo.undrd.app, http://localhost:*";

describe("originAllowed", () => {
  it("matches an exact origin", () => {
    expect(originAllowed("https://demo.undrd.app", list)).toBe(true);
    expect(originAllowed("https://demo.undrd.app:8443", list)).toBe(false);
    expect(originAllowed("http://demo.undrd.app", list)).toBe(false);
    expect(originAllowed("https://demo.undrd.app.evil.example", list)).toBe(
      false,
    );
    expect(originAllowed("https://evil.example", list)).toBe(false);
  });
  it("lets `:*` stand for any port, and only a port", () => {
    expect(originAllowed("http://localhost:5173", list)).toBe(true);
    expect(originAllowed("http://localhost", list)).toBe(true);
    expect(originAllowed("http://localhost:5173.evil.example", list)).toBe(
      false,
    );
    expect(originAllowed("http://localhost.evil.example:80", list)).toBe(false);
    expect(originAllowed("https://localhost:5173", list)).toBe(false);
  });
  it("rejects a missing origin and an empty list", () => {
    expect(originAllowed(null, list)).toBe(false);
    expect(originAllowed("", list)).toBe(false);
    expect(originAllowed("https://demo.undrd.app", undefined)).toBe(false);
    expect(originAllowed("https://demo.undrd.app", "")).toBe(false);
  });
});
