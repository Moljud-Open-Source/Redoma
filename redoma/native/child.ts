// The Linux runtime as a child process, for the test runner:
//   REDOMA_NATIVE='{...NativeOptions}' node redoma/native/child.ts
// Prints "Ready on http://127.0.0.1:PORT" once it serves, as the other local
// runtime does, and stops on SIGTERM.
import { quiet } from "./quiet.ts";

quiet();
const { NativeStartError, installConsole, startNative } = await import("./serve.ts");
const options = JSON.parse(process.env.REDOMA_NATIVE ?? "{}") as import("./serve.ts").NativeOptions;
installConsole(options.root);

try {
  const native = await startNative(options);
  console.log(`Ready on http://127.0.0.1:${native.port}`);
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.on(signal, async () => {
      await native.stop();
      process.exit(0);
    });
  }
} catch (error) {
  console.error(error instanceof NativeStartError ? error.message : error);
  process.exit(1);
}
