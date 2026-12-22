// The daily budget's decision, pure so it is tested without the Durable Object.
// src/budget.ts (P2) stores one row per UTC date and calls these.

export interface BudgetRow {
  n: number;
  exhausted: boolean;
}

export interface BudgetDecision {
  ok: boolean;
  used: number;
  limit: number;
  next: BudgetRow;
}

/** One unit is one chat turn or one report narrative; `n` grows only when ok. */
export function decide(row: BudgetRow | null, limit: number): BudgetDecision {
  const cur = row ?? { n: 0, exhausted: false };
  const ok = !cur.exhausted && cur.n < limit;
  const next = { n: ok ? cur.n + 1 : cur.n, exhausted: cur.exhausted };
  return { ok, used: next.n, limit, next };
}

export function exhaust(row: BudgetRow | null): BudgetRow {
  return { n: row?.n ?? 0, exhausted: true };
}

/** One unit of a per-client daily counter (new sessions or AI turns). */
export function decideCount(
  n: number,
  limit: number,
): { ok: boolean; used: number; limit: number } {
  const ok = n < limit;
  return { ok, used: ok ? n + 1 : n, limit };
}

export interface TakeDecision {
  ok: boolean;
  /** Why a refused take was refused: the whole day's cap, or this client's share. */
  reason?: "global" | "client";
  used: number;
  limit: number;
  nextGlobal: BudgetRow;
  nextClient: number;
  nextCoarse: number;
}

/** A chat turn or report narrative needs room in the day's cap AND in the
 *  client's share AND in its wider network's share (an IPv6 /48; pass the
 *  same limit-free `Infinity` for an address with no wider network); nothing
 *  is counted unless all allow it. */
export function decideTake(
  global: BudgetRow | null,
  clientN: number,
  limit: number,
  clientLimit: number,
  coarseN = 0,
  coarseLimit = Infinity,
): TakeDecision {
  const g = decide(global, limit);
  const refused = (reason: "global" | "client"): TakeDecision => ({
    ok: false,
    reason,
    used: global?.n ?? g.used,
    limit,
    nextGlobal:
      reason === "global" ? g.next : (global ?? { n: 0, exhausted: false }),
    nextClient: clientN,
    nextCoarse: coarseN,
  });
  if (!g.ok) return refused("global");
  const c = decideCount(clientN, clientLimit);
  const w = decideCount(coarseN, coarseLimit);
  if (!c.ok || !w.ok) return refused("client");
  return {
    ok: true,
    used: g.used,
    limit,
    nextGlobal: g.next,
    nextClient: c.used,
    nextCoarse: w.used,
  };
}

export interface SessionDecision {
  ok: boolean;
  reason?: "global" | "client";
  nextGlobal: number;
  nextClient: number;
  nextCoarse: number;
}

/** A new session needs room in the day's issue cap, the client's and the
 *  wider network's; nothing is counted unless all allow it. */
export function decideSession(
  globalN: number,
  clientN: number,
  coarseN: number,
  limits: { global: number; client: number; coarse: number },
): SessionDecision {
  const g = decideCount(globalN, limits.global);
  const c = decideCount(clientN, limits.client);
  const w = decideCount(coarseN, limits.coarse);
  if (g.ok && c.ok && w.ok) {
    return {
      ok: true,
      nextGlobal: g.used,
      nextClient: c.used,
      nextCoarse: w.used,
    };
  }
  return {
    ok: false,
    reason: g.ok ? "client" : "global",
    nextGlobal: globalN,
    nextClient: clientN,
    nextCoarse: coarseN,
  };
}
