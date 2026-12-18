// Generated from src/commands/update.ts by `npm run build`. Edit the source, not this file.
// npm run update
// Move the project to the newest engine: the `redoma-engine` package from the
// address in package.json (the engine branch of the template's repository).
// Brings deps/, .agents/redoma.md, tsconfig.json and the npm scripts in line
// with it. Never touches sandbox/. Refuses to run over uncommitted changes,
// asks first, and checks the app against the new engine afterwards.
import { spawnSync } from "node:child_process";
import { CLI, fail, preflight, say } from "../tools/cli.js";
import { ENGINE_NAME, ENGINE_SPEC, engineSpec } from "../tools/project.js";
import { confirmByTyping, requireTerminal } from "../tools/prompt.js";
import { finishUpdate, installLatest, installedEngine, latestCommit, syncProjectFiles, uncommitted } from "../tools/update.js";

preflight();

// Second step, started below by the first one, running the engine that was just installed.
if (process.argv[2] === "finish") {
  await finishUpdate(process.argv[3] ?? "");
  process.exit(0);
}

const spec = engineSpec();
if (!spec) fail(`package.json does not list ${ENGINE_NAME}.`, `Add it to devDependencies: "${ENGINE_NAME}": "${ENGINE_SPEC}", then run \`npm install\`.`);

const dirty = uncommitted();
if (dirty.length > 0) {
  process.stderr.write("✗ Not updating: these files have changes that are not committed, and the update would overwrite them:\n");
  for (const file of dirty.slice(0, 20)) process.stderr.write(`  ${file}\n`);
  if (dirty.length > 20) process.stderr.write(`  ...and ${dirty.length - 20} more\n`);
  process.stderr.write("→ Commit them (or discard them with `git checkout`), then run `npm run update` again.\n");
  process.exit(1);
}
requireTerminal("Updating the engine", "it replaces the engine and deps/, so a person has to confirm it.");

const current = installedEngine();
const latest = latestCommit(spec);
if (latest && latest === current.commit) {
  const pending = syncProjectFiles(false);
  if (pending.length === 0) {
    say(`Already up to date: engine ${current.version} (${latest.slice(0, 7)}) is the newest on ${spec}.`);
    process.exit(0);
  }
  // The newest engine is installed (by hand, with npm), but the project's copies of its files are not.
  say(`Engine ${current.version} (${latest.slice(0, 7)}) is the newest, but these files of the project do not match it yet:`);
  for (const line of pending) say(`  ${line}`);
  if (!(await confirmByTyping("Bring them in line with the engine?", "update"))) fail("Cancelled. Nothing was changed.");
  const finished = spawnSync(process.execPath, [CLI, "update", "finish", current.version], { stdio: "inherit" });
  process.exit(finished.status ?? 1);
}
say(`Engine installed: ${current.version}${current.commit ? ` (${current.commit.slice(0, 7)})` : ""}. Newest on ${spec}: ${latest ? latest.slice(0, 7) : "known once npm fetches it"}.`);
say("The update installs it and refreshes deps/, .agents/redoma.md, tsconfig.json and the npm scripts. sandbox/ is not touched.");
if (!(await confirmByTyping("Apply the update?", "update"))) fail("Cancelled. Nothing was changed.");

installLatest(spec);
const finished = spawnSync(process.execPath, [CLI, "update", "finish", current.version], { stdio: "inherit" });
process.exit(finished.status ?? 1);
