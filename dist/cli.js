#!/usr/bin/env node
// Generated from src/cli.ts by `npm run build`. Edit the source, not this file.
// The `redoma` command. A project's package.json maps its `npm run` scripts
// to it: `npm run dev` runs `redoma dev`, and so on. `npx redoma <command>`
// works too.
//
// This file checks the Node version before anything else is loaded, so an
// old Node gets a plain message instead of a syntax error.
export {};

const [major = 0, minor = 0] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 18)) {
  process.stderr.write(`\nThis project needs Node.js 22.18 or newer. You have ${process.version}.\nInstall the current LTS version from https://nodejs.org, then run this command again.\n\n`);
  process.exit(1);
}

const { COMMANDS } = await import("./tools/project.js");
const name = process.argv[2] ?? "";
// The commands read their own arguments from process.argv[2] onward.
process.argv.splice(2, 1);

if (name === "build") {
  // Wrangler's build step and the project's postinstall: see build.ts.
  await import("./build.js");
} else if (Object.hasOwn(COMMANDS, name)) {
  await import(`./commands/${COMMANDS[name]}.js`);
} else {
  process.stderr.write(`${name ? `✗ Unknown command "${name}".\n` : ""}Commands: ${Object.keys(COMMANDS).join(", ")}.\nRun them as \`npm run <command>\` in your project, for example: npm run dev\n`);
  process.exit(name ? 1 : 0);
}
