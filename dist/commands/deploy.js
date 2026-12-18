// Generated from src/commands/deploy.ts by `npm run build`. Edit the source, not this file.
// npm run deploy
// Check the app, publish it to Cloudflare and print its address. Walks through
// the Cloudflare login when needed. For unattended use (CI), set
// CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID in the environment.
import { deploy } from "../tools/cloudflare.js";
import { preflight } from "../tools/cli.js";

preflight();
await deploy({ dryRun: false });
