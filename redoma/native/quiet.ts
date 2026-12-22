// Node prints "ExperimentalWarning: SQLite is an experimental feature" the
// moment node:sqlite is loaded. Redoma pins what it uses of it behind
// native/sql.ts and tests it on every change, so the line would only worry
// whoever reads the service's log. Call this before importing anything that
// imports node:sqlite; other warnings still show.
export function quiet(): void {
  const emit = process.emitWarning;
  process.emitWarning = function (warning: string | Error, ...rest: unknown[]): void {
    const text = typeof warning === "string" ? warning : warning.message;
    if (/SQLite is an experimental feature/.test(text)) return;
    (emit as (...args: unknown[]) => void).call(process, warning, ...rest);
  };
}
