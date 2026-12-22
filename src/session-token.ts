// Server-issued session ids. A name is `<id>-<client>-<sig>`, all lower-case
// hex: `id` is 128 random bits, `client` a keyed hash of the network the
// session was issued to (the per-client key of the daily AI share, so no
// address is ever stored or sent), `sig` an HMAC over both under
// SESSION_SECRET. The Worker verifies a name without any state, and the
// agent reads `client` back out of its own name.

import { hmacHex, timingSafeEqualStrings } from "./crypto";

const NAME = /^([0-9a-f]{32})-([0-9a-f]{12})-([0-9a-f]{32})$/;
/** The shape only: what a /agents/factory-agent/<name> path may hold. */
export const SESSION_NAME_PATTERN = "[0-9a-f]{32}-[0-9a-f]{12}-[0-9a-f]{32}";

/** 48 bits of HMAC(secret, "client|" + network): a stable pseudonym. */
export async function clientHash(
  secret: string,
  network: string,
): Promise<string> {
  return (await hmacHex(secret, `client|${network}`)).slice(0, 12);
}

async function signature(
  secret: string,
  id: string,
  client: string,
): Promise<string> {
  return (await hmacHex(secret, `session|${id}|${client}`)).slice(0, 32);
}

export async function mintSession(
  secret: string,
  client: string,
  id: string = crypto.randomUUID().replaceAll("-", ""),
): Promise<string> {
  return `${id}-${client}-${await signature(secret, id, client)}`;
}

/** The client hash of a name that was signed with `secret`, else null. */
export async function verifySession(
  secret: string,
  name: string,
): Promise<{ client: string } | null> {
  const m = NAME.exec(name);
  if (!m) return null;
  const expected = await signature(secret, m[1], m[2]);
  return timingSafeEqualStrings(expected, m[3]) ? { client: m[2] } : null;
}

/** The client hash inside a name, read without checking the signature (the
 *  Worker already did, before the request reached the agent). */
export function clientOfName(name: string): string | null {
  return NAME.exec(name)?.[2] ?? null;
}
