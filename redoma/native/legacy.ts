// Data written by the runtime Redoma used on Linux before this one (workerd,
// through Miniflare: the .data/v3/ folder). A server that was already running
// keeps everything across the update: its files and pending alarms are brought
// over once, when the app first starts on this runtime, and each database the
// first time it is opened. The old folder is only read, never changed or
// deleted, so the previous runtime can still be started on it.
import { createHash, createHmac } from "node:crypto";
import { copyFileSync, existsSync, linkSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { deserialize } from "node:v8";
import type { AlarmClock } from "./alarms.ts";
import type { Earlier } from "./databases.ts";
import type { DiskBucket } from "./files.ts";

/** The file name Miniflare gives the object called `name` of a Durable Object class. */
function objectId(uniqueKey: string, name: string): string {
  const key = createHash("sha256").update(uniqueKey).digest();
  const nameHmac = createHmac("sha256", key).update(name).digest().subarray(0, 16);
  const hmac = createHmac("sha256", key).update(nameHmac).digest().subarray(0, 16);
  return Buffer.concat([nameHmac, hmac]).toString("hex");
}

export class EarlierData implements Earlier {
  #folder: string;
  #app: string;
  #state: DatabaseSync;

  /** `folder` is .data/v3; `app` the project's name; `state` where to remember what was brought over. */
  constructor(folder: string, app: string, state: DatabaseSync) {
    this.#folder = folder;
    this.#app = app;
    this.#state = state;
    state.exec("CREATE TABLE IF NOT EXISTS earlier (kind TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY (kind, name)) WITHOUT ROWID");
  }

  /** The earlier runtime's data folder for this project, if there is one. */
  static find(dataDir: string, app: string, state: DatabaseSync): EarlierData | undefined {
    const folder = join(dataDir, "v3");
    return existsSync(folder) ? new EarlierData(folder, app, state) : undefined;
  }

  #done(kind: string, name: string): boolean {
    return this.#state.prepare("SELECT 1 FROM earlier WHERE kind = ? AND name = ?").get(kind, name) !== undefined;
  }

  #mark(kind: string, name: string): void {
    this.#state.prepare("INSERT OR IGNORE INTO earlier (kind, name) VALUES (?, ?)").run(kind, name);
  }

  bring(name: string, path: string): void {
    if (this.#done("database", name)) return;
    const source = join(this.#folder, "do", `${this.#app}-Database`, `${objectId(`${this.#app}-Database`, name)}.sqlite`);
    if (!existsSync(source)) return;
    try {
      // A consistent copy, including what is still in the old file's write-ahead log.
      const old = new DatabaseSync(source);
      try {
        old.prepare("VACUUM INTO ?").run(path);
      } finally {
        old.close();
      }
      const copy = new DatabaseSync(path);
      try {
        // The earlier runtime's own bookkeeping is not the app's data.
        const extra = copy.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND (name = '__miniflare_do_name' OR name LIKE '\\_cf\\_%' ESCAPE '\\')").all() as { name: string }[];
        for (const table of extra) copy.exec(`DROP TABLE "${table.name.replaceAll('"', '""')}"`);
      } finally {
        copy.close();
      }
    } catch (error) {
      rmSync(path, { force: true });
      // Better a query that fails loudly than a database that silently starts empty.
      throw new Error(`The database "${name}" could not be brought over from the previous runtime's data (${source}): ${error instanceof Error ? error.message : error}`);
    }
    this.#mark("database", name);
  }

  forget(name: string): void {
    this.#mark("database", name);
  }

  /** Bring over the files and the pending alarms, once. Returns how many, or undefined when it was done before. */
  bringRest(bucket: DiskBucket, clock: AlarmClock): { files: number; alarms: number } | undefined {
    if (this.#done("rest", "")) return undefined;
    const counts = { files: this.#files(bucket), alarms: this.#alarms(clock) };
    this.#mark("rest", "");
    return counts;
  }

  #files(bucket: DiskBucket): number {
    const name = `${this.#app}-files`;
    const index = join(this.#folder, "r2", "miniflare-R2BucketObject", `${objectId("miniflare-R2BucketObject", name)}.sqlite`);
    if (!existsSync(index)) return 0;
    let brought = 0;
    const old = new DatabaseSync(index);
    try {
      const objects = old.prepare("SELECT key, blob_id, size, etag, uploaded, http_metadata FROM _mf_objects").all() as unknown as {
        key: string; blob_id: string; size: number; etag: string; uploaded: number; http_metadata: string;
      }[];
      for (const object of objects) {
        if (bucket.has(object.key)) continue;
        const source = join(this.#folder, "r2", name, "blobs", object.blob_id);
        if (!existsSync(source)) continue;
        const blob = createHash("sha256").update(object.blob_id).digest("hex").slice(0, 32);
        const target = bucket.place(blob);
        rmSync(target, { force: true });
        try {
          linkSync(source, target); // same disk: no second copy of the bytes
        } catch {
          copyFileSync(source, target);
        }
        let contentType: string | undefined;
        try {
          contentType = (JSON.parse(object.http_metadata) as { contentType?: string }).contentType;
        } catch {
          // no metadata: the file is served as application/octet-stream
        }
        bucket.record(object.key, blob, object.size, object.etag, contentType, object.uploaded);
        brought++;
      }
    } finally {
      old.close();
    }
    return brought;
  }

  #alarms(clock: AlarmClock): number {
    const folder = join(this.#folder, "do", `${this.#app}-Alarm`);
    if (!existsSync(folder)) return 0;
    let brought = 0;
    for (const file of readdirSync(folder)) {
      if (!file.endsWith(".sqlite") || file === "metadata.sqlite") continue;
      try {
        const old = new DatabaseSync(join(folder, file));
        try {
          // _cf_METADATA holds the time the platform will ring at: no row, no pending alarm.
          const pending = old.prepare("SELECT 1 FROM _cf_METADATA WHERE value IS NOT NULL").get();
          const slot = old.prepare("SELECT value FROM _cf_KV WHERE key = 'alarm'").get() as { value: Uint8Array } | undefined;
          if (!pending || !slot) continue;
          const alarm = deserialize(slot.value) as { name?: unknown; key?: unknown; time?: unknown };
          if (typeof alarm.name !== "string" || typeof alarm.key !== "string" || typeof alarm.time !== "number") continue;
          if (clock.adopt(JSON.stringify([alarm.name, alarm.key]), alarm.name, alarm.key, alarm.time)) brought++;
        } finally {
          old.close();
        }
      } catch {
        // An object that never held an alarm, or one that cannot be read: nothing to bring.
      }
    }
    return brought;
  }
}
