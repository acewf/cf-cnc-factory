// The demo's daily AI allowance: one SQLite row per UTC date, plus a per-client
// share of it and a per-client count of new sessions (rows keyed on the
// client's keyed hash, never an address). One unit is one chat turn or one
// report narrative. The decision itself is pure
// (budget-logic.ts) so it is tested without the Durable Object.

import { DurableObject } from "cloudflare:workers";
import {
  decideCount,
  decideTake,
  exhaust,
  type BudgetRow,
} from "./budget-logic";
import {
  CLIENT_DAILY_TURNS_DEFAULT,
  DAILY_CHAT_TURNS_DEFAULT,
  numberVar,
  SESSIONS_PER_DAY_DEFAULT,
} from "./guards";

export class DemoBudget extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS budget(date TEXT PRIMARY KEY, n INTEGER NOT NULL, exhausted INTEGER NOT NULL)",
    );
    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS client_use(date TEXT NOT NULL, kind TEXT NOT NULL, client TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY(date, kind, client))",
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

  private clientCount(date: string, kind: string, client: string): number {
    const rows = this.ctx.storage.sql
      .exec<{ n: number }>(
        "SELECT n FROM client_use WHERE date = ? AND kind = ? AND client = ?",
        date,
        kind,
        client,
      )
      .toArray();
    return rows.length ? rows[0].n : 0;
  }

  private writeClient(date: string, kind: string, client: string, n: number) {
    const sql = this.ctx.storage.sql;
    sql.exec("DELETE FROM client_use WHERE date < ?", date);
    sql.exec(
      "INSERT OR REPLACE INTO client_use(date, kind, client, n) VALUES (?, ?, ?, ?)",
      date,
      kind,
      client,
      n,
    );
  }

  /** Spend one unit if today's allowance, and this client's share of it, has
   *  any left. `client` is the keyed hash carried in the session name. */
  take(client: string): {
    ok: boolean;
    reason?: "global" | "client";
    used: number;
    limit: number;
  } {
    const date = this.today();
    const limit = numberVar(
      this.env.DAILY_CHAT_TURNS,
      DAILY_CHAT_TURNS_DEFAULT,
    );
    const clientLimit = numberVar(
      this.env.CLIENT_DAILY_TURNS,
      CLIENT_DAILY_TURNS_DEFAULT,
    );
    const d = decideTake(
      this.read(date),
      this.clientCount(date, "turn", client),
      limit,
      clientLimit,
    );
    if (d.ok) {
      this.write(date, d.nextGlobal);
      this.writeClient(date, "turn", client, d.nextClient);
    }
    return { ok: d.ok, reason: d.reason, used: d.used, limit: d.limit };
  }

  /** Count one new session for this client today, if it has any left. */
  newSession(client: string): { ok: boolean } {
    const date = this.today();
    const limit = numberVar(
      this.env.SESSIONS_PER_DAY,
      SESSIONS_PER_DAY_DEFAULT,
    );
    const d = decideCount(this.clientCount(date, "session", client), limit);
    if (d.ok) this.writeClient(date, "session", client, d.used);
    return { ok: d.ok };
  }

  /** Mark today as used up (a Workers AI quota error). */
  exhaust(): void {
    const date = this.today();
    this.write(date, exhaust(this.read(date)));
  }
}
