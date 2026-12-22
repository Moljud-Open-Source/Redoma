// deps.alarms on Linux: pending alarms are rows of a table, and one timer
// waits for the earliest. It keeps the promises a Durable Object alarm makes:
// an alarm rings at its time or a little after, never before; one that was due
// while the app was down rings when it comes back; a ring whose handler throws
// is tried again a few times, further apart each time, and then dropped.
import type { DatabaseSync } from "node:sqlite";
import type { AlarmStub } from "../worker/platform.ts";

interface Stored {
  id: string;
  name: string;
  key: string;
  /** The time the app asked for: what its handler is given. */
  time: number;
  /** When to ring next: `time`, or later after a failed ring. */
  due: number;
  attempts: number;
  /** Changes every time the alarm is set, so a ring can tell whether its handler set it again. */
  version: number;
}

const RETRIES = 6;
const FIRST_RETRY_MS = 2000;
/** Timers cannot wait longer than about 24 days: look again at least this often. */
const LONGEST_WAIT_MS = 60 * 60 * 1000;
/** Rings in progress at once, for the day ten thousand alarms are due together. */
const CONCURRENCY = 100;

export class AlarmClock {
  #db: DatabaseSync;
  #ring: (name: string, key: string, time: number) => Promise<void>;
  /** Alarms being handled right now, with the version that rang. */
  #ringing = new Map<string, { version: number; done: Promise<void> }>();
  #timer: NodeJS.Timeout | undefined;
  #running = false;
  #versions = 0;

  constructor(db: DatabaseSync, ring: (name: string, key: string, time: number) => Promise<void>) {
    this.#db = db;
    this.#ring = ring;
    db.exec(
      "CREATE TABLE IF NOT EXISTS alarms (id TEXT PRIMARY KEY, name TEXT NOT NULL, key TEXT NOT NULL, time INTEGER NOT NULL, due INTEGER NOT NULL, attempts INTEGER NOT NULL, version INTEGER NOT NULL) WITHOUT ROWID;" +
        "CREATE INDEX IF NOT EXISTS alarms_due ON alarms (due)",
    );
    this.#versions = Number((db.prepare("SELECT COALESCE(MAX(version), 0) AS top FROM alarms").get() as { top: number }).top);
  }

  stub(id: string): AlarmStub {
    return {
      set: async (name: string, key: string, time: number): Promise<void> => {
        this.#db
          .prepare("INSERT OR REPLACE INTO alarms (id, name, key, time, due, attempts, version) VALUES (?, ?, ?, ?, ?, 0, ?)")
          .run(id, name, key, time, time, ++this.#versions);
        this.#schedule();
      },
      pending: async (): Promise<number | null> => {
        const row = this.#db.prepare("SELECT time, version FROM alarms WHERE id = ?").get(id) as { time: number; version: number } | undefined;
        // While a ring is being handled nothing is pending, unless the handler set the alarm again.
        if (!row || this.#ringing.get(id)?.version === row.version) return null;
        // The time it was set for, also while it waits to be tried again after a failed ring.
        return row.time;
      },
      cancel: async (): Promise<void> => {
        this.#db.prepare("DELETE FROM alarms WHERE id = ?").run(id);
        this.#schedule();
      },
    };
  }

  /** Bring over an alarm kept by the runtime this one replaces. One already set here wins. */
  adopt(id: string, name: string, key: string, time: number): boolean {
    const added = this.#db
      .prepare("INSERT OR IGNORE INTO alarms (id, name, key, time, due, attempts, version) VALUES (?, ?, ?, ?, ?, 0, ?)")
      .run(id, name, key, time, time, ++this.#versions);
    return added.changes > 0;
  }

  /** Start ringing. Alarms that were due while the app was down ring now. */
  start(): void {
    this.#running = true;
    this.#schedule();
  }

  /** Stop ringing and wait for the handlers in progress. What is pending stays for the next start. */
  async stop(): Promise<void> {
    this.#running = false;
    clearTimeout(this.#timer);
    await Promise.all([...this.#ringing.values()].map((ring) => ring.done));
  }

  /** Ring what is due, then wait for the earliest of the rest. */
  #schedule(): void {
    if (!this.#running) return;
    clearTimeout(this.#timer);
    const room = CONCURRENCY - this.#ringing.size;
    if (room <= 0) return; // the ring that finishes next calls this again
    const rows = this.#db.prepare("SELECT * FROM alarms ORDER BY due LIMIT ?").all(this.#ringing.size + room) as unknown as Stored[];
    const now = Date.now();
    let started = 0;
    for (const row of rows) {
      if (this.#ringing.get(row.id)?.version === row.version) continue;
      if (row.due > now) {
        this.#timer = setTimeout(() => this.#schedule(), Math.min(row.due - now, LONGEST_WAIT_MS));
        return;
      }
      if (this.#ringing.has(row.id)) continue; // set again by its own handler, which is still running
      this.#start(row);
      if (++started >= room) return;
    }
  }

  #start(row: Stored): void {
    const done = this.#ring(row.name, row.key, row.time).then(
      () => {
        // Rung. If its handler set it again, the version changed and the new one stays.
        this.#db.prepare("DELETE FROM alarms WHERE id = ? AND version = ?").run(row.id, row.version);
      },
      () => {
        const attempts = row.attempts + 1;
        if (attempts > RETRIES) {
          const dropped = this.#db.prepare("DELETE FROM alarms WHERE id = ? AND version = ?").run(row.id, row.version);
          if (dropped.changes > 0) console.error(`The alarm of "${row.name}" for ${JSON.stringify(row.key)} failed ${attempts} times and was dropped.`);
          return;
        }
        this.#db
          .prepare("UPDATE alarms SET attempts = ?, due = ? WHERE id = ? AND version = ?")
          .run(attempts, Date.now() + FIRST_RETRY_MS * 2 ** (attempts - 1), row.id, row.version);
      },
    );
    this.#ringing.set(row.id, { version: row.version, done });
    void done
      .catch((error: unknown) => console.error("An alarm could not be recorded:", error))
      .finally(() => {
        this.#ringing.delete(row.id);
        this.#schedule();
      });
  }
}
