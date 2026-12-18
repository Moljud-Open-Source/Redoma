// Generated from src/commands/deploy-check.ts by `npm run build`. Edit the source, not this file.
// npm run deploy:check
// Everything `npm run deploy` does except the upload: type check, restrict
// gates, bundle, configuration. Needs no Cloudflare login.
import { deploy } from "../tools/cloudflare.js";
import { preflight } from "../tools/cli.js";

preflight();
await deploy({ dryRun: true });
