import { describe, expect, it } from "vitest";
import {
  clientHash,
  clientOfName,
  mintSession,
  verifySession,
} from "../src/session-token";

const S = "secret-a";

describe("session names", () => {
  it("are lower-case hex, <id>-<client>-<sig>, and verify", async () => {
    const client = await clientHash(S, "203.0.113.9");
    const name = await mintSession(S, client);
    expect(name).toMatch(/^[0-9a-f]{32}-[0-9a-f]{12}-[0-9a-f]{32}$/);
    expect(await verifySession(S, name)).toEqual({ client });
    expect(clientOfName(name)).toBe(client);
  });
  it("differ per session, and a minted id is honoured", async () => {
    const c = "aabbccddeeff";
    expect(await mintSession(S, c)).not.toBe(await mintSession(S, c));
    expect(await mintSession(S, c, "0".repeat(32))).toBe(
      await mintSession(S, c, "0".repeat(32)),
    );
  });
  it("do not verify under another secret, or after any edit", async () => {
    const name = await mintSession(S, "aabbccddeeff");
    expect(await verifySession("secret-b", name)).toBeNull();
    const [id, client, sig] = name.split("-");
    expect(
      await verifySession(S, `${id}-${client}-${"0".repeat(32)}`),
    ).toBeNull();
    expect(await verifySession(S, `${id}-ffffffffffff-${sig}`)).toBeNull();
    expect(
      await verifySession(S, `${"1".repeat(32)}-${client}-${sig}`),
    ).toBeNull();
    expect(await verifySession(S, name.toUpperCase())).toBeNull();
    expect(await verifySession(S, name + "0")).toBeNull();
    expect(
      await verifySession(S, "3f2b8a4e-5c1d-4e7a-9b6f-0a1b2c3d4e5f"),
    ).toBeNull();
    expect(await verifySession(S, "")).toBeNull();
  });
  it("carry a keyed hash, never the address", async () => {
    const a = await clientHash(S, "203.0.113.9");
    expect(a).toMatch(/^[0-9a-f]{12}$/);
    expect(await clientHash(S, "203.0.113.9")).toBe(a);
    expect(await clientHash("secret-b", "203.0.113.9")).not.toBe(a);
    expect(await clientHash(S, "203.0.113.10")).not.toBe(a);
  });
  it("clientOfName is null for a name of the wrong shape", () => {
    expect(clientOfName("session-1")).toBeNull();
  });
});
