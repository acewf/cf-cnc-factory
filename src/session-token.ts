// Server-issued session ids. A name is `<id>-<client>-<coarse>-<day>-<sig>`:
// `id` is 128 random bits, `client` and `coarse` keyed hashes of the network
// (IPv6 /64, and /48 for IPv6; the same for IPv4) the session was issued to
// (the keys of the per-client daily shares, so no address is ever stored or
// sent), `day` the UTC day number of issue, and `sig` an HMAC over all of it
// under SESSION_SECRET. The Worker verifies a name without any state and
// refuses one older than MAX_AGE_DAYS; the agent reads the hashes back out
// of its own name.

import { hmacHex, timingSafeEqualStrings } from "./crypto";

const NAME =
  /^([0-9a-f]{32})-([0-9a-f]{12})-([0-9a-f]{12})-([0-9]{5})-([0-9a-f]{32})$/;
/** The shape only: what a /agents/factory-agent/<name> path may hold. */
export const SESSION_NAME_PATTERN =
  "[0-9a-f]{32}-[0-9a-f]{12}-[0-9a-f]{12}-[0-9]{5}-[0-9a-f]{32}";
/** As long as an idle session lives (IDLE_DAYS in agent.ts). */
export const MAX_AGE_DAYS = 2;

const dayOf = (nowMs: number) =>
  String(Math.floor(nowMs / 86_400_000)).padStart(5, "0");

/** 48 bits of HMAC(secret, "client|" + network): a stable pseudonym. */
export async function clientHash(
  secret: string,
  network: string,
): Promise<string> {
  return (await hmacHex(secret, `client|${network}`)).slice(0, 12);
}

async function signature(secret: string, fields: string[]): Promise<string> {
  return (await hmacHex(secret, `session|${fields.join("|")}`)).slice(0, 32);
}

export async function mintSession(
  secret: string,
  client: string,
  coarse: string = client,
  nowMs: number = Date.now(),
  id: string = crypto.randomUUID().replaceAll("-", ""),
): Promise<string> {
  const day = dayOf(nowMs);
  const sig = await signature(secret, [id, client, coarse, day]);
  return `${id}-${client}-${coarse}-${day}-${sig}`;
}

/** The hashes of a name that was signed with `secret` and is not too old. */
export async function verifySession(
  secret: string,
  name: string,
  nowMs: number = Date.now(),
): Promise<{ client: string; coarse: string } | null> {
  const m = NAME.exec(name);
  if (!m) return null;
  const expected = await signature(secret, [m[1], m[2], m[3], m[4]]);
  if (!timingSafeEqualStrings(expected, m[5])) return null;
  const age = Number(dayOf(nowMs)) - Number(m[4]);
  if (age > MAX_AGE_DAYS || age < -1) return null;
  return { client: m[2], coarse: m[3] };
}

/** The hashes inside a name, read without checking the signature (the Worker
 *  already did, before the request reached the agent). */
export function clientsOfName(
  name: string,
): { client: string; coarse: string } | null {
  const m = NAME.exec(name);
  return m ? { client: m[2], coarse: m[3] } : null;
}
