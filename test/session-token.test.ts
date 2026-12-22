import { describe, expect, it } from "vitest";
import {
  clientHash,
  clientsOfName,
  mintSession,
  verifySession,
} from "../src/session-token";

const S = "secret-a";
const NOW = 20_000 * 86_400_000 + 3_600_000;
const day = (n: number) => NOW + n * 86_400_000;

describe("session names", () => {
  it("are <id>-<client>-<coarse>-<day>-<sig>, lower-case, and verify", async () => {
    const client = await clientHash(S, "203.0.113.9");
    const coarse = await clientHash(S, "v6/48:2001:0db8:0001");
    const name = await mintSession(S, client, coarse, NOW);
    expect(name).toMatch(
      /^[0-9a-f]{32}-[0-9a-f]{12}-[0-9a-f]{12}-20000-[0-9a-f]{32}$/,
    );
    expect(await verifySession(S, name, NOW)).toEqual({ client, coarse });
    expect(clientsOfName(name)).toEqual({ client, coarse });
  });
  it("differ per session, and a minted id is honoured", async () => {
    const c = "aabbccddeeff";
    expect(await mintSession(S, c, c, NOW)).not.toBe(
      await mintSession(S, c, c, NOW),
    );
    const id = "0".repeat(32);
    expect(await mintSession(S, c, c, NOW, id)).toBe(
      await mintSession(S, c, c, NOW, id),
    );
  });
  it("do not verify under another secret, or after any edit", async () => {
    const name = await mintSession(S, "aabbccddeeff", "112233445566", NOW);
    expect(await verifySession("secret-b", name, NOW)).toBeNull();
    const [id, client, coarse, d, sig] = name.split("-");
    const v = (n: string) => verifySession(S, n, NOW);
    expect(
      await v(`${id}-${client}-${coarse}-${d}-${"0".repeat(32)}`),
    ).toBeNull();
    expect(await v(`${id}-ffffffffffff-${coarse}-${d}-${sig}`)).toBeNull();
    expect(await v(`${id}-${client}-ffffffffffff-${d}-${sig}`)).toBeNull();
    expect(await v(`${id}-${client}-${coarse}-20001-${sig}`)).toBeNull();
    expect(
      await v(`${"1".repeat(32)}-${client}-${coarse}-${d}-${sig}`),
    ).toBeNull();
    expect(await v(name.toUpperCase())).toBeNull();
    expect(await v(name + "0")).toBeNull();
    expect(await v("3f2b8a4e-5c1d-4e7a-9b6f-0a1b2c3d4e5f")).toBeNull();
    expect(await v("")).toBeNull();
  });
  it("expire after 7 days, and are not from the future", async () => {
    const name = await mintSession(S, "aabbccddeeff", "aabbccddeeff", NOW);
    expect(await verifySession(S, name, day(7))).not.toBeNull();
    expect(await verifySession(S, name, day(8))).toBeNull();
    expect(await verifySession(S, name, day(-1))).not.toBeNull();
    expect(await verifySession(S, name, day(-2))).toBeNull();
  });
  it("carry a keyed hash, never the address", async () => {
    const a = await clientHash(S, "203.0.113.9");
    expect(a).toMatch(/^[0-9a-f]{12}$/);
    expect(await clientHash(S, "203.0.113.9")).toBe(a);
    expect(await clientHash("secret-b", "203.0.113.9")).not.toBe(a);
    expect(await clientHash(S, "203.0.113.10")).not.toBe(a);
  });
  it("clientsOfName is null for a name of the wrong shape", () => {
    expect(clientsOfName("session-1")).toBeNull();
  });
});
