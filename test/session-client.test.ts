import { describe, expect, it, vi } from "vitest";
import { obtainSession, SESSION_KEY } from "../src/client/session";

function store(initial?: string) {
  const m = new Map<string, string>(initial ? [[SESSION_KEY, initial]] : []);
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    m,
  };
}
const answer = (status: number, body: unknown = {}) =>
  vi.fn(
    async () => new Response(JSON.stringify(body), { status }),
  ) as unknown as typeof fetch;

describe("obtainSession", () => {
  it("sends the stored name, and stores what comes back", async () => {
    const s = store("old");
    const f = answer(200, { session: "new" });
    expect(await obtainSession(f, s)).toBe("new");
    expect(
      JSON.parse(
        (f as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1].body,
      ),
    ).toEqual({ session: "old" });
    expect(s.m.get(SESSION_KEY)).toBe("new");
  });
  it("asks for a new one with nothing stored, and on reset", async () => {
    const f = answer(200, { session: "n" });
    await obtainSession(f, store());
    await obtainSession(f, store("old"), true);
    for (const call of (f as unknown as ReturnType<typeof vi.fn>).mock.calls) {
      expect(JSON.parse(call[1].body)).toEqual({});
    }
  });
  it("throws a readable error when none is issued", async () => {
    await expect(
      obtainSession(answer(429, { error: "network_limit" }), store()),
    ).rejects.toThrow(/Too many/);
    await expect(
      obtainSession(answer(429, { error: "daily_limit" }), store()),
    ).rejects.toThrow(/issued its sessions for today.*00:00 UTC/);
    await expect(obtainSession(answer(503), store())).rejects.toThrow(
      /Could not/,
    );
    await expect(obtainSession(answer(200, {}), store())).rejects.toThrow(
      /Could not/,
    );
  });
});
