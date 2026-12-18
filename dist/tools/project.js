// Generated from src/tools/project.ts by `npm run build`. Edit the source, not this file.
// The project's identity and settings live in package.json: the `name`, the
// dependency on this engine, and a `redoma` block with the restrict switch.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "./cli.js";

export const PACKAGE_JSON = join(ROOT, "package.json");
/** The name the template ships with; `npm run rename` replaces it. */
export const TEMPLATE_NAME = "redoma";
/** This package, as projects depend on it. */
export const ENGINE_NAME = "redoma-engine";
/** Where projects get it from: the engine branch of the template's repository. */
export const ENGINE_SPEC = "github:Moljud-Open-Source/Redoma#engine";
export const TEMPLATE_HOME = "https://github.com/Moljud-Open-Source/Redoma";
/** The manual, as a link that works on GitHub (the copy in node_modules is not committed). */
export const MANUAL_URL = `${TEMPLATE_HOME}/blob/engine/README.md`;

/** `npm run <name>` → `redoma <name>` → dist/commands/<module>.js. */
export const COMMANDS                         = {
  rename: "rename",
  dev: "dev",
  test: "test",
  deploy: "deploy",
  "deploy:check": "deploy-check",
  secret: "secret",
  restrict: "restrict",
  update: "update",
  "service:install": "service-install",
  "service:remove": "service-remove",
  "service:status": "service-status",
  "watcher:install": "watcher-install",
  "watcher:remove": "watcher-remove",
};

/** The scripts a project's package.json needs: one per command, plus the install-time check. */
export function projectScripts()                         {
  const scripts                         = {};
  for (const name of Object.keys(COMMANDS)) scripts[name] = `redoma ${name}`;
  scripts.postinstall = "redoma build install";
  return scripts;
}

                              
               
                          
                                   
                                        
                                           
                                                          
                         
 

export function readPackage(path = PACKAGE_JSON)              {
  return JSON.parse(readFileSync(path, "utf8"))               ;
}

export function writePackage(pkg             , path = PACKAGE_JSON)       {
  writeFileSync(path, `${JSON.stringify(pkg, null, 2)}\n`);
}

export function projectName()         {
  return readPackage().name;
}

export function isRestricted()          {
  return readPackage().redoma?.restrict === true;
}

/** The dependency on this engine as package.json declares it, e.g. "github:Owner/Repo#engine". */
export function engineSpec()                     {
  const pkg = readPackage();
  return pkg.devDependencies?.[ENGINE_NAME] ?? pkg.dependencies?.[ENGINE_NAME];
}

/**
 * A project name is also the Worker name, the systemd unit name and the prefix
 * of the R2 bucket name, so it must satisfy all of them.
 */
export function nameProblem(name        )                     {
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(name)) {
    return "use lowercase letters, digits and dashes only, starting and ending with a letter or digit (for example: my-shop)";
  }
  if (name.length > 50) return "use at most 50 characters";
  return undefined;
}
