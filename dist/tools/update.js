// Generated from src/tools/update.ts by `npm run build`. Edit the source, not this file.
// `npm run update`: move the project to the latest engine. The engine is the
// `redoma-engine` package, installed from the engine branch of the template's
// repository; package.json says where (`devDependencies`), package-lock.json
// pins the exact commit.
//
// It runs in two steps. The first, in the engine you have today, installs the
// new one with npm. The second runs from the code that was just installed, so
// a new version decides how its own files land in the project: deps/ (the
// contract, which the engine and the sandbox must agree on), the rules for
// agents in .agents/redoma.md, tsconfig.json and the npm scripts. sandbox/,
// README.md, AGENTS.md and CLAUDE.md are never touched.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { CLI, PACKAGE, ROOT, fail, ok, run, say } from "./cli.js";
import { ENGINE_NAME, isRestricted, projectName, projectScripts, readPackage, writePackage } from "./project.js";
import { applyName } from "./rename.js";
import { writeAgentRules, writeRecord } from "./restrict.js";

/** Files of the project that come from the engine: package path → project path. deps/ is a whole folder. */
const SYNCED_FILES                         = {
  "template/redoma.md": ".agents/redoma.md",
  "template/tsconfig.json": "tsconfig.json",
};
const WATCHED = ["deps", ...Object.values(SYNCED_FILES), "package.json", "package-lock.json", "wrangler.jsonc"];

export function undoHint()         {
  const tracked = WATCHED.filter((path) => run("git", ["ls-files", "--", path]).stdout.trim() !== "");
  return `To undo the update: git checkout -- ${tracked.join(" ")} && npm install`;
}

/** Files under the paths the update writes that git sees as modified or untracked. */
export function uncommitted()           {
  const status = run("git", ["status", "--porcelain", "--", ...WATCHED]);
  if (status.code !== 0) fail("`npm run update` needs this folder to be a git repository: git is what lets you review and undo the update.", "Run `git init`, commit your work, then try again.");
  return status.stdout.split("\n").filter((line) => line.trim() !== "").map((line) => line.slice(3));
}

