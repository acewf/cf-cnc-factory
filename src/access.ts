// Optional passcode gate. With DEMO_PASSCODE unset nothing is gated.
//
// The cookie is `__Host-cnc_access=<exp>.<HMAC(SESSION_SECRET, version|exp)>`:
// it expires (exp, epoch seconds), differs per sign-in time, and carries a
// version derived from the passcode, so changing the passcode ends every
// cookie issued under the old one. Without SESSION_SECRET nobody gets in.

import { hmacHex, sha256Hex, timingSafeEqualStrings } from "./crypto";

export interface AccessEnv {
  DEMO_PASSCODE?: string;
  SESSION_SECRET?: string;
}

export const ACCESS_COOKIE = "__Host-cnc_access";
export const ACCESS_TTL_S = 86_400;

export function accessRequired(env: AccessEnv): boolean {
  return Boolean(env.DEMO_PASSCODE);
}

async function sign(env: AccessEnv, exp: string): Promise<string | null> {
  if (!env.DEMO_PASSCODE || !env.SESSION_SECRET) return null;
  const version = (await sha256Hex(env.DEMO_PASSCODE)).slice(0, 16);
  return hmacHex(env.SESSION_SECRET, `access|${version}|${exp}`);
}

/** `<exp>.<hex sig>`, valid for ACCESS_TTL_S; null when the gate cannot sign. */
export async function accessToken(
  env: AccessEnv,
  nowMs: number = Date.now(),
): Promise<string | null> {
  const exp = String(Math.floor(nowMs / 1000) + ACCESS_TTL_S);
  const sig = await sign(env, exp);
  return sig ? `${exp}.${sig}` : null;
}

/** Constant-time comparison over the SHA-256 digests. */
export async function checkPasscode(
  given: string,
  env: AccessEnv,
): Promise<boolean> {
  if (!env.DEMO_PASSCODE) return false;
  return timingSafeEqualStrings(
    await sha256Hex(given),
    await sha256Hex(env.DEMO_PASSCODE),
  );
}

export function cookieHeader(token: string): string {
  return `${ACCESS_COOKIE}=${token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${ACCESS_TTL_S}`;
}

/** Does a Cookie request header carry an unexpired, correctly signed token? */
export async function hasAccess(
  cookie: string | null,
  env: AccessEnv,
  nowMs: number = Date.now(),
): Promise<boolean> {
  if (!accessRequired(env)) return true;
  const match = (cookie ?? "")
    .split(";")
    .map((c) => c.trim())
    .find((c) => c.startsWith(`${ACCESS_COOKIE}=`));
  if (!match) return false;
  const token = match.slice(ACCESS_COOKIE.length + 1);
  const dot = token.indexOf(".");
  const exp = token.slice(0, dot);
  if (dot < 1 || !/^\d{1,12}$/.test(exp)) return false;
  const expected = await sign(env, exp);
  if (!expected) return false;
  // Both checks always run, so a bad signature and an old one take alike.
  const signed = timingSafeEqualStrings(token.slice(dot + 1), expected);
  return signed && Number(exp) * 1000 > nowMs;
}
