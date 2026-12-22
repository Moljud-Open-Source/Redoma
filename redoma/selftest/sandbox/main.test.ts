import type { Tests } from "../deps/testing.ts";

export default function ({ test, assert }: Tests) {
  test("server: params, query, wildcard, static files, 404, 405, HEAD, any-method", async (app) => {
    const echo = (await (await app.fetch("/echo/Ana%20Maria?q=1")).json()) as { name: string; q: string; ip: string };
    assert.equal({ name: echo.name, q: echo.q }, { name: "Ana Maria", q: "1" });
    assert(echo.ip, "the client address header is present");
    assert.equal(await (await app.fetch("/files/a/b/c.txt")).json(), { rest: "a/b/c.txt" });
    assert((await (await app.fetch("/")).text()).includes("fixture page"));
    assert.equal((await app.fetch("/nope")).status, 404);
    const wrong = await app.fetch("/boom");
    assert.equal([wrong.status, wrong.headers.get("allow")], [405, "POST"]);
    const head = await app.fetch("/echo/x", { method: "HEAD" });
    assert.equal([head.status, await head.text()], [200, ""]);
    assert.equal(await (await app.fetch("/any", { method: "PATCH" })).text(), "PATCH");
    assert.equal((await app.fetch("/cookies")).headers.getSetCookie(), ["a=1", "b=2"]);
  });

  test("server: what the app is told about a request", async (app) => {
    type Seen = { url: string; method: string; headers: Record<string, string>; hasBody: boolean; body: string };
    const seen = async (init?: RequestInit, path = "/request?a=b") => (await (await app.fetch(path, init)).json()) as Seen;
    const get = await seen({ headers: [["X-Twice", "1"], ["X-Twice", "2"], ["Cookie", "a=1"]] });
    assert.equal([new URL(get.url).pathname + new URL(get.url).search, get.method, get.hasBody, get.body], ["/request?a=b", "GET", false, ""]);
    assert.equal([get.headers["x-twice"], get.headers.cookie], ["1, 2", "a=1"], "a header sent twice arrives joined");
    assert(get.headers.host && get.headers["cf-connecting-ip"], "host and client address are present");
    assert.equal([get.headers["x-redoma-control"], get.headers["x-redoma-scope"], get.headers.connection], [undefined, undefined, undefined], "the engine's own headers and the connection's stay out");
    const post = await seen({ method: "POST", body: "x=1", headers: { "content-type": "application/x-www-form-urlencoded" } });
    assert.equal([post.method, post.hasBody, post.body, post.headers["content-type"]], ["POST", true, "x=1", "application/x-www-form-urlencoded"]);
    assert.equal((await seen({ method: "DELETE" })).hasBody, true, "only GET and HEAD come without a body");
    const big = "0123456789".repeat(50_000);
    assert.equal((await seen({ method: "PUT", body: big })).body.length, big.length, "a large body arrives whole");
  });

  test("server: how a response is sent", async (app) => {
    // "identity": a compressed answer has no length to speak of.
    const identity = { headers: { "accept-encoding": "identity" } };
    const text = await app.fetch("/any", identity);
    assert.equal([text.headers.get("content-length"), text.headers.get("content-type")], ["3", "text/plain;charset=UTF-8"], "a body of known size carries its length");
    const stream = await app.fetch("/stream", identity);
    assert.equal([stream.headers.get("content-length"), await stream.text()], [null, "piece 1;piece 2;piece 3;"], "a stream is sent as it is written");
    const head = await app.fetch("/stream", { method: "HEAD" });
    assert.equal([head.status, await head.text()], [200, ""]);
    const empty = await app.fetch("/scratch", { method: "DELETE" });
    assert.equal([empty.status, await empty.text()], [204, ""]);
  });

  test("public files: pages, redirects, 404 pages, methods, caching", async (app) => {
    const get = async (path: string, init?: RequestInit) => {
      const response = await app.fetch(path, init);
      return [response.status, response.headers.get("location") ?? (await response.text()).trim()];
    };
    assert.equal(await get("/about"), [200, "<h1>about page</h1>"], "a file wins over a route with the same path");
    assert.equal(await get("/about.html"), [307, "/about"]);
    assert.equal(await get("/about/"), [307, "/about"]);
    assert.equal(await get("/index.html?x=1"), [307, "/?x=1"]);
    assert.equal(await get("/docs"), [307, "/docs/"]);
    assert.equal(await get("/docs/"), [200, "<h1>docs index</h1>"]);
    assert.equal(await get("/docs/index.html"), [307, "/docs/"]);
    assert.equal(await get("/with%20space.txt"), [200, "a b"]);
    assert.equal(await get("/noextension"), [200, "plain"]);
    assert.equal(await get("/deep/../style.css"), [200, "body { margin: 0 }"]);
    assert.equal(await get("/STYLE.css"), [404, "<h1>no such page</h1>"], "paths are case-sensitive, and a miss gets 404.html");
    assert.equal(await get("/deep/er/missing"), [404, "<h1>nothing deep</h1>"], "the nearest 404.html is the one served");
    assert.equal(await get("/404"), [200, "<h1>no such page</h1>"]);
    assert.equal(await get("/echo/x/y"), [404, "<h1>no such page</h1>"]);
    assert.equal(await get("/style.css", { method: "POST" }), [405, ""], "a file is not a route: only GET and HEAD");
    assert.equal(await get("/", { method: "DELETE" }), [405, ""]);
    assert.equal((await get("/style.css/"))[0], 405, "a path that is not the file's goes to the routes");

    const css = await app.fetch("/style.css", { headers: { "accept-encoding": "identity" } });
    assert.equal([css.headers.get("content-type"), css.headers.get("cache-control"), css.headers.get("content-length")], ["text/css; charset=utf-8", "public, max-age=0, must-revalidate", "19"]);
    assert.equal((await app.fetch("/data.json")).headers.get("content-type"), "application/json");
    assert.equal((await app.fetch("/noextension")).headers.get("content-type"), null);
    const etag = css.headers.get("etag")!;
    assert(/^"[0-9a-f]+"$/.test(etag), etag);
    const again = await app.fetch("/style.css", { headers: { "if-none-match": etag } });
    assert.equal([again.status, await again.text(), again.headers.get("etag")], [304, "", etag]);
    assert.equal((await app.fetch("/style.css", { headers: { "if-none-match": '"something-else"' } })).status, 200);
    const head = await app.fetch("/style.css", { method: "HEAD" });
    assert.equal([head.status, await head.text(), head.headers.get("etag")], [200, "", etag]);
  });

  test("databases: values, parameters and several statements behave as on Cloudflare", async (app) => {
    const run = async (sql: string, ...params: (string | number | boolean | null)[]) =>
      (await (await app.fetch("/sql", { method: "POST", body: JSON.stringify({ sql, params }) })).json()) as { rows?: Record<string, unknown>[]; plain?: boolean; error?: string };
    const rows = async (sql: string, ...params: (string | number | boolean | null)[]) => {
      const result = await run(sql, ...params);
      if (!result.rows) throw new Error(`${sql}: ${result.error}`);
      return result.rows;
    };
    const first = await run("SELECT 1 AS a, 2.5 AS b, 'x' AS c, NULL AS d, x'0102' AS e");
    assert.equal(first, { rows: [{ a: 1, b: 2.5, c: "x", d: null, e: { bytes: [1, 2] } }], plain: true });
    // A number is given to SQLite as a float; a column's type decides what is stored.
    assert.equal(await rows("SELECT typeof(?) AS a, typeof(?) AS b, typeof(?) AS c, typeof(?) AS d", 1, 1.5, "s", null), [{ a: "real", b: "real", c: "text", d: "null" }]);
    assert.equal(await rows("INSERT INTO t (n, r, s, x) VALUES (?, ?, ?, ?) RETURNING *", 1, 2, "3", true), [{ id: 1, n: 1, r: 2, s: "3", b: null, x: 1 }]);
    assert.equal(await rows("SELECT typeof(n) AS n, typeof(r) AS r, typeof(s) AS s, typeof(x) AS x FROM t"), [{ n: "integer", r: "real", s: "text", x: "real" }]);
    assert.equal(await rows("SELECT id FROM t LIMIT ? OFFSET ?", 1, 0), [{ id: 1 }]);
    assert.equal(await rows("SELECT -9223372036854775808 AS low, 1e400 AS inf, 0.1 + 0.2 AS sum"), [{ low: -9223372036854776000, inf: null, sum: 0.30000000000000004 }]);
    assert.equal(await rows("SELECT 1 AS a, 2 AS a"), [{ a: 2 }]);
    assert.equal(await rows('SELECT "no such column" AS quoted, \'a\' LIKE \'A\' AS same'), [{ quoted: "no such column", same: 1 }]);
    assert.equal(await rows("SELECT ?1 AS a, ?1 AS b, :name AS c, ?3 AS d", 7, 8, 9), [{ a: 7, b: 7, c: 8, d: 9 }]);
    assert.equal(await rows("SELECT json_extract('{\"a\":5}', '$.a') AS j, '{\"a\":6}' ->> 'a' AS k, sqrt(16) AS m, unixepoch('2020-01-01') AS u"), [{ j: 5, k: 6, m: 4, u: 1577836800 }]);
    assert.equal(await rows("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 3) SELECT sum(i) AS total FROM n"), [{ total: 6 }]);

    // Several statements in one call: all run, the last one gives the rows and takes the parameters.
    assert.equal(await rows("INSERT INTO t (n) VALUES (10); INSERT INTO t (n) VALUES (11); SELECT COUNT(*) AS c FROM t WHERE n >= ?", 10), [{ c: 2 }]);
    assert.equal(await rows("SELECT ';' AS semi; -- a comment; with a semicolon\n SELECT 2 AS b;"), [{ b: 2 }]);
    assert.equal(
      await rows("CREATE TRIGGER copy AFTER INSERT ON parent BEGIN INSERT INTO t (n) VALUES (new.id); UPDATE t SET s = 'copied' WHERE n = new.id; END; INSERT INTO parent (id) VALUES (500); SELECT n, s FROM t WHERE n = 500"),
      [{ n: 500, s: "copied" }],
    );
    assert.equal((await rows("SELECT name FROM sqlite_master WHERE name IN ('parent', 'child') ORDER BY name")).length, 2, "a migration may hold several statements");
    assert.equal((await run("SELECT ? AS a; SELECT 2 AS b", 1)).error, "When executing multiple SQL statements in a single call, only the last statement can have parameters.");
    assert.equal((await run("SELECT ? AS a", 1, 2)).error, "Wrong number of parameter bindings for SQL query.");
    assert.equal((await run("SELECT ? AS a, ? AS b", 1)).error, "Wrong number of parameter bindings for SQL query.");
    assert.equal((await run("-- nothing here")).error, "SQL code did not contain a statement.");

    // Errors name what went wrong the same way.
    const error = async (sql: string) => (await run(sql)).error ?? "(no error)";
    assert.equal(await error("INSERT INTO t (id) VALUES (1)"), "UNIQUE constraint failed: t.id: SQLITE_CONSTRAINT (extended: SQLITE_CONSTRAINT_PRIMARYKEY)");
    assert.equal(await error("INSERT INTO child (parent) VALUES (99)"), "FOREIGN KEY constraint failed: SQLITE_CONSTRAINT (extended: SQLITE_CONSTRAINT_FOREIGNKEY)");
    assert.equal(await error("SELECT * FROM nope"), "no such table: nope: SQLITE_ERROR");
    assert((await error("SELEC 1")).startsWith('near "SELEC": syntax error'));
  });

  test("databases: what a database refuses, and what it allows", async (app) => {
    const error = async (sql: string) =>
      ((await (await app.fetch("/sql", { method: "POST", body: JSON.stringify({ sql }) })).json()) as { error?: string }).error ?? "(no error)";
    for (const sql of ["BEGIN", "COMMIT", "ROLLBACK", "SAVEPOINT s", "BEGIN TRANSACTION; SELECT 1; COMMIT", "  /* c */ begin"]) {
      assert(/SAVEPOINT/.test(await error(sql)), `${sql} is refused: transactions are db.batch`);
    }
    const denied = [
      "ATTACH DATABASE 'other.db' AS other", "DETACH DATABASE other", "CREATE TEMP TABLE scratch (a)", "CREATE TABLE _cf_mine (a)",
      "PRAGMA journal_mode", "PRAGMA journal_mode = DELETE", "PRAGMA user_version = 3", "PRAGMA writable_schema = ON", "PRAGMA database_list",
      "PRAGMA page_size = 8192", "PRAGMA synchronous", "PRAGMA main.cache_size", "pragma /* c */ encoding",
    ];
    for (const sql of denied) assert.equal(await error(sql), "not authorized: SQLITE_AUTH", sql);
    assert.equal(await error("VACUUM"), "cannot VACUUM from within a transaction: SQLITE_ERROR");
    assert.equal(await error("VACUUM INTO 'copy.db'"), "cannot VACUUM from within a transaction: SQLITE_ERROR");
    const allowed = [
      "PRAGMA table_info(t)", "PRAGMA main.table_xinfo(t)", "PRAGMA table_list", "PRAGMA index_list(t)", "PRAGMA foreign_key_list(child)", "PRAGMA foreign_key_check",
      "PRAGMA quick_check", "PRAGMA optimize", "PRAGMA defer_foreign_keys = ON", "PRAGMA foreign_keys", "PRAGMA page_size", "PRAGMA data_version",
      "ANALYZE", "REINDEX", "EXPLAIN QUERY PLAN SELECT * FROM t", "CREATE VIRTUAL TABLE words USING fts5(body)", "CREATE INDEX t_n ON t (n)",
    ];
    for (const sql of allowed) assert.equal(await error(sql), "(no error)", sql);
    const batch = (await (await app.fetch("/sql", { method: "POST", body: JSON.stringify({ sql: "", batch: [["INSERT INTO parent (id) VALUES (?)", 1], ["INSERT INTO child (parent) VALUES (?) RETURNING parent", 1]] }) })).json()) as { batch: unknown };
    assert.equal(batch.batch, [[], [{ parent: 1 }]]);
  });

  test("files: sizes, types, order and overwriting", async (app) => {
    const put = (key: string, body: string, type?: string) => app.fetch(`/blob/${key}`, { method: "PUT", body, headers: type ? { "content-type": type } : {} });
    await put("b/2.txt", "two", "text/plain");
    await put("b/10.txt", "ten", "text/plain");
    await put("a.txt", "first", "text/plain");
    await put("b.txt", "sibling", "text/plain");
    await put("%C3%A9t%C3%A9.txt", "accent", "text/plain");
    const keys = async (prefix: string) => ((await (await app.fetch(`/blobs?prefix=${encodeURIComponent(prefix)}`)).json()) as { key: string }[]).map((file) => file.key);
    assert.equal(await keys(""), ["a.txt", "b.txt", "b/10.txt", "b/2.txt", "été.txt"], "listed in the order of their bytes");
    assert.equal(await keys("b/"), ["b/10.txt", "b/2.txt"]);
    assert.equal(await keys("b"), ["b.txt", "b/10.txt", "b/2.txt"]);
    assert.equal(await keys("é"), ["été.txt"]);
    const first = await app.fetch("/blob/a.txt", { headers: { "accept-encoding": "identity" } });
    assert.equal([first.headers.get("content-length"), first.headers.get("etag")], ["5", '"8b04d5e3775d298e78455efc5ca404d5"'], "the ETag is the MD5 of the content");
    assert(!Number.isNaN(Date.parse(first.headers.get("last-modified") ?? "")));
    await put("a.txt", "second, longer", "text/markdown");
    const second = await app.fetch("/blob/a.txt");
    assert.equal([second.headers.get("content-type"), await second.text()], ["text/markdown", "second, longer"]);
    const plain = await app.fetch("/blob/untyped", { method: "PUT", body: new Uint8Array([0, 255]), headers: { "content-type": "" } });
    assert.equal(plain.status, 201);
    assert.equal((await app.fetch("/blob/untyped")).headers.get("content-type"), "application/octet-stream");
    const big = new Uint8Array(3 * 1024 * 1024).fill(7);
    assert.equal((await app.fetch("/blob/big.bin?as=stream", { method: "PUT", body: big })).status, 201);
    const back = new Uint8Array(await (await app.fetch("/blob/big.bin")).arrayBuffer());
    assert.equal([back.length, back[0], back[back.length - 1]], [big.length, 7, 7], "a large file comes back whole");
    const head = await app.fetch("/blob/big.bin", { method: "HEAD" });
    assert.equal([head.status, await head.text()], [200, ""]);
  });

  test("alarms: get, cancel and replace before anything rings", async (app) => {
    const at = async (key: string) => ((await (await app.fetch(`/alarms/${key}`)).json()) as { at: number | null }).at;
    assert.equal(await at("never-set"), null);
    assert.equal((await app.fetch("/alarms/never-set", { method: "DELETE" })).status, 204, "cancelling nothing is not an error");
    await app.fetch("/alarms/a%2Fb%20c?at=5000", { method: "PUT" });
    assert.equal(await at("a%2Fb%20c"), 5000, "a key may be any text");
    await app.fetch("/alarms/a%2Fb%20c?at=1.9", { method: "PUT" });
    assert.equal(await at("a%2Fb%20c"), 1, "times are whole milliseconds");
  });

  test("server: a thrown error and a non-Response become a 500 with the reason", async (app) => {
    const boom = await app.fetch("/boom", { method: "POST" });
    assert.equal([boom.status, await boom.json()], [500, { error: "exploded on purpose" }]);
    const wrong = await app.fetch("/not-a-response");
    assert.equal(wrong.status, 500);
    assert(((await wrong.json()) as { error: string }).error.includes("instead of a Response"));
  });

  test("databases: insert, booleans, blobs, RETURNING and a fresh database per test", async (app) => {
    const created = await app.fetch("/events", { method: "POST", body: JSON.stringify({ kind: "signup", flag: true }) });
    assert.equal(await created.json(), { id: 1, kind: "signup", big: 1, data: [1, 2, 3] });
    assert.equal(await (await app.fetch("/events")).json(), [{ id: 1, kind: "signup" }]);
  });

  test("databases: batch is all or nothing", async (app) => {
    assert.equal((await app.fetch("/batch", { method: "POST", body: JSON.stringify({ fail: true }) })).status, 500);
    assert.equal(await (await app.fetch("/events")).json(), []);
    assert.equal((await app.fetch("/batch", { method: "POST", body: JSON.stringify({ fail: false }) })).status, 200);
    assert.equal(((await (await app.fetch("/events")).json()) as unknown[]).length, 2);
  });

  test("databases: documented limits (integer precision, undefined parameter)", async (app) => {
    const [row] = (await (await app.fetch("/bigint")).json()) as { big: number; type: string }[];
    assert.equal([row!.big, row!.type], [9007199254740992, "integer"]);
    const bad = await app.fetch("/bad-param", { method: "POST" });
    assert(((await bad.json()) as { error: string }).error.includes("undefined (pass null instead)"));
  });

  test("databases: a second migration is applied to a database that already has data", async (app) => {
    assert.equal(await (await app.fetch("/people/v1", { method: "POST" })).json(), [{ id: 1, name: "Ada" }]);
    assert.equal(await (await app.fetch("/people/v2")).json(), [{ id: 1, name: "Ada", email: "none" }]);
    // The older code keeps working against the newer schema.
    assert.equal((await app.fetch("/people/v1", { method: "POST" })).status, 200);
    const edited = await app.fetch("/people/edited");
    assert.equal(edited.status, 500);
    assert(((await edited.json()) as { error: string }).error.includes("migration 1 was changed after it had already run"));
  });

  test("files: round trip, metadata, unknown-length stream, list, delete", async (app) => {
    assert.equal((await app.fetch("/blob/docs/a.txt", { method: "PUT", body: "hello files", headers: { "content-type": "text/plain" } })).status, 201);
    assert.equal((await app.fetch("/blob/docs/b.bin?as=stream", { method: "PUT", body: new Uint8Array([9, 8, 7]) })).status, 201);
    const a = await app.fetch("/blob/docs/a.txt");
    assert.equal([a.status, a.headers.get("content-type"), await a.text()], [200, "text/plain", "hello files"]);
    assert(a.headers.get("etag"), "an ETag is set");
    assert.equal([...new Uint8Array(await (await app.fetch("/blob/docs/b.bin")).arrayBuffer())], [9, 8, 7]);
    const listed = (await (await app.fetch("/blobs?prefix=docs/")).json()) as { key: string; size: number; uploaded: string }[];
    assert.equal(listed.map((file) => [file.key, file.size]), [["docs/a.txt", 11], ["docs/b.bin", 3]]);
    assert(!Number.isNaN(Date.parse(listed[0]!.uploaded)));
    assert.equal((await app.fetch("/blob/docs/a.txt", { method: "DELETE" })).status, 204);
    assert.equal((await app.fetch("/blob/docs/a.txt")).status, 404);
    assert.equal(((await (await app.fetch("/blobs")).json()) as unknown[]).length, 1);
  });

  test("files: every test starts with empty storage", async (app) => {
    assert.equal(await (await app.fetch("/blobs")).json(), []);
  });

  test("secrets: a missing secret explains how to set it", async (app) => {
    const response = await app.fetch("/secret");
    assert.equal(response.status, 500);
    assert(((await response.json()) as { error: string }).error.includes('Secret "API_KEY" is not set in this test'));
  });

  test("secrets: values come from the test options", { secrets: { API_KEY: "sk-test-123" } }, async (app) => {
    assert.equal(await (await app.fetch("/secret")).json(), { length: 11 });
  });

  const seen: { url: string; method: string; auth: string | null; body: unknown }[] = [];
  test(
    "http: outbound calls are answered by the test's http function",
    {
      secrets: { API_KEY: "sk-test-123" },
      http: async (request) => {
        seen.push({ url: request.url, method: request.method, auth: request.headers.get("authorization"), body: await request.json() });
        return Response.json({ temp: 21 }, { status: 203, headers: { "x-served-by": "mock" } });
      },
    },
    async (app) => {
      assert.equal(await (await app.fetch("/weather")).json(), { status: 203, body: { temp: 21 }, via: "mock" });
      assert.equal(seen, [{ url: "https://weather.example/today?city=Lisbon", method: "POST", auth: "Bearer sk-test-123", body: { units: "c" } }]);
    },
  );

  test("http: without an http function a call fails instead of reaching the network", { secrets: { API_KEY: "x" } }, async (app) => {
    const response = await app.fetch("/weather");
    assert.equal(response.status, 500);
    assert(((await response.json()) as { error: string }).error.includes("tests never reach the network"));
  });

  test("cron: jobs run when their expression matches, and only then", async (app) => {
    await app.runCron("2026-01-05T03:00:00Z"); // a Monday, 03:00: "0 3 * * *" and "*/15 * * * 1-5"
    assert.equal(((await (await app.fetch("/events")).json()) as { kind: string }[]).map((event) => event.kind), ["nightly 2026-01-05T03:00:00.000Z", "weekday-quarter"]);
    await app.runCron("2026-01-04T04:20:00Z"); // a Sunday, 04:20: nothing is due
    assert.equal(((await (await app.fetch("/events")).json()) as unknown[]).length, 2);
    await app.runCron(new Date("2026-01-06T10:45:30Z")); // a Tuesday, 10:45
    assert.equal(((await (await app.fetch("/events")).json()) as unknown[]).length, 3);
  });

  test("alarms: ring at their time, earliest first, once, and a handler can set the next", async (app) => {
    const kinds = async () => ((await (await app.fetch("/events")).json()) as { kind: string }[]).map((event) => event.kind);
    const at = Date.UTC(2031, 0, 1);
    assert.equal(await (await app.fetch(`/alarms/late?at=${at + 5000}`, { method: "PUT" })).json(), { at: at + 5000 });
    await app.fetch(`/alarms/early?at=${at + 1000}`, { method: "PUT" });
    await app.fetch(`/alarms/early?at=${at + 2000}`, { method: "PUT" }); // replaces the first
    await app.fetch(`/alarms/twice?at=${at + 3000}`, { method: "PUT" });
    await app.fetch(`/alarms/gone?at=${at}`, { method: "PUT" });
    assert.equal((await app.fetch("/alarms/gone", { method: "DELETE" })).status, 204);
    assert.equal(await (await app.fetch("/alarms/gone")).json(), { at: null });

    await app.runAlarms(at + 999);
    assert.equal(await kinds(), [], "nothing rings before its time");
    await app.runAlarms(new Date(at + 4000));
    assert.equal(await kinds(), [`ring early ${at + 2000}`, `ring twice ${at + 3000}`, "again twice"]);
    assert.equal(await (await app.fetch("/alarms/early")).json(), { at: null });
    assert.equal(await (await app.fetch("/alarms/twice")).json(), { at: at + 63_000 });
    await app.runAlarms(at + 120_000);
    assert.equal((await kinds()).slice(3), [`ring late ${at + 5000}`, `ring twice ${at + 63_000}`]);
    await app.runAlarms(at + 999_999_999);
    assert.equal((await kinds()).length, 5, "a rung alarm does not ring again");
  });

  test("alarms: a failing handler rejects runAlarms", async (app) => {
    await app.fetch("/alarms/broken?at=1000", { method: "PUT" });
    let message = "";
    await app.runAlarms(2000).catch((error: Error) => (message = error.message));
    assert(message.includes("alarm failed on purpose"), message);
  });

  test("databases: destroy erases the database, and the next query starts it again", async (app) => {
    await app.fetch("/scratch", { method: "POST" });
    assert.equal(await (await app.fetch("/scratch", { method: "POST" })).json(), { notes: 2 });
    assert.equal((await app.fetch("/scratch", { method: "DELETE" })).status, 204);
    assert.equal(await (await app.fetch("/scratch", { method: "POST" })).json(), { notes: 1 });
  });

  test("cron: a failing job rejects runCron", async (app) => {
    let message = "";
    await app.runCron("2026-01-01T12:30:00Z").catch((error: Error) => (message = error.message));
    assert(message.includes("new year job failed"), message);
  });
}
