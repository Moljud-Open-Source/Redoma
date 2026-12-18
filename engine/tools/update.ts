// `npm run update`: replace the template's machinery (engine/, deps/, scripts/,
// its manual in redoma/, its rules for agents and the root files it owns) with
// the latest upstream version. sandbox/ is never touched.
//
// A repository created with "Use this template" shares no history with the
// template, so there is nothing to merge: the template is cloned to a temporary
// folder and those paths are copied over. It runs in two steps. The first, in
// the code you have today, copies the folders. The second runs from the code
// that was just copied in, so a new version decides how its own files land.
//
// README.md, AGENTS.md and CLAUDE.md belong to the project and are never
// replaced. The template keeps its manual in redoma/ and its rules for agents
// in .agents/redoma.md, with the same text in .claude/rules/redoma.md, which
// Claude Code loads on its own. The one exception is a project from before
// that layout, where those root files were still the template's: it is
// converted once (see `migrateLayout`).
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ROOT, fail, ok, run, say } from "./cli.ts";
import { type PackageJson, isRestricted, projectName, readPackage, writePackage } from "./project.ts";
import { applyName, starterAgents, starterReadme } from "./rename.ts";
import { RECORD, writeAgentRules, writeRecord } from "./restrict.ts";

const FOLDERS = ["engine", "deps", "scripts"];
/** The template's manual. Replaced whole like FOLDERS, but not required of a template: older ones do not have it. */
const DOCS_FOLDER = "redoma";
/**
 * Files replaced as they are. package.json is merged and wrangler.jsonc regenerated.
 * The two rule files are copied one by one because .agents/ and .claude/ are the project's folders.
 * README.md, AGENTS.md and CLAUDE.md are the project's and are not here.
 */
const TEMPLATE_FILES = [".agents/redoma.md", ".claude/rules/redoma.md", "tsconfig.json", ".gitignore"];
const WATCHED = [...FOLDERS, DOCS_FOLDER, ...TEMPLATE_FILES, "package.json", "package-lock.json", "wrangler.jsonc"];
/** The manual's place at the root, before it moved to redoma/. */
const OLD_MANUAL = "REDOMA.md";

/** Marks a README.md from before the manual moved to REDOMA.md. */
const OLD_HEADER = "<!-- redoma:header -->";
const PROJECT_START = "<!-- redoma:project -->";
const PROJECT_END = "<!-- /redoma:project -->";

/** Only what the update can have written, and only what git tracks: `git checkout` stops at a path it does not know. */
export function undoHint(): string {
  const touched = [...WATCHED, OLD_MANUAL, "README.md", "AGENTS.md", "CLAUDE.md"];
  const tracked = touched.filter((path) => run("git", ["ls-files", "--", path]).stdout.trim() !== "");
  const added = [...FOLDERS, DOCS_FOLDER, ".agents/redoma.md", ".claude/rules/redoma.md"];
  return `To undo the update: git checkout -- ${tracked.join(" ")} && git clean -fd ${added.join(" ")}`;
}

/** Files under the protected paths that git sees as modified or untracked. */
export function uncommitted(): string[] {
  const status = run("git", ["status", "--porcelain", "--", ...WATCHED]);
  if (status.code !== 0) fail("`npm run update` needs this folder to be a git repository: git is what lets you review and undo the update.", "Run `git init`, commit your work, then try again.");
  return status.stdout.split("\n").filter((line) => line.trim() !== "").map((line) => line.slice(3));
}

/** Clone the template and return where it landed. */
export function fetchTemplate(source: string): string {
  const folder = mkdtempSync(join(tmpdir(), "redoma-update-"));
  const cloned = run("git", ["clone", "--depth", "1", "--quiet", source, folder]);
  if (cloned.code !== 0) {
    rmSync(folder, { recursive: true, force: true });
    fail(`Could not download the template from ${source}: ${cloned.stderr.trim().split("\n").at(-1) ?? "git clone failed"}`, "Check the address in package.json (redoma.template) and your connection, then try again.");
  }
  const looksRight = FOLDERS.every((name) => existsSync(join(folder, name))) && existsSync(join(folder, "package.json"));
  if (!looksRight) {
    rmSync(folder, { recursive: true, force: true });
    fail(`${source} does not look like the template (engine/, deps/ and scripts/ are expected).`, "Check the address in package.json (redoma.template).");
  }
  return folder;
}

