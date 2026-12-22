// Optional passcode gate. With DEMO_PASSCODE unset nothing is gated.

export interface AccessEnv {
  DEMO_PASSCODE?: string;
}

export const ACCESS_COOKIE = "cnc_access";
const MESSAGE = "cnc-access-v1";
const enc = new TextEncoder();

export function accessRequired(env: AccessEnv): boolean {
  return Boolean(env.DEMO_PASSCODE);
}

function hex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** Hex HMAC-SHA256 of a fixed message, keyed by the passcode. */
export async function accessToken(passcode: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(passcode),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return hex(await crypto.subtle.sign("HMAC", key, enc.encode(MESSAGE)));
}

function timingSafeEqual(a: ArrayBuffer, b: ArrayBuffer): boolean {
  const subtle = crypto.subtle as unknown as {
    timingSafeEqual?: (x: ArrayBuffer, y: ArrayBuffer) => boolean;
  };
  if (subtle.timingSafeEqual) return subtle.timingSafeEqual(a, b);
  const x = new Uint8Array(a);
  const y = new Uint8Array(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ (y[i] ?? 0);
  return diff === 0;
}

async function digest(s: string): Promise<ArrayBuffer> {
  return crypto.subtle.digest("SHA-256", enc.encode(s));
}

/** Constant-time comparison over the SHA-256 digests. */
export async function checkPasscode(
  given: string,
  env: AccessEnv,
): Promise<boolean> {
  if (!env.DEMO_PASSCODE) return false;
  return timingSafeEqual(await digest(given), await digest(env.DEMO_PASSCODE));
}

export function cookieHeader(token: string): string {
  return `${ACCESS_COOKIE}=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=2592000`;
}

/** Does a Cookie request header carry a valid access token? */
export async function hasAccess(
  cookie: string | null,
  env: AccessEnv,
): Promise<boolean> {
  if (!accessRequired(env)) return true;
  const match = (cookie ?? "")
    .split(";")
    .map((c) => c.trim())
    .find((c) => c.startsWith(`${ACCESS_COOKIE}=`));
  if (!match) return false;
  const given = match.slice(ACCESS_COOKIE.length + 1);
  const expected = await accessToken(env.DEMO_PASSCODE!);
  return timingSafeEqual(await digest(given), await digest(expected));
}
