// The SQLite plumbing both stores share (BE-09 lineage): the open/close
// seam, the positional-`?` query helpers, and one write transaction that a
// write inside a write joins. Built on `driver.ts`, so the same subset the
// board store and the session store already agreed on.
//
// Nothing here imports Electron.
import type { SqlDatabase, SqlValue } from "./driver";

/**
 * The store behind one open database: `get`/`all`/`run` for the statements,
 * and `write` for a body that commits as one. A subclass names its own
 * closed error and may stamp the transaction it opens.
 */
export abstract class SqlStore {
  readonly path: string;
  #db: SqlDatabase | null;
  /** Whether an outer {@link SqlStore.write} is running on this store. */
  #depth = 0;

  constructor(db: SqlDatabase, path: string) {
    this.#db = db;
    this.path = path;
  }

  /** The error reading a closed store gives, in the store's own class. */
  protected abstract closedError(): Error;

  /** The open database. @throws {@link SqlStore.closedError} once closed. */
  get db(): SqlDatabase {
    if (!this.#db) throw this.closedError();
    return this.#db;
  }

  close(): void {
    this.#db?.close();
    this.#db = null;
  }

  /** One row, or undefined when the query answers none. */
  protected get<T>(sql: string, ...params: SqlValue[]): T | undefined {
    return this.db.prepare(sql).get(...params) as T | undefined;
  }

  /** Every row, in the order the query reads them. */
  protected all<T>(sql: string, ...params: SqlValue[]): T[] {
    return this.db.prepare(sql).all(...params) as T[];
  }

  /** One statement that changes rows; answers how many it changed. */
  protected run(sql: string, ...params: SqlValue[]): number {
    return Number(this.db.prepare(sql).run(...params).changes);
  }

  /**
   * Run `fn` as one write: everything it changes commits together, or none
   * does. A write inside a write joins the outer one.
   *
   * NOTE: `fn` must be synchronous. An `await` inside would hold the lock
   * across the event loop while every other writer waits on it.
   */
  protected write<T>(fn: () => T): T {
    if (this.#depth > 0) return fn();
    const db = this.db;
    db.exec("BEGIN IMMEDIATE");
    this.#depth += 1;
    try {
      this.begin();
      const result = fn();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    } finally {
      this.#depth -= 1;
    }
  }

  /**
   * Once per outer {@link SqlStore.write}, inside the transaction, before
   * its body. The board store stamps its change number here.
   */
  protected begin(): void {}
}