/** The installed engine: its version and, for a git install, the commit package-lock.json pins. */
export function installedEngine()                                       {
  const version = (JSON.parse(readFileSync(join(PACKAGE, "package.json"), "utf8"))                       ).version;
  try {
    const lock = JSON.parse(readFileSync(join(ROOT, "package-lock.json"), "utf8"))                                                        ;
    const resolved = lock.packages?.[`node_modules/${ENGINE_NAME}`]?.resolved ?? "";
    return { version, commit: /#([0-9a-f]{40})$/.exec(resolved)?.[1] };
  } catch {
    return { version };
  }
}

/**
 * The newest commit of a git spec ("github:Owner/Repo#branch", "git+https://...#branch"),
 * or undefined when the spec is not a git one or the remote cannot be asked.
 */
export function latestCommit(spec        )                     {
  const github = /^(?:github:)?([\w.-]+\/[\w.-]+?)(?:\.git)?(?:#(.+))?$/.exec(spec);
  const git = /^git\+(https?:\/\/[^#]+)(?:#(.+))?$/.exec(spec);
  const url = github ? `https://github.com/${github[1]}.git` : git?.[1];
  if (!url) return undefined;
  const ref = (github ? github[2] : git?.[2]) ?? "HEAD";
  if (/^[0-9a-f]{40}$/.test(ref)) return ref;
  const listed = run("git", ["ls-remote", url, ref === "HEAD" ? "HEAD" : `refs/heads/${ref}`, `refs/tags/${ref}`]);
  return listed.code === 0 ? /^([0-9a-f]{40})\s/m.exec(listed.stdout)?.[1] : undefined;
}

/** Step one: let npm fetch the newest engine that the spec in package.json names. */
export function installLatest(spec        )       {
  const installed = run("npm", ["install", "--no-audit", "--no-fund", `${ENGINE_NAME}@${spec}`]);
  if (installed.code !== 0) {
    process.stderr.write(installed.stderr);
    fail("npm could not install the new engine (see above).", `Check your connection and the address in package.json, then run \`npm run update\` again. ${undoHint()}`);
  }
}

function listFiles(folder        )                      {
  const files = new Map                ();
  const walk = (directory        )       => {
    if (!existsSync(directory)) return;
    for (const entry of readdirSync(directory).sort()) {
      const path = join(directory, entry);
      if (statSync(path).isDirectory()) walk(path);
      else files.set(path.slice(folder.length + 1).split("\\").join("/"), readFileSync(path, "utf8"));
    }
  };
  walk(folder);
  return files;
}

/** How the project's deps/ differs from the engine's: "M deps/x.ts", "A ...", "D ...". */
export function depsDrift()           {
  const mine = listFiles(join(ROOT, "deps"));
  const theirs = listFiles(join(PACKAGE, "deps"));
  const lines           = [];
  for (const [path, content] of theirs) {
    if (!mine.has(path)) lines.push(`A deps/${path}`);
    else if (mine.get(path) !== content) lines.push(`M deps/${path}`);
  }
  for (const path of mine.keys()) if (!theirs.has(path)) lines.push(`D deps/${path}`);
  return lines;
}

/**
 * Copy the engine's files into the project. Returns what changed, as "M path" / "A path" / "D path" lines.
 * With `write` false it only reports what it would change: an engine installed by hand
 * (`npm install redoma-engine@...`) brings no files with it until the update copies them.
 */
export function syncProjectFiles(write = true)           {
  const changes = depsDrift();
  if (write && changes.length > 0) {
    rmSync(join(ROOT, "deps"), { recursive: true, force: true });
    cpSync(join(PACKAGE, "deps"), join(ROOT, "deps"), { recursive: true });
  }
  for (const [from, to] of Object.entries(SYNCED_FILES)) {
    const source = join(PACKAGE, from);
    const target = join(ROOT, to);
    if (!existsSync(source)) continue;
    const before = existsSync(target) ? readFileSync(target, "utf8") : undefined;
    if (before === readFileSync(source, "utf8")) continue;
    if (write) {
      mkdirSync(dirname(target), { recursive: true });
      cpSync(source, target);
    }
    changes.push(`${before === undefined ? "A" : "M"} ${to}`);
  }
  // New commands become `npm run` scripts. The project's own scripts stay.
  const pkg = readPackage();
  const scripts = { ...pkg.scripts };
  let added = false;
  for (const [name, command] of Object.entries(projectScripts())) {
    if (scripts[name] === command) continue;
    scripts[name] = command;
    added = true;
  }
  if (added) {
    pkg.scripts = scripts;
    if (write) writePackage(pkg);
    changes.push("M package.json (npm scripts)");
  }
  return changes;
}

/** Step two, run by the freshly installed engine: its files, the name, the lock, then the same checks as `npm run test`. */
export async function finishUpdate(previousVersion        )                {
  const name = projectName();
  const restricted = isRestricted();
  const changes = syncProjectFiles();
  await applyName(name);
  if (restricted) {
    writeAgentRules();
    writeRecord();
  }

  const { version } = installedEngine();
  say(`Engine ${previousVersion === version ? `${version} (newer commit)` : `${previousVersion} → ${version}`}.`);
  for (const line of changes) say(`  ${line}`);
  say("Checking your app against the new engine...");
  const tested = run(process.execPath, [CLI, "test"]);
  if (tested.code !== 0) {
    process.stderr.write(tested.stdout + tested.stderr);
    fail("The update is in place, but your sandbox does not pass against it (see above).", `Adapt sandbox/ to the new deps/ and run \`npm run test\`. ${undoHint()}`);
  }
  ok(`Update complete and your sandbox still passes. Review with \`git diff\`, then commit.${restricted ? " The restrict lock was refreshed." : ""}`);
}
