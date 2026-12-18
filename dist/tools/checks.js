// Generated from src/tools/checks.ts by `npm run build`. Edit the source, not this file.
// The checks every path to a running app goes through. `npm run test`,
// `npm run deploy`, `npm run dev`, the Wrangler build step and the Linux
// watcher all call this, with different strictness.
import { analyze } from "./analyze.js";
import {               rel, WRANGLER_CONFIG } from "./cli.js";
import {                syncDeployConfig } from "./config.js";
import { isRestricted, projectName } from "./project.js";
import { depsDrift } from "./update.js";

                               
                                                  
                 
     
                                                                  
                                                                            
     
                                         
 

                              
                      
                                                                 
                  
                      
                     
 

export async function check(options              )                       {
  const restricted = isRestricted();
  const { problems, uses } = await analyze({ types: options.types, restricted });
  const notes           = [];

  if (options.config !== "ignore") {
    const sync = syncDeployConfig(projectName(), uses, options.config === "write");
    if (sync.stale && options.config === "write") {
      notes.push(`wrangler.jsonc was updated (${sync.change}). Commit it with your changes.`);
    } else if (sync.stale) {
      problems.push({
        file: rel(WRANGLER_CONFIG),
        line: 0,
        column: 0,
        message:
          `out of date (${sync.change}): the app changed what it uses since this file was generated. ` +
          "On your computer run `npm run test`, commit the updated wrangler.jsonc and publish again.",
      });
    }
  }
  const drift = depsDrift();
  if (drift.length > 0) {
    notes.push(
      `deps/ is not the engine's version of the contract (${drift.slice(0, 3).join(", ")}${drift.length > 3 ? ", ..." : ""}). ` +
        "The engine implements its own copy: run `npm run update` to bring deps/ in line, or undo the edit.",
    );
  }
  return { problems, notes, restricted, features: uses };
}