function listFiles(base: string, folder: string): Map<string, string> {
  const files = new Map<string, string>();
  const walk = (directory: string): void => {
    if (!existsSync(directory)) return;
    for (const entry of readdirSync(directory)) {
      const path = join(directory, entry);
      if (statSync(path).isDirectory()) walk(path);
      else if (path !== RECORD) files.set(path.slice(base.length + 1).split("\\").join("/"), readFileSync(path, "latin1"));
    }
  };
  walk(join(base, folder));
  return files;
}

/** What the update would change, as "M path" / "A path" / "D path" lines. */
export function changes(template: string): string[] {
  const lines: string[] = [];
  for (const folder of [...FOLDERS, DOCS_FOLDER]) {
    const mine = listFiles(ROOT, folder);
    const theirs = listFiles(template, folder);
    for (const [path, content] of theirs) {
      if (!mine.has(path)) lines.push(`A ${path}`);
      else if (mine.get(path) !== content) lines.push(`M ${path}`);
    }
    for (const path of mine.keys()) if (!theirs.has(path)) lines.push(`D ${path}`);
  }
  for (const file of TEMPLATE_FILES) {
    const theirs = join(template, file);
    if (!existsSync(theirs)) continue;
    const mine = join(ROOT, file);
    if (!existsSync(mine)) lines.push(`A ${file}`);
    else if (readFileSync(mine, "utf8") !== readFileSync(theirs, "utf8")) lines.push(`M ${file}`);
  }
  if (existsSync(join(template, DOCS_FOLDER)) && !existsSync(join(ROOT, DOCS_FOLDER)) && existsSync(join(ROOT, OLD_MANUAL))) lines.push(`D ${OLD_MANUAL}`);
  if (JSON.stringify(mergePackage(readPackage(), readPackage(join(template, "package.json")))) !== JSON.stringify(readPackage())) lines.push("M package.json");
  return lines.sort((a, b) => a.slice(2).localeCompare(b.slice(2)));
}

/**
 * A README.md from when it was the template's manual, rewritten as the project's own:
 * its title, what the project wrote between the `redoma:project` markers, and a pointer
 * to the manual. Null when the file is already the project's.
 */
export function migratedReadme(text: string, name: string): string | null {
  if (!text.includes(OLD_HEADER)) return null;
  const start = text.indexOf(PROJECT_START);
  const end = text.indexOf(PROJECT_END);
  const block = start >= 0 && end > start ? text.slice(start + PROJECT_START.length, end) : "";
  // The block came with a comment explaining it: that is the template's text, not the project's.
  return starterReadme(name, block.replace(/<!-- This block is yours:[^]*?-->/, ""));
}

/** Step one: swap the three folders. */
export function replaceFolders(template: string): void {
  for (const folder of FOLDERS) {
    rmSync(join(ROOT, folder), { recursive: true, force: true });
    cpSync(join(template, folder), join(ROOT, folder), { recursive: true });
  }
  rmSync(RECORD, { force: true });
}

/** The template owns the tooling fields; the project keeps its identity, its own dependencies and its settings. */
function mergePackage(mine: PackageJson, theirs: PackageJson): PackageJson {
  const merged: PackageJson = { ...mine };
  for (const key of ["type", "engines", "scripts", "allowScripts"]) {
    if (theirs[key] !== undefined) merged[key] = theirs[key];
  }
  merged.devDependencies = { ...mine.devDependencies, ...theirs.devDependencies };
  merged.redoma = { ...theirs.redoma, ...mine.redoma, ...(theirs.redoma?.preflight ? { preflight: theirs.redoma.preflight } : {}) };
  return merged;
}

