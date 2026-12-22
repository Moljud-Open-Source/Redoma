// The engine's own test. Run it after changing anything in redoma/:
//
//   npm run selftest -w redoma
//
// It builds a throwaway project in a temporary folder the way a real one looks
// (a copy of redoma/ and deps/, package.json and tsconfig.json at the root),
// with a fixture app that uses every capability (selftest/sandbox). Then it
// drives the real commands there: the test runner and the Linux service on
// both local runtimes with the same checks (the proof that the Node runtime
// behaves as Cloudflare's does), the hand-over of data from one to the other,
// Wrangler's own dev and deploy steps, the restrict gates and an update
// (sync/) from a local copy of the repository.
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { STARTER } from "../sync/starter.ts";
import { PROJECT_TSCONFIG, projectScripts } from "../tools/project.ts";

/** redoma/ in the repository this runs from, and the repository itself (for deps/ and node_modules/). */
const ENGINE = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPOSITORY = dirname(ENGINE);
const project = mkdtempSync(join(tmpdir(), "redoma-selftest-"));
const engine = join(project, "redoma");
/** The entry point as the project's npm scripts run it. */
const cli = (...args: string[]) => [join(engine, "cli.js"), ...args];
const runner = join(engine, "runner.ts");
const failures: string[] = [];
let checks = 0;
const children: ChildProcess[] = [];

function expect(condition: unknown, what: string, detail = ""): void {
  checks++;
  if (condition) return;
  failures.push(what);
  console.error(`  ✗ ${what}${detail ? `\n      ${detail.trim().split("\n").slice(-12).join("\n      ")}` : ""}`);
}

function command(args: string[], env: Record<string, string> = {}) {
  const result = spawnSync(process.execPath, args, { cwd: project, encoding: "utf8", env: { ...process.env, ...env } });
  return { code: result.status ?? 1, output: `${result.stdout}${result.stderr}` };
}

const wrangler = (...args: string[]) => command([join(project, "node_modules/wrangler/bin/wrangler.js"), ...args], { NO_COLOR: "1", WRANGLER_SEND_METRICS: "false" });

/** Start a long-running command and wait until its output matches. */
async function start(args: string[], ready: RegExp, env: Record<string, string> = {}): Promise<{ child: ChildProcess; output: () => string }> {
  const child = spawn(process.execPath, args, { cwd: project, env: { ...process.env, NO_COLOR: "1", X_LOCAL_EXPLORER: "false", WRANGLER_SEND_METRICS: "false", ...env } });
  children.push(child);
  let output = "";
  child.stdout!.on("data", (chunk) => (output += chunk));
  child.stderr!.on("data", (chunk) => (output += chunk));
  for (let waited = 0; waited < 90_000 && !ready.test(output) && child.exitCode === null; waited += 100) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!ready.test(output)) throw new Error(`"${args.join(" ")}" did not become ready:\n${output}`);
  return { child, output: () => output };
}

async function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null) return;
  child.kill("SIGTERM");
  await new Promise((resolve) => child.once("exit", resolve));
}

const json = async (url: string, init?: RequestInit): Promise<any> => (await fetch(url, init)).json();

