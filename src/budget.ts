// The demo's daily AI allowance: one SQLite row per UTC date. One unit is one
// chat turn or one report narrative. The decision itself is pure
// (budget-logic.ts) so it is tested without the Durable Object.

import { DurableObject } from "cloudflare:workers";
import { decide, exhaust, type BudgetRow } from "./budget-logic";
import { DAILY_CHAT_TURNS_DEFAULT, numberVar } from "./guards";

export class DemoBudget extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS budget(date TEXT PRIMARY KEY, n INTEGER NOT NULL, exhausted INTEGER NOT NULL)",
    );
  }

  private today(): string {
    return new Date().toISOString().slice(0, 10);
  }

  private read(date: string): BudgetRow | null {
    const rows = this.ctx.storage.sql
      .exec<{ n: number; exhausted: number }>(
        "SELECT n, exhausted FROM budget WHERE date = ?",
        date,
      )
      .toArray();
    return rows.length
      ? { n: rows[0].n, exhausted: rows[0].exhausted === 1 }
      : null;
  }

  private write(date: string, row: BudgetRow): void {
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO budget(date, n, exhausted) VALUES (?, ?, ?)",
      date,
      row.n,
      row.exhausted ? 1 : 0,
    );
  }

  /** Spend one unit if today's allowance has any left. */
  take(): { ok: boolean; used: number; limit: number } {
    const date = this.today();
    const limit = numberVar(
      this.env.DAILY_CHAT_TURNS,
      DAILY_CHAT_TURNS_DEFAULT,
    );
    const d = decide(this.read(date), limit);
    if (d.ok) this.write(date, d.next);
    return { ok: d.ok, used: d.used, limit: d.limit };
  }

  /** Mark today as used up (a Workers AI quota error). */
  exhaust(): void {
    const date = this.today();
    this.write(date, exhaust(this.read(date)));
  }
}
