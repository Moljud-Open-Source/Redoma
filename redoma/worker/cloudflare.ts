// The Cloudflare platform: `deps` on Durable Objects, R2 and the assets
// binding. Nothing has to be created by hand anywhere; locally Miniflare keeps
// the same things on disk.
import { DurableObject } from "cloudflare:workers";
import type { Pending } from "./alarms.ts";
import { MigratedDatabase } from "./databases.ts";
import type { Env } from "./env.ts";
import type { Bucket, FileBody, Platform, Row, Statement, StoredFile } from "./platform.ts";

/** The Durable Object behind one database: SQLite-backed, one object per database id. */
export class Database extends DurableObject<Env> {
  #database = new MigratedDatabase({
    exec: (sql, ...params) => this.ctx.storage.sql.exec<Row>(sql, ...params).toArray(),
    transaction: (work) => this.ctx.storage.transactionSync(work),
  });

  run(id: string, migrations: string[] | number, statements: Statement[], atomic: boolean): Row[][] {
    return this.#database.run(id, migrations, statements, atomic);
  }

  async destroy(): Promise<void> {
    await this.ctx.storage.deleteAll();
    this.#database.forget();
  }
}

const SLOT = "alarm";

/**
 * The Durable Object behind one alarm: one object per (group, key), holding
 * only what it needs to ring. It erases itself once it has rung and nothing
 * set it again, so a million past alarms cost nothing. The Worker entry
 * subclasses it to say where a ring goes.
 */
export abstract class AlarmObject extends DurableObject<Env> {
  /** Run the app's handler for this alarm. */
  protected abstract ring(name: string, key: string, time: number): Promise<void>;

  async set(name: string, key: string, time: number): Promise<void> {
    await this.ctx.storage.put<Pending>(SLOT, { name, key, time });
    await this.ctx.storage.setAlarm(time);
  }

  async pending(): Promise<number | null> {
    // Asked of the platform, not of the stored slot: while a ring is being handled nothing is pending.
    return this.ctx.storage.getAlarm();
  }

  async cancel(): Promise<void> {
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }

  /** Called by the platform at the alarm's time. If it throws, the platform calls it again, a few times. */
  override async alarm(): Promise<void> {
    const slot = await this.ctx.storage.get<Pending>(SLOT);
    if (!slot) return;
    await this.ring(slot.name, slot.key, slot.time);
    // The handler may have set this same alarm again: then the object stays.
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.deleteAll();
  }
}

/** `deps.files` on R2. */
function r2(bucket: R2Bucket): Bucket {
  return {
    async put(name: string, body: FileBody, contentType: string | undefined): Promise<void> {
      const options = contentType ? { httpMetadata: { contentType } } : undefined;
      if (body instanceof ReadableStream) {
        try {
          await bucket.put(name, body, options);
          return;
        } catch (error) {
          // R2 refuses streams of unknown length. Buffer and retry.
          if (!(error instanceof TypeError) || !/known length/i.test(error.message) || body.locked) throw error;
          body = await new Response(body).arrayBuffer();
        }
      }
      await bucket.put(name, body as ArrayBuffer | ArrayBufferView | string | Blob, options);
    },

    async get(name: string): Promise<StoredFile | null> {
      const object = await bucket.get(name);
      if (!object) return null;
      return {
        // A stream of declared length makes the runtime send Content-Length instead of chunking.
        body: object.body.pipeThrough(new FixedLengthStream(object.size)),
        size: object.size,
        etag: object.httpEtag,
        uploaded: object.uploaded,
        contentType: object.httpMetadata?.contentType,
      };
    },

    async delete(name: string): Promise<void> {
      await bucket.delete(name);
    },

    async list(prefix: string, limit: number): Promise<{ name: string; size: number; uploaded: Date }[]> {
      const found: { name: string; size: number; uploaded: Date }[] = [];
      let cursor: string | undefined;
      // One R2 page may hold fewer entries than asked for: keep reading until full or done.
      while (found.length < limit) {
        const page = await bucket.list({ prefix, limit: limit - found.length, cursor });
        for (const object of page.objects) found.push({ name: object.key, size: object.size, uploaded: object.uploaded });
        if (!page.truncated) break;
        cursor = page.cursor;
      }
      return found;
    },
  };
}

const platforms = new WeakMap<Env, Platform>();

/** The bindings of this Worker, as the engine uses them. */
export function cloudflare(env: Env): Platform {
  let platform = platforms.get(env);
  if (!platform) {
    const bucket = env.FILES ? r2(env.FILES) : undefined;
    const assets = env.ASSETS;
    platform = {
      name: env.REDOMA_NAME,
      dev: env.REDOMA_MODE === "dev",
      control: env.REDOMA_CONTROL,
      testHttp: env.REDOMA_TEST_HTTP,
      front: env.REDOMA_FRONT === "1",
      secret: (name) => env[name],
      database: (name) => {
        const stub = env.DB.get(env.DB.idFromName(name));
        return {
          run: async (id, migrations, statements, atomic) => (await stub.run(id, migrations, statements, atomic)) as Row[][],
          destroy: async () => void (await stub.destroy()),
        };
      },
      alarm: (id) => {
        const stub = env.ALARMS.get(env.ALARMS.idFromName(id));
        return {
          set: async (name, key, time) => void (await stub.set(name, key, time)),
          pending: async () => stub.pending(),
          cancel: async () => void (await stub.cancel()),
        };
      },
      bucket: () => bucket,
      assets: assets ? (request) => assets.fetch(request) : undefined,
    };
    platforms.set(env, platform);
  }
  return platform;
}
