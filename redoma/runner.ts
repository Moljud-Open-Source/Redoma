// The Linux runner: what the systemd service executes.
//   node redoma/runner.ts PORT
// Serves the app on PORT (all network interfaces) with its data in .data/ and
// the every-minute cron tick, in this one process, on the Node runtime
// (native/). REDOMA_RUNTIME=workerd runs it on Cloudflare's local runtime
// instead, as earlier versions did. Exits non-zero if it cannot serve, so
// systemd restarts it.
import { join } from "node:path";
import { check } from "./tools/checks.ts";
import { DATA, ROOT, STATE, formatProblem, preflight } from "./tools/cli.ts";
import { projectName } from "./tools/project.ts";
import { StartError, engineFor, lock, startRuntime, startTicking } from "./tools/runtime.ts";
import { readLocalSecrets } from "./tools/secrets.ts";

preflight();
const port = Number(process.argv[2]);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error("Usage: node redoma/runner.ts PORT");
  process.exit(2);
}

// The restrict lock applies here too: locked-out code does not get served.
const checked = await check({ types: false, config: "ignore" });
if (checked.problems.length > 0) {
  console.error("Not starting: restrict mode blocks this code.");
  for (const problem of checked.problems) console.error(`  ${formatProblem(problem)}`);
  process.exit(1);
}

/** Wait for SIGTERM or SIGINT, then stop cleanly. */
function untilStopped(stop: () => Promise<void>): void {
  let stopping = false;
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.on(signal, async () => {
      if (stopping) return;
      stopping = true;
      await stop();
      process.exit(0);
    });
  }
}

try {
  if (engineFor("service") === "node") {
    const { quiet } = await import("./native/quiet.ts");
    quiet();
    const { NativeStartError, batchedLog, installConsole, startNative } = await import("./native/serve.ts");
    const release = lock(DATA, "service");
    process.once("exit", release);
    installConsole(ROOT);
    let native;
    try {
      native = await startNative({
        mode: "service",
        root: ROOT,
        name: projectName(),
        dataDir: DATA,
        workDir: join(STATE, "service"),
        listen: { port },
        secrets: readLocalSecrets(),
        log: batchedLog(),
      });
    } catch (error) {
      throw error instanceof NativeStartError ? new StartError(error.message) : error;
    }
    const stopTicking = startTicking(native, (message) => console.error(message));
    const status = native.status();
    console.log(status.ok ? `Serving on port ${port}.` : `Serving on port ${port}, but the app does not start: ${status.error}`);
    untilStopped(async () => {
      stopTicking();
      await native.stop();
    });
  } else {
    const runtime = await startRuntime({ mode: "service", dataDir: DATA, listen: { port }, onLog: (line) => console.log(line) });
    const stopTicking = startTicking(runtime, (message) => console.error(message));
    const status = await runtime.status();
    console.log(status.ok ? `Serving on port ${port}.` : `Serving on port ${port}, but the app does not start: ${status.error}`);
    let stopping = false;
    untilStopped(async () => {
      stopping = true;
      stopTicking();
      await runtime.stop();
    });
    const code = await runtime.exited;
    if (!stopping) {
      console.error(`The runtime stopped unexpectedly (exit code ${code}).`);
      await runtime.stop();
      process.exit(1);
    }
  }
} catch (error) {
  console.error(error instanceof StartError ? error.message : error);
  process.exit(1);
}
