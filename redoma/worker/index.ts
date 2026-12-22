// Worker entry point. Wrangler bundles this file; it wires the sandbox app to
// the Cloudflare platform. Nothing here is specific to one app.
//
// "redoma:app" is the project's sandbox/main.ts: the generated wrangler.jsonc
// maps the name to that file (`alias`), wherever this package is installed.
import main from "redoma:app";
import { createEngine } from "./app.ts";
import { AlarmObject, cloudflare } from "./cloudflare.ts";
import type { Env } from "./env.ts";

export { Database } from "./cloudflare.ts";

const engine = createEngine(main);

/** The Durable Object behind one alarm of `deps.alarms`. It rings into this same app. */
export class Alarm extends AlarmObject {
  protected override ring(name: string, key: string, time: number): Promise<void> {
    return engine.ring(cloudflare(this.env), name, key, time);
  }
}

export default {
  fetch: (request, env) => engine.fetch(request, cloudflare(env)),
  scheduled: (controller, env, ctx) => {
    const run = engine.scheduled(controller, cloudflare(env));
    ctx.waitUntil(run);
    return run;
  },
} satisfies ExportedHandler<Env>;
