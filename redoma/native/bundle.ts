// The app as one JavaScript module. Cloudflare gets the app bundled by
// esbuild (inside Wrangler); Linux bundles it with the same esbuild and the
// same choices, so TypeScript features, imports without extensions and npm
// packages resolve to the same code on both.
import { mkdirSync } from "node:fs";
import { dirname, relative } from "node:path";

export class BundleError extends Error {}

/** Bundle `entry` (sandbox/main.ts) into `output`. `root` is the project folder, for messages. */
export async function bundleApp(entry: string, output: string, root: string): Promise<void> {
  const esbuild = await import("esbuild");
  mkdirSync(dirname(output), { recursive: true });
  try {
    await esbuild.build({
      entryPoints: [entry],
      outfile: output,
      bundle: true,
      format: "esm",
      // What a Worker's bundle picks from an npm package, so both platforms run the same build of it.
      platform: "neutral",
      conditions: ["workerd", "worker", "browser"],
      mainFields: ["browser", "module", "main"],
      target: `node${process.versions.node.split(".")[0]}`,
      external: ["node:*", "cloudflare:*"],
      loader: { ".txt": "text", ".html": "text", ".sql": "text", ".bin": "binary" },
      define: { "process.env.NODE_ENV": '"production"' },
      sourcemap: "inline",
      sourcesContent: false,
      logLevel: "silent",
    });
  } catch (error) {
    const errors = (error as { errors?: { text: string; location?: { file: string; line: number; column: number } | null }[] }).errors;
    if (!errors?.length) throw error;
    const lines = errors.map(({ text, location }) => (location ? `${relative(root, location.file)}:${location.line}:${location.column + 1}  ${text}` : text));
    throw new BundleError(`The app could not be built:\n  ${lines.join("\n  ")}`);
  } finally {
    await esbuild.stop();
  }
}
