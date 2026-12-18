// npm run build            compile src/ into dist/
// npm run build -- --check  fail if dist/ is not what src/ compiles to
//
// Node refuses to run TypeScript from inside node_modules, so the package ships
// dist/: the same files with the types removed and `./x.ts` imports pointed at
// `./x.js`. The engine is written with erasable syntax only, so removing the
// types is all a compile has to do; line numbers stay the same.
// Commit dist/ together with the src/ change it comes from.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = join(ROOT, "src");
const DIST = join(ROOT, "dist");
const checkOnly = process.argv.includes("--check");

function list(directory: string): string[] {
  if (!existsSync(directory)) return [];
  return readdirSync(directory).flatMap((entry) => {
    const path = join(directory, entry);
    return statSync(path).isDirectory() ? list(path) : [path];
  });
}

function compile(source: string, file: string): string {
  const stripped = stripTypeScriptTypes(source, { mode: "strip" });
  const js = stripped.replace(/(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(["'])(\.{1,2}\/[^"'\n]*?)\.ts\2/g, "$1$2$3.js$2");
  const header = `// Generated from src/${relative(SRC, file).split("\\").join("/")} by \`npm run build\`. Edit the source, not this file.\n`;
  return js.startsWith("#!") ? js.replace(/^(#![^\n]*\n)/, `$1${header}`) : header + js;
}

const wanted = new Map<string, string>();
for (const file of list(SRC)) {
  if (!file.endsWith(".ts")) continue;
  const target = join(DIST, relative(SRC, file)).replace(/\.ts$/, ".js");
  wanted.set(target, compile(readFileSync(file, "utf8"), file));
}

if (checkOnly) {
  const stale = [...wanted].filter(([path, content]) => !existsSync(path) || readFileSync(path, "utf8") !== content).map(([path]) => path);
  const extra = list(DIST).filter((path) => !wanted.has(path));
  for (const path of [...stale, ...extra]) console.error(`  ${relative(ROOT, path)}`);
  if (stale.length + extra.length > 0) {
    console.error("✗ dist/ is out of date with src/. Run `npm run build` and commit dist/.");
    process.exit(1);
  }
  console.log("✓ dist/ matches src/.");
} else {
  rmSync(DIST, { recursive: true, force: true });
  for (const [path, content] of wanted) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content, { mode: path.endsWith("cli.js") ? 0o755 : 0o644 });
  }
  console.log(`✓ Compiled ${wanted.size} files into dist/.`);
}