try {
  // ---- a throwaway project with the fixture app --------------------------
  // The engine and the contract, copied as a project holds them. node_modules stays out.
  cpSync(ENGINE, engine, { recursive: true, filter: (path) => !path.includes("node_modules") });
  cpSync(join(REPOSITORY, "deps"), join(project, "deps"), { recursive: true });
  cpSync(join(ENGINE, "selftest/sandbox"), join(project, "sandbox"), { recursive: true });
  writeFileSync(join(project, "tsconfig.json"), PROJECT_TSCONFIG);
  writeFileSync(
    join(project, "package.json"),
    `${JSON.stringify({ name: "redoma-selftest", private: true, type: "module", workspaces: ["redoma"], scripts: projectScripts(), redoma: { restrict: false } }, null, 2)}\n`,
  );
  // The engine's dependencies (Wrangler, TypeScript...), linked from the repository's install instead of installed again.
  mkdirSync(join(project, "node_modules"));
  for (const folder of [join(REPOSITORY, "node_modules"), join(ENGINE, "node_modules")]) {
    if (!existsSync(folder)) continue;
    for (const entry of readdirSync(folder)) {
      if (entry.startsWith(".") || entry === "redoma-engine" || existsSync(join(project, "node_modules", entry))) continue;
      symlinkSync(join(folder, entry), join(project, "node_modules", entry), "dir");
    }
  }

  console.log("1. every capability, through the test runner");
  const tests = command(cli("test"));
  expect(tests.code === 0 && /\d+ tests passed/.test(tests.output), "npm run test passes on the fixture app", tests.output);
  const config = readFileSync(join(project, "wrangler.jsonc"), "utf8");
  expect(config.includes('"r2_buckets"') && config.includes('"* * * * *"'), "wrangler.jsonc gained the R2 binding and the cron trigger because the app uses them");
  expect(config.includes('"assets_navigation_has_no_effect"'), "wrangler.jsonc lets browser page loads reach the app's routes instead of 404.html");

  const onNode = command(cli("test"), { REDOMA_RUNTIME: "node" });
  expect(onNode.code === 0 && /\d+ tests passed/.test(onNode.output), "the same tests pass on the Node runtime (REDOMA_RUNTIME=node)", onNode.output);

  const port = 39000 + (process.pid % 900);
  const base = `http://127.0.0.1:${port}`;
  const kinds = async (): Promise<string[]> => (await json(`${base}/events`)).map((event: { kind: string }) => event.kind);
  const until = async (done: () => Promise<boolean>, limit: number): Promise<boolean> => {
    for (let waited = 0; waited < limit; waited += 250) {
      if (await done()) return true;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    return done();
  };

  /**
   * The service as systemd runs it, on one runtime. Both runtimes get the same
   * checks, in real time: this is what says the Node runtime does everything
   * the Cloudflare one does, timers and schedules included.
   */
  async function linuxRunner(engine: "node" | "workerd"): Promise<void> {
    const env = { REDOMA_RUNTIME: engine };
    const on = (what: string): string => `[${engine}] ${what}`;
    const started = Date.now();
    let served = await start([runner, String(port)], /Serving on port/, env);
    const missing = await json(`${base}/secret`);
    expect(/npm run secret set API_KEY/.test(missing.error) && /Variables and Secrets/.test(missing.error), on("a missing secret names the local command and the dashboard path"), JSON.stringify(missing));
    expect((await json(`${base}/boom`, { method: "POST" })).error === "Internal Server Error", on("outside dev, error details stay out of responses"));
    for (const path of ["/cdn-cgi/local/explorer/api", "/cdn-cgi/handler/scheduled", "/__redoma/status", "/cdn-cgi/local/r2/public/redoma-files/x"]) {
      expect((await fetch(base + path)).status === 404, on(`the front door hides ${path}`));
    }
    const direct = await json(`${base}/echo/x`, { headers: { "CF-Connecting-IP": "6.6.6.6" } });
    expect(direct.ip === "127.0.0.1", on("a client cannot fake its address"), JSON.stringify(direct));
    const proxied = await json(`${base}/echo/x`, { headers: { "X-Forwarded-For": "198.51.100.1, 203.0.113.9", "X-Forwarded-Proto": "https" } });
    expect(proxied.ip === "203.0.113.9" && proxied.proto === "https:", on("a reverse proxy on the same machine is trusted for address and scheme"), JSON.stringify(proxied));
    const inside = await json(`${base}/request`, { headers: { "x-redoma-control": "guess", "x-redoma-scope": "~test/1" } });
    expect(inside.headers["x-redoma-control"] === undefined && inside.headers["x-redoma-scope"] === undefined, on("the engine's own headers never reach the app from outside"), JSON.stringify(inside.headers));

    // Public files and responses, as a browser gets them.
    const page = await fetch(`${base}/about`, { headers: { "accept-encoding": "identity" } });
    expect(page.headers.get("content-type") === "text/html; charset=utf-8" && (await page.text()).includes("about page"), on("a public file is served, before the route of the same path"));
    const moved = await fetch(`${base}/docs/index.html?x=1`, { redirect: "manual" });
    expect(moved.status === 307 && moved.headers.get("location") === "/docs/?x=1", on("an .html address redirects to its clean form"), `${moved.status} ${moved.headers.get("location")}`);
    const lost = await fetch(`${base}/deep/nothing`);
    expect(lost.status === 404 && (await lost.text()).includes("nothing deep"), on("a missing page gets the nearest 404.html"));
    const sized = await fetch(`${base}/any`, { headers: { "accept-encoding": "identity" } });
    expect(sized.headers.get("content-length") === "3", on("a response of known size is sent with its length"), String(sized.headers.get("content-length")));
    const streamed = await fetch(`${base}/stream`, { headers: { "accept-encoding": "identity" } });
    expect(streamed.headers.get("content-length") === null && (await streamed.text()) === "piece 1;piece 2;piece 3;", on("a streamed response arrives whole, in pieces"));

    // A real alarm, kept by the platform: it rings on its own, and its handler sets it once more.
    const soon = Date.now() + 500;
    const twice = `twice-soon-${engine}`;
    await fetch(`${base}/alarms/${twice}?at=${soon}`, { method: "PUT" });
    // And one whose handler fails twice: the platform rings it again, further apart each time.
    const flaky = `flaky-${engine}`;
    await fetch(`${base}/alarms/${flaky}?at=${soon}`, { method: "PUT" });
    const ringsOf = async (key: string): Promise<string[]> => (await kinds()).filter((kind) => kind.startsWith(`ring ${key} `));
    await until(async () => (await ringsOf(twice)).length >= 2, 15_000);
    expect((await ringsOf(twice)).join() === `ring ${twice} ${soon},ring ${twice} ${soon + 300}`, on("an alarm rings on its own at its time, and again after its handler set it"), (await ringsOf(twice)).join());
    expect((await json(`${base}/alarms/${twice}`)).at === null, on("an alarm that rang is no longer pending"));
    expect((await json(`${base}/alarms/${flaky}`)).at === soon, on("an alarm whose handler failed stays pending, for the time it was set"));
    await until(async () => (await ringsOf(flaky)).length >= 1, 30_000);
    const tries = (await kinds()).filter((kind) => kind.startsWith(`try ${flaky} `)).map((kind) => Number(kind.split(" ")[2]));
    expect(
      tries.length === 3 && tries[0]! >= soon && tries[1]! - tries[0]! >= 1500 && tries[2]! - tries[1]! > tries[1]! - tries[0]! && (await ringsOf(flaky)).length === 1,
      on("a failing alarm is tried again by itself, further apart each time, until it works"),
      `tries at +${tries.map((at) => at - soon).join(", +")} ms`,
    );
    expect((await json(`${base}/alarms/${flaky}`)).at === null, on("and is no longer pending once it worked"));

    // The every-minute tick: wait for a minute to turn.
    await until(async () => (await json(`${base}/ticks`)).length > 0, 70_000);
    const ticks: string[] = await json(`${base}/ticks`);
    expect(
      ticks.length > 0 && ticks.every((at) => at.endsWith(":00.000Z") && Date.parse(at) > started - 60_000 && Date.parse(at) <= Date.now()),
      on("cron jobs run by themselves when a minute turns, and are given that minute"),
      ticks.join(),
    );

    await fetch(`${base}/events`, { method: "POST", body: JSON.stringify({ kind: `kept ${engine}`, flag: false }) });
    await fetch(`${base}/blob/kept-${engine}.txt`, { method: "PUT", body: "still here", headers: { "content-type": "text/x-kept" } });
    const far = Date.now() + 90 * 24 * 60 * 60 * 1000;
    await fetch(`${base}/alarms/far-${engine}?at=${far}`, { method: "PUT" });
    const meanwhile = Date.now() + 700;
    await fetch(`${base}/alarms/down-${engine}?at=${meanwhile}`, { method: "PUT" });
    await stop(served.child);
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, meanwhile + 300 - Date.now())));

    writeFileSync(join(project, ".dev.vars"), "API_KEY='pa$$w0rd-${HOME}'\n");
    served = await start([runner, String(port)], /Serving on port/, env);
    expect((await kinds()).includes(`kept ${engine}`), on("database rows survive a restart"));
    const blob = await fetch(`${base}/blob/kept-${engine}.txt`);
    expect((await blob.text()) === "still here" && blob.headers.get("content-type") === "text/x-kept", on("files survive a restart, with their type"));
    expect((await json(`${base}/alarms/far-${engine}`)).at === far, on("a pending alarm survives a restart"));
    expect(await until(async () => (await ringsOf(`down-${engine}`)).length === 1, 15_000), on("an alarm that was due while the app was down rings when it comes back"));
    expect((await json(`${base}/secret`)).length === 16, on("a secret with $ characters reaches the app unchanged"));
    const second = command([runner, String(port + 1)], env);
    expect(second.code !== 0 && /in use by the Linux service/.test(second.output), on("a second runtime refuses to share the data folder"), second.output);
    expect(await until(async () => /GET \/secret 200 OK \(\d+ms\)/.test(served.output()), 3000), on("each request is one line of the log"), served.output());
    await stop(served.child);
    rmSync(join(project, ".dev.vars"));
  }

  console.log("2. the Linux service on Cloudflare's local runtime (as before this version)");
  await linuxRunner("workerd");

  console.log("3. a server that updates: the Node runtime takes over the data the earlier one wrote");
  // Left behind by the earlier runtime: rows, a file, a pending alarm, one due while nothing runs, and a database of three notes.
  let earlier = await start([runner, String(port)], /Serving on port/, { REDOMA_RUNTIME: "workerd" });
  for (let note = 0; note < 3; note++) await fetch(`${base}/scratch`, { method: "POST" });
  const handover = Date.now() + 400;
  await fetch(`${base}/alarms/handover?at=${handover}`, { method: "PUT" });
  const pendingBefore = (await json(`${base}/alarms/far-workerd`)).at;
  await stop(earlier.child);
  await new Promise((resolve) => setTimeout(resolve, 800));

  let taken = await start([runner, String(port)], /Serving on port/);
  expect(/Brought over from the previous runtime: 1 file and \d+ pending alarms/.test(taken.output()), "the first start on the Node runtime says what it brought over", taken.output());
  expect((await kinds()).includes("kept workerd"), "the rows of a database are there, brought over when it is first opened");
  const old = await fetch(`${base}/blob/kept-workerd.txt`);
  expect((await old.text()) === "still here" && old.headers.get("content-type") === "text/x-kept", "the files are there, with their type");
  expect(pendingBefore > Date.now() && (await json(`${base}/alarms/far-workerd`)).at === pendingBefore, "a pending alarm is still pending, for the same time");
  expect(await until(async () => (await kinds()).includes(`ring handover ${handover}`), 15_000), "an alarm that came due between the two runtimes rings");
  expect((await json(`${base}/scratch`, { method: "POST" })).notes === 4, "a database keeps counting where the earlier runtime left it");
  await fetch(`${base}/scratch`, { method: "DELETE" });
  expect((await json(`${base}/scratch`, { method: "POST" })).notes === 1, "destroying a database that was brought over empties it");
  await fetch(`${base}/blob/kept-workerd.txt`, { method: "DELETE" });
  await stop(taken.child);
  taken = await start([runner, String(port)], /Serving on port/);
  expect(!/Brought over/.test(taken.output()), "the data is brought over once");
  expect((await json(`${base}/scratch`, { method: "POST" })).notes === 2, "a destroyed database does not come back from the old data");
  expect((await fetch(`${base}/blob/kept-workerd.txt`)).status === 404, "nor does a deleted file");
  expect(existsSync(join(project, ".data/v3/do")), "the earlier runtime's data is left in place");
  await stop(taken.child);
  earlier = await start([runner, String(port)], /Serving on port/, { REDOMA_RUNTIME: "workerd" });
  expect((await json(`${base}/scratch`, { method: "POST" })).notes === 4, "and the earlier runtime still starts on its own data, untouched");
  await stop(earlier.child);
  rmSync(join(project, ".data"), { recursive: true, force: true });

  console.log("4. the Linux service on the Node runtime (the default)");
  await linuxRunner("node");
  expect(!existsSync(join(project, ".data/v3")) && existsSync(join(project, ".data/databases")) && existsSync(join(project, ".data/files/index.sqlite")), "its data is plain SQLite files and blobs under .data/");

  console.log("5. Wrangler's own commands with the committed config");
  const dry = wrangler("deploy", "--dry-run");
  expect(dry.code === 0 && /env\.FILES/.test(dry.output), "npx wrangler deploy --dry-run builds, with the R2 binding", dry.output);
  const devPort = port + 2;
  const dev = await start([join(project, "node_modules/wrangler/bin/wrangler.js"), "dev", "--port", String(devPort), "--ip", "127.0.0.1", "--persist-to", join(project, ".data-wrangler"), "--show-interactive-dev-session=false"], /Ready on/);
  const at = Date.UTC(2026, 0, 5, 3, 0);
  let fired = await fetch(`http://127.0.0.1:${devPort}/cdn-cgi/local/scheduled?time=${at}`);
  if (fired.status === 404) fired = await fetch(`http://127.0.0.1:${devPort}/cdn-cgi/handler/scheduled?time=${at}`);
  const events = await json(`http://127.0.0.1:${devPort}/events`);
  expect(fired.ok && events.some((event: { kind: string }) => event.kind.startsWith("nightly 2026-01-05T03:00")), "a scheduled event reaches the Worker's scheduled handler and runs the due job", JSON.stringify(events));
  await stop(dev.child);

  console.log("6. restrict mode");
  expect(command(cli("restrict", "on")).code === 0, "restrict on accepts the fixture app");
  expect(command(cli("test")).code === 0, "the fixture app passes with the gates on");
  expect(command(cli("restrict", "status")).code === 0, "restrict status is clean right after locking");

  writeFileSync(join(project, "sandbox/bad.ts"), 'import { readFileSync } from "node:fs";\nexport const leak = readFileSync;\n');
  const badImport = command(cli("test"));
  expect(badImport.code !== 0 && /sandbox\/bad\.ts:1:\d+ {2}restrict mode: import of "node:fs" is not allowed/.test(badImport.output), "a forbidden import fails npm run test with file and line", badImport.output);
  const badDeploy = wrangler("deploy", "--dry-run");
  expect(badDeploy.code !== 0 && /import of "node:fs" is not allowed/.test(badDeploy.output), "the same import fails npx wrangler deploy", badDeploy.output);
  const badInstall = command(cli("build", "install"), { WORKERS_CI: "1" });
  expect(badInstall.code !== 0, "and fails the install-time check on Cloudflare's builders");
  const badRunner = command([runner, String(port + 3)]);
  expect(badRunner.code !== 0 && /restrict mode blocks this code/.test(badRunner.output), "and the Linux runner refuses to serve it", badRunner.output);

  writeFileSync(join(project, "sandbox/bad.ts"), 'export const call = () => fetch("https://example.com");\n');
  const badGlobal = command(cli("test"));
  expect(badGlobal.code !== 0 && /sandbox\/bad\.ts:1:\d+ {2}restrict mode: `fetch` is not available/.test(badGlobal.output), "a forbidden global fails the check", badGlobal.output);
  rmSync(join(project, "sandbox/bad.ts"));

  expect(/needs a person at a terminal/.test(command(cli("restrict", "off")).output), "restrict off refuses without a terminal");
  expect(/needs a person at a terminal/.test(command(cli("secret", "set", "X")).output), "secret set refuses without a terminal");
  writeFileSync(join(engine, "tampered.ts"), "export {};\n");
  const status = command(cli("restrict", "status"));
  expect(status.code !== 0 && /redoma\/tampered\.ts \(added\)/.test(status.output), "restrict status reports a change to the engine in redoma/", status.output);
  rmSync(join(engine, "tampered.ts"));
  expect(command(cli("restrict", "status")).code === 0, "restrict status is clean again once the engine is restored");

  console.log("7. update (sync/)");
  for (const [path, content] of Object.entries(STARTER)) {
    expect(existsSync(join(REPOSITORY, path)) && readFileSync(join(REPOSITORY, path), "utf8") === content, `${path} of the template is the one new projects start with`);
    mkdirSync(dirname(join(project, path)), { recursive: true });
    writeFileSync(join(project, path), content);
  }
  const git = (cwd: string, ...args: string[]) => spawnSync("git", ["-c", "user.name=selftest", "-c", "user.email=selftest@example.com", ...args], { cwd, encoding: "utf8" });
  const sync = ["sync/redoma.ts"];
  expect(/needs this folder to be a git repository/.test(command(sync).output), "an update refuses outside a git repository");
  git(project, "init", "-q");
  writeFileSync(join(project, ".gitignore"), "node_modules\n.wrangler/\n.data*/\n.dev.vars\n");
  writeFileSync(join(project, "sandbox/public/brand.txt"), "mine\n");
  git(project, "add", "-A");
  git(project, "commit", "-qm", "selftest");
  writeFileSync(join(project, "deps/extra.ts"), "export type Extra = string;\n");
  const dirtyUpdate = command(sync);
  expect(dirtyUpdate.code !== 0 && /deps\/extra\.ts/.test(dirtyUpdate.output), "an update refuses while there are uncommitted changes", dirtyUpdate.output);
  rmSync(join(project, "deps/extra.ts"));
  expect(/needs a person at a terminal/.test(command(sync).output), "an update refuses without a terminal");
  expect(/Unknown option "--yes"/.test(command([...sync, "--yes"]).output), "an update refuses options it does not know");
  expect(/now a script in sync/.test(command(cli("update")).output), "the old `update` command points to sync/");

  // A source to update from: a copy of the project with one change of every kind.
  const source = mkdtempSync(join(tmpdir(), "redoma-selftest-source-"));
  try {
    cpSync(project, source, { recursive: true, filter: (path) => !/node_modules|\.git$|\.wrangler|\.data/.test(path.slice(project.length)) });
    writeFileSync(join(source, "deps/added.ts"), "export type Added = string;\n");
    rmSync(join(source, "deps/cron.ts"));
    writeFileSync(join(source, "sandbox/main.ts"), "// theirs\n");
    writeFileSync(join(source, "sandbox/public/brand.txt"), "theirs\n");
    writeFileSync(join(source, "sandbox/public/new.txt"), "theirs\n");
    writeFileSync(join(source, "sync/redoma.ts"), "// theirs\n");
    writeFileSync(join(source, "package.json"), `${JSON.stringify({ name: "theirs", version: "9.9.9", scripts: { added: "x", test: "theirs" }, workspaces: ["redoma", "more"], redoma: { restrict: false, extra: 1 } }, null, 2)}\n`);
    writeFileSync(join(source, "package-lock.json"), `${JSON.stringify({ name: "theirs", packages: { "": { name: "theirs" } } }, null, 2)}\n`);
    git(source, "init", "-q");
    git(source, "add", "-A");
    git(source, "commit", "-qm", "source");

    // plan() and apply() are what `update()` runs between its questions.
    const drive = (options: object, write = false) => {
      const code = `const { plan, apply } = await import(${JSON.stringify(join(engine, "sync/update.ts"))}); const planned = plan(${JSON.stringify({ name: "Test", source, ...options })}, ${JSON.stringify(source)}, "sync/redoma.ts"); if (${write}) apply(planned); console.log(JSON.stringify({ lines: planned.lines, diff: planned.scriptDiff }));`;
      const ran = command(["--input-type=module", "-e", code]);
      try {
        return JSON.parse(ran.output) as { lines: string[]; diff: string };
      } catch {
        return { lines: [ran.output], diff: "" };
      }
    };
    const read = (path: string) => readFileSync(join(project, path), "utf8");
    const packageJson = () => JSON.parse(read("package.json")) as { name: string; version?: string; scripts: Record<string, string>; workspaces: string[]; redoma: Record<string, unknown> };

    const engineOnly = drive({ replace: ["redoma", "deps"], takeFields: { "package.json": ["scripts", "workspaces"] }, never: ["sandbox"] });
    expect(engineOnly.lines.join() === "A deps/added.ts,D deps/cron.ts,M package.json", "the plan lists every file an update changes, and only those", engineOnly.lines.join());
    expect(/theirs/.test(engineOnly.diff), "the plan shows how the source's copy of the script differs", engineOnly.diff);

    drive({ replace: ["redoma", "deps"], takeFields: { "package.json": ["scripts", "workspaces"] }, never: ["sandbox"] }, true);
    expect(existsSync(join(project, "deps/added.ts")) && !existsSync(join(project, "deps/cron.ts")), "replace adds and deletes files to match the source");
    expect(read("sandbox/main.ts") !== "// theirs\n" && read("sync/redoma.ts") === STARTER["sync/redoma.ts"], "never and sync/ are left alone");
    let pkg = packageJson();
    expect(pkg.name === "redoma-selftest" && pkg.scripts.added === "x" && pkg.scripts.test === "theirs" && pkg.scripts.dev === projectScripts().dev && pkg.workspaces.join() === "redoma,more", "takeFields brings only the named fields, and keeps what only this project has in them", JSON.stringify(pkg));
    git(project, "checkout", "-q", "HEAD", "--", ".");
    git(project, "clean", "-fdq");

    const product = { replace: ["sandbox", "package-lock.json"], addOnly: ["sandbox/public"], keepFields: { "package.json": ["name", "redoma"] } };
    const whole = drive(product, true);
    expect(whole.lines.includes("M sandbox/main.ts") && whole.lines.includes("A sandbox/public/new.txt") && !whole.lines.some((line) => line.includes("brand.txt")), "addOnly creates what is missing and overwrites nothing", whole.lines.join());
    expect(read("sandbox/public/brand.txt") === "mine\n" && read("sandbox/main.ts") === "// theirs\n", "the files on disk match the plan");
    pkg = packageJson();
    expect(pkg.name === "redoma-selftest" && pkg.version === "9.9.9" && pkg.redoma.restrict === true && pkg.redoma.extra === 1 && pkg.scripts.test === "theirs", "keepFields takes the file from the source and keeps the named fields", JSON.stringify(pkg));
    expect(JSON.parse(read("package-lock.json")).packages[""].name === "redoma-selftest", "a lock that comes from the source gets this project's name");
    expect(drive(product).lines.length === 0, "a second update finds nothing to change");
    git(project, "checkout", "-q", "HEAD", "--", ".");
    git(project, "clean", "-fdq");
  } finally {
    rmSync(source, { recursive: true, force: true });
  }
} catch (error) {
  failures.push(String(error));
  console.error(error);
} finally {
  for (const child of children) child.kill("SIGKILL");
  rmSync(project, { recursive: true, force: true });
}

if (failures.length > 0) {
  console.error(`\n✗ ${failures.length} of ${checks} checks failed.`);
  process.exit(1);
}
console.log(`\n✓ Self-test passed: ${checks} checks.`);
