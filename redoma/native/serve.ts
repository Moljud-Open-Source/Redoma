// The Linux runtime: the app on plain Node, in one process. The engine above
// (routes, cron, validation, test apps) is the same code that runs on
// Cloudflare; this file gives it a platform made of SQLite files and the disk
// (see worker/platform.ts), an HTTP door and a clock for the alarms.
//
// Import this file with `await import(...)` after calling quiet(): Node warns
// that node:sqlite is experimental the moment the module is loaded.
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { format } from "node:util";
import { createEngine } from "../worker/app.ts";
import type { Platform } from "../worker/platform.ts";
import { AlarmClock } from "./alarms.ts";
import { Assets } from "./assets.ts";
import { BundleError, bundleApp } from "./bundle.ts";
import { DatabaseStore } from "./databases.ts";
import { DiskBucket } from "./files.ts";
import { ListenError, openDoor } from "./http.ts";
import { EarlierData } from "./legacy.ts";

export interface NativeOptions {
  /** "service": the real app, behind its public door. "test": the test runner's app, on loopback, errors shown. */
  mode: "service" | "test";
  /** The project folder. */
  root: string;
  /** The project's name. */
  name: string;
  /** Where the databases and files live. */
  dataDir: string;
  /** Scratch folder for the bundled app. */
  workDir: string;
  listen: { port: number; host?: string };
  /** Opens the control routes to whoever sends it. Leave out for a public door. */
  token?: string;
  testHttp?: string;
  secrets?: Record<string, string>;
  /** Receives one line per request. */
  log?: (line: string) => void;
}

export interface Native {
  port: number;
  status(): { ok: boolean; error?: string; cron: string[] };
  /** Run the cron jobs due at `time`. */
  tick(time: Date): Promise<void>;
  /** Stop accepting requests, let the ones in progress and the ringing alarms finish, close the data. */
  stop(): Promise<void>;
}

/** The app cannot be started, with a message for the person at the terminal. */
export class NativeStartError extends Error {}

const GRACE_MS = 10_000;

export async function startNative(options: NativeOptions): Promise<Native> {
  // Errors point at sandbox/main.ts, not at the bundle.
  process.setSourceMapsEnabled(true);
  const bundle = join(options.workDir, "app.mjs");
  let main: unknown;
  try {
    await bundleApp(join(options.root, "sandbox", "main.ts"), bundle, options.root);
    main = ((await import(`${pathToFileURL(bundle).href}?${Date.now()}`)) as { default?: unknown }).default;
  } catch (error) {
    if (error instanceof BundleError) throw new NativeStartError(error.message);
    throw new NativeStartError(`The app could not be started:\n  ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
  }
  const engine = createEngine(main);

  mkdirSync(options.dataDir, { recursive: true });
  const state = new DatabaseSync(join(options.dataDir, "engine.sqlite"));
  state.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000");
  const earlier = options.mode === "service" ? EarlierData.find(options.dataDir, options.name, state) : undefined;
  const databases = new DatabaseStore(join(options.dataDir, "databases"), earlier);
  const bucket = new DiskBucket(join(options.dataDir, "files"));
  const publicDir = join(options.root, "sandbox", "public");
  const assets = existsSync(publicDir) ? new Assets(publicDir) : undefined;
  const secrets = options.secrets ?? {};

  const platform: Platform = {
    name: options.name,
    dev: options.mode === "test",
    control: options.token,
    testHttp: options.testHttp,
    front: options.mode === "service",
    secret: (name) => (Object.hasOwn(secrets, name) ? secrets[name] : undefined),
    database: (name) => databases.stub(name),
    alarm: (id) => clock.stub(id),
    bucket: () => bucket,
    assets: assets ? (request) => assets.notFound(request) : undefined,
  };
  const clock = new AlarmClock(state, (name, key, time) => engine.ring(platform, name, key, time));

  const brought = earlier?.bringRest(bucket, clock);
  if (brought) {
    console.log(
      `Brought over from the previous runtime: ${brought.files} file${brought.files === 1 ? "" : "s"} and ${brought.alarms} pending alarm${brought.alarms === 1 ? "" : "s"}; ` +
        "each database follows when it is first opened. The old data stays in .data/v3/, untouched.",
    );
  }

  const closeData = (): void => {
    databases.close();
    bucket.close();
    state.close();
  };
  let door;
  try {
    door = await openDoor({ ...options.listen, handler: (request) => engine.fetch(request, platform), assets, token: options.token, log: options.log });
  } catch (error) {
    closeData();
    throw error instanceof ListenError ? new NativeStartError(error.message) : error;
  }
  clock.start();

  return {
    port: door.port,
    status: () => engine.status(platform),
    tick: (time) => engine.scheduled({ scheduledTime: time.getTime() }, platform),
    async stop(): Promise<void> {
      await door.close(GRACE_MS);
      await clock.stop();
      closeData();
    },
  };
}

/**
 * A `log` for NativeOptions that writes the lines of one turn of the event
 * loop together: under load, one write instead of one per request.
 */
export function batchedLog(): (line: string) => void {
  let waiting = "";
  return (line) => {
    if (waiting === "") {
      setImmediate(() => {
        process.stdout.write(waiting);
        waiting = "";
      });
    }
    waiting += `${line}\n`;
  };
}

/**
 * Print what the app logs the way the previous runtime did, so that logs read
 * the same and the test runner finds the errors of each test: an error starts
 * with "✘ [ERROR] " and its other lines are indented under it. Also keeps the
 * process alive when the app throws where nothing catches it, as a Worker does.
 */
export function installConsole(root: string): void {
  const here = [pathToFileURL(root).href + "/", root + "/"];
  const text = (args: unknown[]): string => {
    let out = format(...args);
    for (const prefix of here) out = out.replaceAll(prefix, "");
    return out
      .split("\n")
      .map((line, index) => (index === 0 || /^\s/.test(line) || line === "" ? line : `  ${line}`))
      .join("\n");
  };
  console.error = (...args: unknown[]): void => void process.stderr.write(`✘ [ERROR] ${text(args)}\n`);
  console.warn = (...args: unknown[]): void => void process.stderr.write(`▲ [WARNING] ${text(args)}\n`);
  process.on("uncaughtException", (error) => console.error("Uncaught error:", error));
  process.on("unhandledRejection", (error) => console.error("Uncaught error in a promise:", error));
}