/**
 * A project from before the template's documentation left the root: REDOMA.md was the manual and
 * AGENTS.md the template's rules, replaced by every update. Done once, when redoma/ first arrives:
 * the manual's old copy goes, AGENTS.md becomes the project's starting page, and the project's
 * README.md follows the manual to its new address. Says what it did.
 */
function migrateLayout(name: string): void {
  rmSync(join(ROOT, OLD_MANUAL), { force: true });
  writeFileSync(join(ROOT, "AGENTS.md"), starterAgents(name));
  const claude = join(ROOT, "CLAUDE.md");
  if (!existsSync(claude)) writeFileSync(claude, "@AGENTS.md\n");
  say("The template's documentation moved out of the root. The manual is now redoma/README.md (REDOMA.md was removed), and the rules for agents are in .agents/redoma.md and .claude/rules/redoma.md.");
  say("AGENTS.md and CLAUDE.md are yours from now on, like README.md: no update will touch them again. AGENTS.md was the template's copy of the rules and is now a short starting page for your own instructions. (To see the old one: git diff AGENTS.md)");
  const readme = join(ROOT, "README.md");
  if (existsSync(readme)) {
    const text = readFileSync(readme, "utf8");
    const moved = text.replaceAll(`](${OLD_MANUAL})`, `](${DOCS_FOLDER}/README.md)`).replaceAll(`[${OLD_MANUAL}]`, `[${DOCS_FOLDER}/README.md]`);
    if (moved !== text) {
      writeFileSync(readme, moved);
      say("README.md: the link to REDOMA.md now points to redoma/README.md. Nothing else in it changed.");
    }
  }
}

/** Step two, run by the freshly copied code: the template's files, dependencies, name, lock, then the same checks as `npm run test`. */
export async function finishUpdate(template: string, changed: number): Promise<void> {
  const name = projectName();
  const restricted = isRestricted();
  for (const file of TEMPLATE_FILES) {
    if (!existsSync(join(template, file))) continue;
    mkdirSync(dirname(join(ROOT, file)), { recursive: true });
    cpSync(join(template, file), join(ROOT, file));
  }
  const readme = join(ROOT, "README.md");
  const migrated = existsSync(readme) ? migratedReadme(readFileSync(readme, "utf8"), name) : null;
  if (migrated !== null) {
    writeFileSync(readme, migrated);
    say("README.md was the template's manual. The manual now lives in redoma/README.md, and README.md is yours: it kept your title and your own text, and no update will touch it again. (To see the old one: git diff README.md)");
  }
  if (existsSync(join(template, DOCS_FOLDER))) {
    const oldLayout = !existsSync(join(ROOT, DOCS_FOLDER));
    rmSync(join(ROOT, DOCS_FOLDER), { recursive: true, force: true });
    cpSync(join(template, DOCS_FOLDER), join(ROOT, DOCS_FOLDER), { recursive: true });
    if (oldLayout) migrateLayout(name);
  }
  writePackage(mergePackage(readPackage(), readPackage(join(template, "package.json"))));
  rmSync(template, { recursive: true, force: true });

  const installed = run("npm", ["install", "--no-audit", "--no-fund"]);
  if (installed.code !== 0) {
    process.stderr.write(installed.stderr);
    fail("The update was copied in, but `npm install` failed.", `Fix the error above and run \`npm install\`. ${undoHint()}`);
  }
  await applyName(name);
  if (restricted) {
    writeAgentRules();
    writeRecord();
  }

  say(`Updated ${changed} file${changed === 1 ? "" : "s"}. Checking your app against the new version...`);
  const tested = run(process.execPath, [join(ROOT, "scripts", "test.ts")]);
  if (tested.code !== 0) {
    process.stderr.write(tested.stdout + tested.stderr);
    fail("The update is in place, but your sandbox does not pass against it (see above).", `Adapt sandbox/ to the new deps/ and run \`npm run test\`. ${undoHint()}`);
  }
  ok(`Update complete and your sandbox still passes. Review with \`git diff\`, then commit.${restricted ? " The restrict lock was refreshed." : ""}`);
}
