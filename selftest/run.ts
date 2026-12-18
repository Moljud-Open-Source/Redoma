// The engine's own test. Run it after changing anything in this package:
//
//   npm run build && npm run selftest
//
// It builds a throwaway project in a temporary folder the way a real one looks
// (deps/, tsconfig.json and package.json at the root, this package installed
// in node_modules/redoma-engine), with a fixture app that uses every
// capability (selftest/sandbox). Then it drives the real commands there: the
// test runner, the Linux runner behind its front door, a restart, Wrangler's
// own dev and deploy steps, and the restrict gates.
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ENGINE = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const project = mkdtempSync(join(tmpdir(), "redoma-selftest-"));
const installed = join(project, "node_modules", "redoma-engine");
/** The `redoma` command as the project's npm scripts run it. */
const cli = (...args: string[]) => [join(installed, "dist", "cli.js"), ...args];
const runner = join(installed, "dist", "runner.js");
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
async function start(args: string[], ready: RegExp): Promise<{ child: ChildProcess; output: () => string }> {
  const child = spawn(process.execPath, args, { cwd: project, env: { ...process.env, NO_COLOR: "1", X_LOCAL_EXPLORER: "false", WRANGLER_SEND_METRICS: "false" } });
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
  console.log("0. the package itself");
  const built = command([join(ENGINE, "scripts/build-dist.ts"), "--check"]);
  expect(built.code === 0, "dist/ is what src/ compiles to (run `npm run build` and commit dist/)", built.output);

  // The package as npm installs it: only the files package.json lists, copied (not linked, like npm does).
  const manifest = JSON.parse(readFileSync(join(ENGINE, "package.json"), "utf8")) as { files: string[] };
  for (const entry of [...manifest.files, "package.json"]) cpSync(join(ENGINE, entry), join(installed, entry), { recursive: true });
  // Its dependencies (Wrangler, TypeScript...) next to it, as npm hoists them.
  for (const entry of readdirSync(join(ENGINE, "node_modules"))) {
    if (entry.startsWith(".")) continue;
    symlinkSync(join(ENGINE, "node_modules", entry), join(project, "node_modules", entry), "dir");
  }
  cpSync(join(ENGINE, "deps"), join(project, "deps"), { recursive: true });
  cpSync(join(ENGINE, "template/tsconfig.json"), join(project, "tsconfig.json"));
  mkdirSync(join(project, ".agents"));
  cpSync(join(ENGINE, "template/redoma.md"), join(project, ".agents/redoma.md"));
  cpSync(join(ENGINE, "selftest/sandbox"), join(project, "sandbox"), { recursive: true });
  writeFileSync(
    join(project, "package.json"),
    `${JSON.stringify({ name: "redoma-selftest", private: true, type: "module", redoma: { restrict: false }, devDependencies: { "redoma-engine": "file:" + ENGINE } }, null, 2)}\n`,
  );

  console.log("1. every capability, through the test runner");
  const tests = command(cli("test"));
  expect(tests.code === 0 && /\d+ tests passed/.test(tests.output), "npm run test passes on the fixture app", tests.output);
  const config = readFileSync(join(project, "wrangler.jsonc"), "utf8");
  expect(config.includes('"r2_buckets"') && config.includes('"* * * * *"'), "wrangler.jsonc gained the R2 binding and the cron trigger because the app uses them");

  console.log("2. the Linux runner: front door, secrets, data that survives a restart");
  const port = 39000 + (process.pid % 900);
  const base = `http://127.0.0.1:${port}`;
  let served = await start([runner, String(port)], /Serving on port/);
  const missing = await json(`${base}/secret`);
  expect(/npm run secret set API_KEY/.test(missing.error) && /Variables and Secrets/.test(missing.error), "a missing secret names the local command and the dashboard path", JSON.stringify(missing));
  expect((await json(`${base}/boom`, { method: "POST" })).error === "Internal Server Error", "outside dev, error details stay out of responses");
  for (const path of ["/cdn-cgi/local/explorer/api", "/cdn-cgi/handler/scheduled", "/__redoma/status", "/cdn-cgi/local/r2/public/redoma-files/x"]) {
    expect((await fetch(base + path)).status === 404, `the front door hides ${path}`);
  }
  const direct = await json(`${base}/echo/x`, { headers: { "CF-Connecting-IP": "6.6.6.6" } });
  expect(direct.ip === "127.0.0.1", "a client cannot fake its address", JSON.stringify(direct));
  const proxied = await json(`${base}/echo/x`, { headers: { "X-Forwarded-For": "198.51.100.1, 203.0.113.9", "X-Forwarded-Proto": "https" } });
  expect(proxied.ip === "203.0.113.9" && proxied.proto === "https:", "a reverse proxy on the same machine is trusted for address and scheme", JSON.stringify(proxied));
  await fetch(`${base}/events`, { method: "POST", body: JSON.stringify({ kind: "kept", flag: false }) });
  await fetch(`${base}/blob/kept.txt`, { method: "PUT", body: "still here" });
  await stop(served.child);

  writeFileSync(join(project, ".dev.vars"), "API_KEY='pa$$w0rd-${HOME}'\n");
  served = await start([runner, String(port)], /Serving on port/);
  expect((await json(`${base}/events`))[0]?.kind === "kept", "database rows survive a restart");
  expect((await (await fetch(`${base}/blob/kept.txt`)).text()) === "still here", "files survive a restart");
  expect((await json(`${base}/secret`)).length === 16, "a secret with $ characters reaches the app unchanged");
  const second = command([runner, String(port + 1)]);
  expect(second.code !== 0 && /in use by the Linux service/.test(second.output), "a second runtime refuses to share the data folder", second.output);
  await stop(served.child);

  console.log("3. Wrangler's own commands with the committed config");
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

  console.log("4. restrict mode");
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
  writeFileSync(join(installed, "dist/tampered.js"), "export {};\n");
  const status = command(cli("restrict", "status"));
  expect(status.code !== 0 && /node_modules\/redoma-engine\/dist\/tampered\.js \(added\)/.test(status.output), "restrict status reports a change to the engine in node_modules", status.output);

  console.log("5. a project whose deps/ drifted from the engine's");
  rmSync(join(installed, "dist/tampered.js"));
  expect(command(cli("restrict", "status")).code === 0, "restrict status is clean again once the engine is restored");
  writeFileSync(join(project, "deps/extra.ts"), "export type Extra = string;\n");
  const drift = command(cli("test"));
  expect(drift.code === 0 && /deps\/ is not the engine's version/.test(drift.output) && /A deps\/extra\.ts|D deps\/extra\.ts/.test(drift.output), "npm run test points out a deps/ that differs from the engine's", drift.output);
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
