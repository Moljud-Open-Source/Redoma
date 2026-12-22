// Fixture app for the engine's self-test: touches every capability in deps/.
// It is copied over sandbox/ in a temporary project by run.ts; it is not part
// of your app.
import type { Deps } from "../deps/index.ts";

export default function main({ server, http, databases, files, secrets, cron, alarms }: Deps) {
  const db = databases.open("main", [
    "CREATE TABLE events (id INTEGER PRIMARY KEY, kind TEXT NOT NULL, big INTEGER, data BLOB)",
  ]);

  // server
  server.route("GET", "/echo/:name", (request, { name }) => {
    const url = new URL(request.url);
    return Response.json({ name, q: url.searchParams.get("q"), ip: request.headers.get("CF-Connecting-IP"), proto: url.protocol });
  });
  server.route("GET", "/files/*", (_request, params) => Response.json({ rest: params["*"] }));
  server.route("POST", "/boom", () => {
    throw new Error("exploded on purpose");
  });
  server.route("GET", "/not-a-response", (() => "text") as never);
  server.route("GET", "/cookies", () => {
    const response = new Response("ok");
    response.headers.append("Set-Cookie", "a=1");
    response.headers.append("Set-Cookie", "b=2");
    return response;
  });
  server.route("*", "/any", (request) => new Response(request.method));
  server.route("*", "/request", async (request) =>
    Response.json({ url: request.url, method: request.method, headers: Object.fromEntries(request.headers), hasBody: request.body !== null, body: await request.text() }),
  );
  server.route("GET", "/stream", () => {
    const encoder = new TextEncoder();
    let sent = 0;
    // Three pieces, a moment apart: a body that is still being written when the response starts.
    return new Response(
      new ReadableStream({
        async pull(controller) {
          await new Promise((resolve) => setTimeout(resolve, 20));
          controller.enqueue(encoder.encode(`piece ${++sent};`));
          if (sent === 3) controller.close();
        },
      }),
      { headers: { "content-type": "text/plain" } },
    );
  });
  // A file of public/ wins over these two routes.
  server.route("GET", "/about", () => new Response("the route, not the file"));
  server.route("POST", "/style.css", () => new Response("the route, not the file"));

  // databases
  server.route("POST", "/events", async (request) => {
    const { kind, flag } = (await request.json()) as { kind: string; flag: boolean };
    const [row] = await db.query("INSERT INTO events (kind, big, data) VALUES (?, ?, ?) RETURNING id, kind, big, data", kind, flag, new Uint8Array([1, 2, 3]).buffer);
    return Response.json({ ...row, data: [...new Uint8Array(row!.data as ArrayBuffer)] });
  });
  server.route("GET", "/events", async () => Response.json(await db.query("SELECT id, kind FROM events ORDER BY id")));
  server.route("POST", "/batch", async (request) => {
    const { fail } = (await request.json()) as { fail: boolean };
    await db.batch([
      ["INSERT INTO events (kind) VALUES (?)", "batch-1"],
      [fail ? "INSERT INTO missing_table VALUES (1)" : "INSERT INTO events (kind) VALUES (?)", ...(fail ? [] : ["batch-2"])],
    ]);
    return new Response("ok");
  });
  server.route("GET", "/bigint", async () => Response.json(await db.query("SELECT 9007199254740993 AS big, typeof(9007199254740993) AS type")));
  // Any statement, to compare what the database does on each runtime.
  const lab = databases.open("lab", [
    "CREATE TABLE t (id INTEGER PRIMARY KEY, n INTEGER, r REAL, s TEXT, b BLOB, x)",
    "CREATE TABLE parent (id INTEGER PRIMARY KEY); CREATE TABLE child (id INTEGER PRIMARY KEY, parent INTEGER REFERENCES parent (id))",
  ]);
  server.route("POST", "/sql", async (request) => {
    const { sql, params = [], batch } = (await request.json()) as { sql: string; params?: (string | number | boolean | null)[]; batch?: [string, ...(string | number | null)[]][] };
    try {
      if (batch) return Response.json({ batch: await lab.batch(batch) });
      const rows = await lab.query(sql, ...params);
      return Response.json({
        rows: rows.map((row) => Object.fromEntries(Object.entries(row).map(([name, value]) => [name, value instanceof ArrayBuffer ? { bytes: [...new Uint8Array(value)] } : value]))),
        plain: rows.every((row) => Object.getPrototypeOf(row) === Object.prototype),
      });
    } catch (error) {
      return Response.json({ error: (error as Error).message });
    }
  });
  server.route("POST", "/bad-param", async () => Response.json(await db.query("SELECT ? AS v", undefined as never)));

  // databases: a schema that grows, as an app's does between two deployments
  const first = ["CREATE TABLE people (id INTEGER PRIMARY KEY, name TEXT NOT NULL)"];
  const v1 = databases.open("evolving", first);
  const v2 = databases.open("evolving", [...first, "ALTER TABLE people ADD COLUMN email TEXT NOT NULL DEFAULT 'none'"]);
  const edited = databases.open("evolving", ["CREATE TABLE people (id INTEGER PRIMARY KEY, fullname TEXT)"]);
  server.route("POST", "/people/v1", async () => Response.json(await v1.query("INSERT INTO people (name) VALUES ('Ada') RETURNING *")));
  server.route("GET", "/people/v2", async () => Response.json(await v2.query("SELECT id, name, email FROM people")));
  server.route("GET", "/people/edited", async () => Response.json(await edited.query("SELECT * FROM people")));

  // files
  server.route("PUT", "/blob/*", async (request, params) => {
    const mode = new URL(request.url).searchParams.get("as");
    const body = mode === "stream" ? new Blob([await request.arrayBuffer()]).stream().pipeThrough(new TransformStream()) : await request.arrayBuffer();
    await files.put(params["*"]!, body, request.headers.get("content-type") ?? undefined);
    return new Response("stored", { status: 201 });
  });
  server.route("GET", "/blob/*", async (_request, params) => (await files.get(params["*"]!)) ?? new Response("missing", { status: 404 }));
  server.route("DELETE", "/blob/*", async (_request, params) => {
    await files.delete(params["*"]!);
    return new Response(null, { status: 204 });
  });
  server.route("GET", "/blobs", async (request) => Response.json(await files.list(new URL(request.url).searchParams.get("prefix") ?? undefined)));

  // secrets + http
  server.route("GET", "/secret", () => Response.json({ length: secrets.get("API_KEY").length }));
  server.route("GET", "/weather", async () => {
    const upstream = await http.fetch("https://weather.example/today?city=Lisbon", {
      method: "POST",
      headers: { authorization: `Bearer ${secrets.get("API_KEY")}` },
      body: JSON.stringify({ units: "c" }),
    });
    return Response.json({ status: upstream.status, body: await upstream.json(), via: upstream.headers.get("x-served-by") });
  });

  // cron
  cron.schedule("0 3 * * *", async (time) => {
    await db.query("INSERT INTO events (kind) VALUES (?)", `nightly ${time.toISOString()}`);
  });
  cron.schedule("*/15 * * * 1-5", async () => {
    await db.query("INSERT INTO events (kind) VALUES ('weekday-quarter')");
  });
  cron.schedule("30 12 1 1 *", () => {
    throw new Error("new year job failed");
  });
  // The real every-minute tick, kept apart from the events the tests count.
  const ticks = databases.open("ticks", ["CREATE TABLE ticks (at TEXT NOT NULL)"]);
  cron.schedule("* * * * *", async (time) => {
    await ticks.query("INSERT INTO ticks (at) VALUES (?)", time.toISOString());
  });
  server.route("GET", "/ticks", async () => Response.json((await ticks.query<{ at: string }>("SELECT at FROM ticks ORDER BY at")).map((tick) => tick.at)));

  // alarms: "twice" rings, records it, and sets itself once more a minute later
  const rings = alarms.handle("ring", async (key, time) => {
    if (key === "broken") throw new Error("alarm failed on purpose");
    if (key.startsWith("flaky")) {
      // Fails twice, then works: the platform must ring it again by itself.
      await db.query("INSERT INTO events (kind) VALUES (?)", `try ${key} ${Date.now()}`);
      const tries = (await db.query("SELECT 1 FROM events WHERE kind LIKE ?", `try ${key} %`)).length;
      if (tries < 3) throw new Error(`flaky alarm, try ${tries}`);
    }
    await db.query("INSERT INTO events (kind) VALUES (?)", `ring ${key} ${time.getTime()}`);
    if (key.startsWith("twice") && !(await db.query("SELECT 1 FROM events WHERE kind = ?", `again ${key}`)).length) {
      await db.query("INSERT INTO events (kind) VALUES (?)", `again ${key}`);
      await rings.set(key, time.getTime() + (key.startsWith("twice-soon") ? 300 : 60_000));
    }
  });
  server.route("PUT", "/alarms/:key", async (request, { key }) => {
    await rings.set(key, Number(new URL(request.url).searchParams.get("at")));
    return Response.json({ at: (await rings.get(key))?.getTime() ?? null });
  });
  server.route("GET", "/alarms/:key", async (_request, { key }) => Response.json({ at: (await rings.get(key))?.getTime() ?? null }));
  server.route("DELETE", "/alarms/:key", async (_request, { key }) => {
    await rings.cancel(key);
    return new Response(null, { status: 204 });
  });

  // databases: one that is destroyed
  const scratch = databases.open("scratch", ["CREATE TABLE notes (text TEXT NOT NULL)"]);
  server.route("POST", "/scratch", async () => {
    const [, [count]] = await scratch.batch([["INSERT INTO notes (text) VALUES ('x')"], ["SELECT COUNT(*) AS notes FROM notes"]]);
    return Response.json(count);
  });
  server.route("DELETE", "/scratch", async () => {
    await scratch.destroy();
    return new Response(null, { status: 204 });
  });
}
