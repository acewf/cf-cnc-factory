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
}

/** A chat turn or report narrative needs room in the day's cap AND in the
 *  client's share; nothing is counted unless both allow it. */
export function decideTake(
  global: BudgetRow | null,
  clientN: number,
  limit: number,
  clientLimit: number,
): TakeDecision {
  const g = decide(global, limit);
  if (!g.ok) {
    return {
      ok: false,
      reason: "global",
      used: g.used,
      limit,
      nextGlobal: g.next,
      nextClient: clientN,
    };
  }
  const c = decideCount(clientN, clientLimit);
  if (!c.ok) {
    return {
      ok: false,
      reason: "client",
      used: global?.n ?? 0,
      limit,
      nextGlobal: global ?? { n: 0, exhausted: false },
      nextClient: clientN,
    };
  }
  return {
    ok: true,
    used: g.used,
    limit,
    nextGlobal: g.next,
    nextClient: c.used,
  };
}
