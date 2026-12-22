import { describe, expect, it } from "vitest";
import {
  accessRequired,
  accessToken,
  checkPasscode,
  cookieHeader,
  hasAccess,
} from "../src/access";

describe("access", () => {
  it("is off without a passcode", async () => {
    expect(accessRequired({})).toBe(false);
    expect(accessRequired({ DEMO_PASSCODE: "" })).toBe(false);
    expect(await hasAccess(null, {})).toBe(true);
    expect(await checkPasscode("x", {})).toBe(false);
  });
  it("derives a stable hex token from the passcode", async () => {
    const t = await accessToken("secret");
    expect(t).toMatch(/^[0-9a-f]{64}$/);
    expect(await accessToken("secret")).toBe(t);
    expect(await accessToken("other")).not.toBe(t);
  });
  it("compares passcodes", async () => {
    const env = { DEMO_PASSCODE: "secret" };
    expect(await checkPasscode("secret", env)).toBe(true);
    expect(await checkPasscode("secreT", env)).toBe(false);
    expect(await checkPasscode("", env)).toBe(false);
  });
  it("sets the cookie and reads it back", async () => {
    const env = { DEMO_PASSCODE: "secret" };
    const token = await accessToken("secret");
    expect(cookieHeader(token)).toBe(
      `cnc_access=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=2592000`,
    );
    expect(await hasAccess(`a=b; cnc_access=${token}`, env)).toBe(true);
    expect(await hasAccess("cnc_access=nope", env)).toBe(false);
    expect(await hasAccess(null, env)).toBe(false);
  });
});
