// deps.databases on Linux: one SQLite file per database, under .data/databases/.
// Asking for a database that does not exist makes its file. The migration
// rules are the engine's own (worker/databases.ts), the same as on Cloudflare.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { MigratedDatabase } from "../worker/databases.ts";
import type { DatabaseStub, Row, Statement } from "../worker/platform.ts";
import { type StatementCache, execute } from "./sql.ts";

interface Open {
  db: DatabaseSync;
  database: MigratedDatabase;
}

/** Databases written by the runtime this one replaces (legacy.ts). */
export interface Earlier {
  /** Copy the database of that name to `path` if the earlier runtime had it and it was not brought over yet. */
  bring(name: string, path: string): void;
  /** That database was destroyed here: never bring it back. */
  forget(name: string): void;
}

/** An app may open one small database per user or per order: keep the busiest open, close the rest. */
const OPEN_LIMIT = 200;

export class DatabaseStore {
  #folder: string;
  #earlier: Earlier | undefined;
  /** In order of last use, least recent first. */
  #open = new Map<string, Open>();

  constructor(folder: string, earlier?: Earlier) {
    this.#folder = folder;
    this.#earlier = earlier;
  }

  stub(name: string): DatabaseStub {
    return {
      run: async (id: string, migrations: string[] | number, statements: Statement[], atomic: boolean): Promise<Row[][]> =>
        this.#get(name).database.run(id, migrations, statements, atomic),
      destroy: async (): Promise<void> => {
        const open = this.#open.get(name);
        open?.db.close();
        this.#open.delete(name);
        const path = this.#path(name);
        for (const suffix of ["", "-wal", "-shm"]) rmSync(path + suffix, { force: true });
        this.#earlier?.forget(name);
      },
    };
  }

  close(): void {
    for (const open of this.#open.values()) open.db.close();
    this.#open.clear();
  }

  /**
   * A name that is a plain file name keeps it, so the file can be found and
   * opened with any SQLite tool; any other name is filed under its hash. Both
   * are spread over 256 folders, for the app with a million small databases.
   */
  #path(name: string): string {
    const hash = createHash("sha256").update(name).digest("hex");
    const plain = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,99}$/.test(name);
    return join(this.#folder, hash.slice(0, 2), plain ? `${name}.sqlite` : `~${hash}.sqlite`);
  }

  #get(name: string): Open {
    let open = this.#open.get(name);
    if (open) {
      this.#open.delete(name);
      this.#open.set(name, open);
      return open;
    }
    const path = this.#path(name);
    if (!existsSync(path)) {
      mkdirSync(dirname(path), { recursive: true });
      this.#earlier?.bring(name, path);
    }
    const db = new DatabaseSync(path, { enableDoubleQuotedStringLiterals: true });
    // WAL: readers never wait for the writer, and a commit is one sequential write.
    db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000");
    const cache: StatementCache = new Map();
    open = {
      db,
      database: new MigratedDatabase({
        exec: (sql, ...params) => execute(db, cache, sql, params),
        transaction: (work) => {
          db.exec("BEGIN IMMEDIATE");
          try {
            const result = work();
            db.exec("COMMIT");
            return result;
          } catch (error) {
            db.exec("ROLLBACK");
            throw error;
          }
        },
      }),
    };
    this.#open.set(name, open);
    if (this.#open.size > OPEN_LIMIT) {
      const [oldest, idle] = this.#open.entries().next().value!;
      idle.db.close();
      this.#open.delete(oldest);
    }
    return open;
  }
}
