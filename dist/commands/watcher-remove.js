// Generated from src/commands/watcher-remove.ts by `npm run build`. Edit the source, not this file.
// npm run watcher:remove
// Remove the watcher. The service keeps running the version it has.
import { ok, preflight, say } from "../tools/cli.js";
import { projectName } from "../tools/project.js";
import { removeWatcher, requireSystemd } from "../tools/service.js";

preflight();
requireSystemd();
if (removeWatcher(projectName())) ok("Watcher removed. The service keeps running; update it by hand with `git pull` and `npm run service:install`.");
else say("No watcher is installed.");
