import { describe, expect, it } from "vitest";
import {
  ACCESS_COOKIE,
  accessRequired,
  accessToken,
  checkPasscode,
  cookieHeader,
  hasAccess,
} from "../src/access";

const env = { DEMO_PASSCODE: "secret", SESSION_SECRET: "k" };
const NOW = 1_800_000_000_000;

describe("access", () => {
  it("is off without a passcode", async () => {
    expect(accessRequired({})).toBe(false);
    expect(accessRequired({ DEMO_PASSCODE: "" })).toBe(false);
    expect(await hasAccess(null, {})).toBe(true);
    expect(await checkPasscode("x", {})).toBe(false);
  });
  it("compares passcodes", async () => {
    expect(await checkPasscode("secret", env)).toBe(true);
    expect(await checkPasscode("secreT", env)).toBe(false);
    expect(await checkPasscode("", env)).toBe(false);
  });
  it("issues <exp>.<sig>, a day long, differing per expiry", async () => {
    const t = (await accessToken(env, NOW))!;
    expect(t).toMatch(/^1800086400\.[0-9a-f]{64}$/);
    expect(await accessToken(env, NOW)).toBe(t);
    expect(await accessToken(env, NOW + 2000)).not.toBe(t);
  });
  it("cannot sign without the session secret", async () => {
    expect(await accessToken({ DEMO_PASSCODE: "secret" }, NOW)).toBeNull();
    expect(await hasAccess("x=1", { DEMO_PASSCODE: "secret" })).toBe(false);
  });
  it("sets a __Host- cookie that is strict and a day long", async () => {
    expect(cookieHeader("t")).toBe(
      "__Host-cnc_access=t; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=86400",
    );
  });
  it("reads a good cookie back, until it expires", async () => {
    const token = (await accessToken(env, NOW))!;
    const cookie = `a=b; ${ACCESS_COOKIE}=${token}`;
    expect(await hasAccess(cookie, env, NOW + 1000)).toBe(true);
    expect(await hasAccess(cookie, env, NOW + 86_399_000)).toBe(true);
    expect(await hasAccess(cookie, env, NOW + 86_401_000)).toBe(false);
  });
  it("refuses a forged, edited or missing cookie", async () => {
    const [exp, sig] = (await accessToken(env, NOW))!.split(".");
    const at = (c: string) => hasAccess(c, env, NOW);
    expect(await at(`${ACCESS_COOKIE}=nope`)).toBe(false);
    expect(await at(`${ACCESS_COOKIE}=${exp}.${"0".repeat(64)}`)).toBe(false);
    // A later expiry under the old signature.
    expect(await at(`${ACCESS_COOKIE}=${Number(exp) + 9999}.${sig}`)).toBe(
      false,
    );
    expect(await at(`${ACCESS_COOKIE}=.${sig}`)).toBe(false);
    expect(await at("cnc_access=" + exp + "." + sig)).toBe(false);
    expect(await hasAccess(null, env, NOW)).toBe(false);
  });
  it("a changed passcode or secret ends the old cookies", async () => {
    const token = (await accessToken(env, NOW))!;
    const cookie = `${ACCESS_COOKIE}=${token}`;
    expect(
      await hasAccess(cookie, { ...env, DEMO_PASSCODE: "rotated" }, NOW),
    ).toBe(false);
    expect(await hasAccess(cookie, { ...env, SESSION_SECRET: "k2" }, NOW)).toBe(
      false,
    );
  });
});
