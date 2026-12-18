// Generated from src/tools/restrict.ts by `npm run build`. Edit the source, not this file.
// Restrict mode: the lock that keeps the app inside sandbox/.
//
// The switch lives in package.json (`redoma.restrict`). Turning it on also
// writes Claude Code deny rules to .claude/settings.json and records a
// fingerprint of every protected file in restrict.lock.json, so
// `npm run restrict status` can tell when one of them changed. The engine
// itself (node_modules/redoma-engine) is one of them.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { PACKAGE, ROOT, rel } from "./cli.js";
import { readPackage, writePackage } from "./project.js";

export const CLAUDE_SETTINGS = join(ROOT, ".claude", "settings.json");
export const RECORD = join(ROOT, "restrict.lock.json");

/** The engine package and the contract. The package's own nested node_modules, if npm made one, is not fingerprinted. */
const PROTECTED_FOLDERS = [rel(PACKAGE), "deps"];
const PROTECTED_FILES = ["package.json", "package-lock.json", "tsconfig.json", "wrangler.jsonc", ".agents/redoma.md", ".gitignore"];
/** Rules from when AGENTS.md and CLAUDE.md were the template's. They are the project's now, so these are taken out wherever they are found. */
const LEGACY_DENY_RULES = ["Edit(/AGENTS.md)", "Edit(/CLAUDE.md)"];

/** What Claude Code may not do while the lock is on. Paths starting with "/" are relative to the project root. */
export const DENY_RULES = [
  "Edit(/node_modules/**)",
  "Edit(/deps/**)",
  ...PROTECTED_FILES.map((file) => `Edit(/${file})`),
  "Edit(/restrict.lock.json)",
  "Edit(/.claude/**)",
  "Edit(/.dev.vars)",
  "Read(/.dev.vars)",
  ...["restrict", "secret", "update"].flatMap((command) => [
    `Bash(npm run ${command} *)`,
    `Bash(npx redoma ${command} *)`,
    `Bash(redoma ${command} *)`,
    `Bash(node ${rel(PACKAGE)}/dist/cli.js ${command} *)`,
  ]),
];

                    
                                                            
                         
 

function readSettings()           {
  if (!existsSync(CLAUDE_SETTINGS)) return {};
  try {
    return JSON.parse(readFileSync(CLAUDE_SETTINGS, "utf8"))            ;
  } catch {
    throw new Error(`${rel(CLAUDE_SETTINGS)} is not valid JSON. Fix or delete it, then run the command again.`);
  }
}

/** Add our deny rules and drop the retired ones, keeping whatever else the file contains. */
export function writeAgentRules()       {
  const settings = readSettings();
  const deny = new Set([...(settings.permissions?.deny ?? []).filter((rule) => !LEGACY_DENY_RULES.includes(rule)), ...DENY_RULES]);
  settings.permissions = { ...settings.permissions, deny: [...deny] };
  mkdirSync(dirname(CLAUDE_SETTINGS), { recursive: true });
  writeFileSync(CLAUDE_SETTINGS, `${JSON.stringify(settings, null, 2)}\n`);
}

/** Remove exactly the rules we added. Deletes the file if nothing else is left in it. */
export function removeAgentRules()       {
  if (!existsSync(CLAUDE_SETTINGS)) return;
  const settings = readSettings();
  const deny = (settings.permissions?.deny ?? []).filter((rule) => !DENY_RULES.includes(rule) && !LEGACY_DENY_RULES.includes(rule));
  if (settings.permissions) {
    if (deny.length > 0) settings.permissions.deny = deny;
    else delete settings.permissions.deny;
    if (Object.keys(settings.permissions).length === 0) delete settings.permissions;
  }
  if (Object.keys(settings).length === 0) {
    rmSync(CLAUDE_SETTINGS);
    if (readdirSync(dirname(CLAUDE_SETTINGS)).length === 0) rmSync(dirname(CLAUDE_SETTINGS), { recursive: true });
  } else {
    writeFileSync(CLAUDE_SETTINGS, `${JSON.stringify(settings, null, 2)}\n`);
  }
}

export function missingAgentRules()           {
  const deny = existsSync(CLAUDE_SETTINGS) ? (readSettings().permissions?.deny ?? []) : [];
  return DENY_RULES.filter((rule) => !deny.includes(rule));
}

/** Every protected file, as project-relative paths. wrangler.jsonc is generated, so it is checked by content elsewhere. */
function protectedFiles()           {
  const files           = [];
  const walk = (directory        )       => {
    for (const entry of readdirSync(directory).sort()) {
      const path = join(directory, entry);
      if (statSync(path).isDirectory()) {
        if (entry !== "node_modules") walk(path);
      }
      else if (path !== RECORD) files.push(rel(path));
    }
  };
  for (const folder of PROTECTED_FOLDERS) if (existsSync(join(ROOT, folder))) walk(join(ROOT, folder));
  for (const file of [...PROTECTED_FILES, rel(CLAUDE_SETTINGS)]) {
    if (file !== "wrangler.jsonc" && existsSync(join(ROOT, file))) files.push(file);
  }
  return files;
}

function fingerprint(file        )         {
  return createHash("sha256").update(readFileSync(join(ROOT, file))).digest("hex");
}

/** Remember what the protected files look like right now. */
export function writeRecord()       {
  const files                         = {};
  for (const file of protectedFiles()) files[file] = fingerprint(file);
  writeFileSync(RECORD, `${JSON.stringify({ note: "Fingerprints of the files restrict mode protects. Written by `npm run restrict on`.", files }, null, 2)}\n`);
}

export function removeRecord()       {
  rmSync(RECORD, { force: true });
}

/** Protected files that differ from the record: changed, deleted or added since the lock was turned on. */
export function changedSinceLock()                       {
  if (!existsSync(RECORD)) return undefined;
  const recorded = (JSON.parse(readFileSync(RECORD, "utf8"))                                     ).files;
  const current = protectedFiles();
  const changes           = [];
  for (const [file, hash] of Object.entries(recorded)) {
    if (!current.includes(file)) changes.push(`${file} (deleted)`);
    else if (fingerprint(file) !== hash) changes.push(`${file} (changed)`);
  }
  for (const file of current) if (!(file in recorded)) changes.push(`${file} (added)`);
  return changes;
}

export function setRestrictFlag(on         )       {
  const pkg = readPackage();
  pkg.redoma = { ...pkg.redoma, restrict: on };
  writePackage(pkg);
}

/** Turn the lock on: flag, agent rules, then the record (last, so it covers the files just written). */
export function lock()       {
  setRestrictFlag(true);
  writeAgentRules();
  writeRecord();
}

export function unlock()       {
  setRestrictFlag(false);
  removeAgentRules();
  removeRecord();
}
