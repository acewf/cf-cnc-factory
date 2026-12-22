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
