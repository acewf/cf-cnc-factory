// The demo's daily AI allowance: one SQLite row per UTC date, plus a per-client
// share of it and a per-client count of new sessions (rows keyed on the
// client's keyed hash, never an address). One unit is one chat turn or one
// report narrative. The decision itself is pure
// (budget-logic.ts) so it is tested without the Durable Object.

import { DurableObject } from "cloudflare:workers";
import {
  decideSession,
  decideTake,
  exhaust,
  type BudgetRow,
} from "./budget-logic";
import {
  CLIENT_DAILY_TURNS_DEFAULT,
  COARSE_DAILY_TURNS_DEFAULT,
  COARSE_SESSIONS_PER_DAY_DEFAULT,
  DAILY_CHAT_TURNS_DEFAULT,
  numberVar,
  SESSIONS_GLOBAL_PER_DAY_DEFAULT,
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

  private decideTurn(client: string, coarse: string, date: string) {
    const limit = numberVar(
      this.env.DAILY_CHAT_TURNS,
      DAILY_CHAT_TURNS_DEFAULT,
    );
    const clientLimit = numberVar(
      this.env.CLIENT_DAILY_TURNS,
      CLIENT_DAILY_TURNS_DEFAULT,
    );
    const wide = coarse !== client;
    return {
      wide,
      d: decideTake(
        this.read(date),
        this.clientCount(date, "turn", client),
        limit,
        clientLimit,
        wide ? this.clientCount(date, "turn48", coarse) : 0,
        wide
          ? numberVar(this.env.COARSE_DAILY_TURNS, COARSE_DAILY_TURNS_DEFAULT)
          : Infinity,
      ),
    };
  }

  /** Would a turn be allowed now? Writes nothing and spends nothing: the
   *  agent asks before it lets a request in, and `take` stays the check
   *  that spends. */
  peek(
    client: string,
    coarse: string = client,
  ): { ok: boolean; reason?: "global" | "client" } {
    const { d } = this.decideTurn(client, coarse, this.today());
    return { ok: d.ok, reason: d.reason };
  }

  /** Spend one unit if today's allowance, this client's share of it and its
   *  wider network's share (an IPv6 /48; `coarse` equals `client` when there
   *  is none) all have any left. Both are keyed hashes from the session name. */
  take(
    client: string,
    coarse: string = client,
  ): {
    ok: boolean;
    reason?: "global" | "client";
    used: number;
    limit: number;
  } {
    const date = this.today();
    const { wide, d } = this.decideTurn(client, coarse, date);
    if (d.ok) {
      this.write(date, d.nextGlobal);
      this.writeClient(date, "turn", client, d.nextClient);
      if (wide) this.writeClient(date, "turn48", coarse, d.nextCoarse);
    }
    return { ok: d.ok, reason: d.reason, used: d.used, limit: d.limit };
  }

  /** Count one new session, if the day's issue cap, this client's and its
   *  wider network's allowance have any left. Existing sessions keep working. */
  newSession(
    client: string,
    coarse: string = client,
  ): { ok: boolean; reason?: "global" | "client" } {
    const date = this.today();
    const wide = coarse !== client;
    const d = decideSession(
      this.clientCount(date, "session", "*"),
      this.clientCount(date, "session", client),
      wide ? this.clientCount(date, "session48", coarse) : 0,
      {
        global: numberVar(
          this.env.SESSIONS_GLOBAL_PER_DAY,
          SESSIONS_GLOBAL_PER_DAY_DEFAULT,
        ),
        client: numberVar(this.env.SESSIONS_PER_DAY, SESSIONS_PER_DAY_DEFAULT),
        coarse: wide
          ? numberVar(
              this.env.COARSE_SESSIONS_PER_DAY,
              COARSE_SESSIONS_PER_DAY_DEFAULT,
            )
          : Infinity,
      },
    );
    if (d.ok) {
      this.writeClient(date, "session", "*", d.nextGlobal);
      this.writeClient(date, "session", client, d.nextClient);
      if (wide) this.writeClient(date, "session48", coarse, d.nextCoarse);
    }
    return { ok: d.ok, reason: d.reason };
  }

  /** Mark today as used up (a Workers AI quota error). */
  exhaust(): void {
    const date = this.today();
    this.write(date, exhaust(this.read(date)));
  }
}
