// deps.files on Linux: each object is a file under .data/files/blobs/, and an
// index (a small SQLite database) says which file a key names, its size, type
// and ETag. A put writes a new file and then points the key at it, so a
// reader never sees half of an object.
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { mkdir, open, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Readable } from "node:stream";
import type { Bucket, FileBody, StoredFile } from "../worker/platform.ts";

interface Entry {
  blob: string;
  size: number;
  etag: string;
  type: string | null;
  uploaded: number;
}

/** Objects up to this size are read whole; larger ones are streamed from disk. */
const STREAM_FROM = 1024 * 1024;

export class DiskBucket implements Bucket {
  #folder: string;
  #index: DatabaseSync;

  constructor(folder: string) {
    this.#folder = folder;
    mkdirSync(join(folder, "blobs"), { recursive: true });
    this.#index = new DatabaseSync(join(folder, "index.sqlite"));
    this.#index.exec(
      "PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;" +
        "CREATE TABLE IF NOT EXISTS objects (name TEXT PRIMARY KEY, blob TEXT NOT NULL, size INTEGER NOT NULL, etag TEXT NOT NULL, type TEXT, uploaded INTEGER NOT NULL) WITHOUT ROWID",
    );
  }

  close(): void {
    this.#index.close();
  }

  async put(name: string, body: FileBody, contentType: string | undefined): Promise<void> {
    const blob = randomBytes(16).toString("hex");
    const path = this.#path(blob);
    await mkdir(dirname(path), { recursive: true });
    const hash = createHash("md5");
    let size = 0;
    try {
      if (body instanceof ReadableStream) {
        const file = await open(path, "wx");
        try {
          for await (const chunk of Readable.fromWeb(body as never) as AsyncIterable<Buffer>) {
            hash.update(chunk);
            size += chunk.length;
            await file.write(chunk);
          }
        } finally {
          await file.close();
        }
      } else {
        const bytes = await toBuffer(body);
        hash.update(bytes);
        size = bytes.length;
        await writeFile(path, bytes, { flag: "wx" });
      }
    } catch (error) {
      await rm(path, { force: true });
      throw error;
    }
    this.record(name, blob, size, hash.digest("hex"), contentType, Date.now());
  }

  /** Point `name` at a blob that is already in place, and remove the one it pointed at. */
  record(name: string, blob: string, size: number, etag: string, contentType: string | undefined, uploaded: number): void {
    const previous = this.#entry(name);
    this.#index
      .prepare("INSERT OR REPLACE INTO objects (name, blob, size, etag, type, uploaded) VALUES (?, ?, ?, ?, ?, ?)")
      .run(name, blob, size, etag, contentType ?? null, uploaded);
    if (previous && previous.blob !== blob) rmSync(this.#path(previous.blob), { force: true });
  }

  has(name: string): boolean {
    return this.#entry(name) !== undefined;
  }

  /** Where the blob of that id is, or will be, kept. */
  place(blob: string): string {
    const path = this.#path(blob);
    mkdirSync(dirname(path), { recursive: true });
    return path;
  }

  async get(name: string): Promise<StoredFile | null> {
    const entry = this.#entry(name);
    if (!entry) return null;
    const path = this.#path(entry.blob);
    let body: ReadableStream;
    try {
      if (entry.size <= STREAM_FROM) {
        const bytes = await readFile(path);
        body = new ReadableStream({
          start(controller) {
            if (bytes.length > 0) controller.enqueue(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
            controller.close();
          },
        });
      } else {
        // Opened now, so the object stays readable even if the key is overwritten meanwhile.
        const file = await open(path, "r");
        body = Readable.toWeb(file.createReadStream()) as ReadableStream;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    return { body, size: entry.size, etag: `"${entry.etag}"`, uploaded: new Date(entry.uploaded), contentType: entry.type ?? undefined };
  }

  async delete(name: string): Promise<void> {
    const entry = this.#entry(name);
    if (!entry) return;
    this.#index.prepare("DELETE FROM objects WHERE name = ?").run(name);
    await rm(this.#path(entry.blob), { force: true });
  }

  async list(prefix: string, limit: number): Promise<{ name: string; size: number; uploaded: Date }[]> {
    const end = after(prefix);
    const rows = (
      end === undefined
        ? this.#index.prepare("SELECT name, size, uploaded FROM objects WHERE name >= ? ORDER BY name LIMIT ?").all(prefix, limit)
        : this.#index.prepare("SELECT name, size, uploaded FROM objects WHERE name >= ? AND name < ? ORDER BY name LIMIT ?").all(prefix, end, limit)
    ) as unknown as { name: string; size: number; uploaded: number }[];
    return rows.map((row) => ({ name: row.name, size: row.size, uploaded: new Date(row.uploaded) }));
  }

  #entry(name: string): Entry | undefined {
    return this.#index.prepare("SELECT blob, size, etag, type, uploaded FROM objects WHERE name = ?").get(name) as Entry | undefined;
  }

  #path(blob: string): string {
    return join(this.#folder, "blobs", blob.slice(0, 2), blob);
  }
}

async function toBuffer(body: Exclude<FileBody, ReadableStream>): Promise<Buffer> {
  if (typeof body === "string") return Buffer.from(body, "utf8");
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  if (ArrayBuffer.isView(body)) return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  if (body instanceof Blob) return Buffer.from(await body.arrayBuffer());
  throw new TypeError("files.put: the body must be a string, an ArrayBuffer, a typed array, a Blob or a ReadableStream.");
}

/**
 * The smallest string that sorts after every string starting with `prefix`
 * (SQLite compares text byte by byte, which is also code point by code point),
 * or undefined when there is none.
 */
function after(prefix: string): string | undefined {
  const points = Array.from(prefix);
  while (points.length > 0) {
    const last = points.pop()!.codePointAt(0)!;
    if (last >= 0x10ffff) continue;
    // Step over the surrogates: they are not characters.
    const next = last + 1 === 0xd800 ? 0xe000 : last + 1;
    return points.join("") + String.fromCodePoint(next);
  }
  return undefined;
}
