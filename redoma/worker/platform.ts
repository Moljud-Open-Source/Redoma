// What the engine needs from the place it runs in. Everything above this file
// (routes, cron, validation, messages, test apps) is the same code on both
// platforms; only the storage underneath differs:
//
// - Cloudflare: Durable Objects, R2 and the assets binding (cloudflare.ts).
// - Linux: SQLite files and plain files on disk (../native/).
//
// Files in this folder other than cloudflare.ts, index.ts and env.ts use only
// standard web APIs, so Node runs them unchanged.
import type { SqlValue } from "../../deps/databases.ts";

export type Row = Record<string, SqlValue>;
export type Statement = [sql: string, ...params: SqlValue[]];

/** One database of `deps.databases`. */
export interface DatabaseStub {
  /**
   * Apply pending migrations, then run the statements.
   * `migrations` is the full list, or just its length once the caller knows
   * this database has seen the list (saves resending it on every query).
   */
  run(id: string, migrations: string[] | number, statements: Statement[], atomic: boolean): Promise<Row[][]>;
  /** Erase everything it stores. The next `run` starts from an empty database. */
  destroy(): Promise<void>;
}

/** One alarm of `deps.alarms`: at most one pending ring. */
export interface AlarmStub {
  set(name: string, key: string, time: number): Promise<void>;
  /** When it will ring, or null. While a ring is being handled nothing is pending. */
  pending(): Promise<number | null>;
  cancel(): Promise<void>;
}

export type FileBody = string | ArrayBuffer | ArrayBufferView | Blob | ReadableStream;

export interface StoredFile {
  body: ReadableStream;
  size: number;
  /** As the ETag header carries it, quotes included. */
  etag: string;
  uploaded: Date;
  contentType?: string;
}

/** Where `deps.files` keeps its objects. */
export interface Bucket {
  put(name: string, body: FileBody, contentType: string | undefined): Promise<void>;
  get(name: string): Promise<StoredFile | null>;
  delete(name: string): Promise<void>;
  /** Objects whose name starts with `prefix`, ordered by name, at most `limit`. */
  list(prefix: string, limit: number): Promise<{ name: string; size: number; uploaded: Date }[]>;
}

export interface Platform {
  /** The app's name, for messages that point at the dashboard. */
  name?: string;
  /** `npm run dev` and tests: error messages are sent to the client. */
  dev: boolean;
  /** Token the local runner uses for its control routes. Never set on Cloudflare. */
  control?: string;
  /** Where the test runner answers mocked `deps.http.fetch` calls. */
  testHttp?: string;
  /** Behind the Linux front door, which reports the real scheme. */
  front: boolean;
  /** The user's secret of that name, if set. */
  secret(name: string): unknown;
  database(name: string): DatabaseStub;
  alarm(id: string): AlarmStub;
  /** Undefined when file storage is not switched on for this deployment. */
  bucket(): Bucket | undefined;
  /** Serves `sandbox/public/`, 404.html included. Absent when the app has no public folder. */
  assets?: (request: Request) => Promise<Response>;
}

/** An error whose message is safe and useful to show to whoever made the request. */
export class PublicError extends Error {
  override name = "Error";
}
