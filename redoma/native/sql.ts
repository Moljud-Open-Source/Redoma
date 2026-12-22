// Running the app's SQL on node:sqlite so that it behaves as it does on a
// Durable Object: the same values come back, the same statements are refused,
// several statements in one string run in order. The rules below were read
// off the Cloudflare runtime, case by case (selftest/sandbox has the cases).
import type { DatabaseSync, StatementSync } from "node:sqlite";
import type { SqlValue } from "../../deps/databases.ts";
import type { Row } from "../worker/platform.ts";

/** One statement of a prepared text. `last` is the one that takes the parameters and gives the rows. */
interface Step {
  statement: StatementSync;
  last: boolean;
}

interface Prepared {
  /** Number of values the text needs. */
  parameters: number;
  steps: Step[];
}

/** Prepared texts kept per connection. An app runs the same few statements over and over. */
export type StatementCache = Map<string, Prepared>;

const CACHE_LIMIT = 200;

/** Run one SQL text, which may hold several statements, and return the rows of the last one. */
export function execute(db: DatabaseSync, cache: StatementCache, sql: string, params: SqlValue[]): Row[] {
  const cached = cache.get(sql);
  if (cached) {
    if (params.length !== cached.parameters) throw new SqlError("Wrong number of parameter bindings for SQL query.");
    let rows: Row[] = [];
    for (const step of cached.steps) rows = run(step, params);
    return rows;
  }

  const scanned = scan(sql);
  if (scanned.early) throw new SqlError("When executing multiple SQL statements in a single call, only the last statement can have parameters.");
  if (params.length !== scanned.parameters) throw new SqlError("Wrong number of parameter bindings for SQL query.");
  if (isBlank(scanned.text)) throw new SqlError("SQL code did not contain a statement.");

  // SQLite compiles the first statement of a text and says how much of it that
  // was: that is how the text is split, triggers and all, without guessing.
  const steps: Step[] = [];
  let rest = scanned.text;
  let rows: Row[] = [];
  let reusable = true;
  while (!isBlank(rest)) {
    refuse(rest);
    let statement: StatementSync;
    try {
      statement = db.prepare(rest);
    } catch (error) {
      throw describe(error);
    }
    statement.setReadBigInts(true);
    rest = rest.slice(statement.sourceSQL.length);
    const step = { statement, last: isBlank(rest) };
    rows = run(step, params);
    steps.push(step);
    // A statement that changes the schema is cheap to compile again and may not compile at all next time.
    if (/^\s*(CREATE|DROP|ALTER)\b/i.test(statement.sourceSQL)) reusable = false;
  }
  if (reusable) {
    if (cache.size >= CACHE_LIMIT) cache.clear();
    cache.set(sql, { parameters: scanned.parameters, steps });
  }
  return rows;
}

function run(step: Step, params: SqlValue[]): Row[] {
  let found: Record<string, unknown>[];
  try {
    found = (step.last ? step.statement.all(...params.map(bindable)) : step.statement.all()) as Record<string, unknown>[];
  } catch (error) {
    throw describe(error);
  }
  if (!step.last) return [];
  const rows: Row[] = new Array(found.length);
  for (let i = 0; i < found.length; i++) {
    const source = found[i]!;
    const row: Row = {};
    for (const name in source) row[name] = readable(source[name]);
    rows[i] = row;
  }
  return rows;
}

function bindable(value: SqlValue): string | number | null | Uint8Array {
  return value instanceof ArrayBuffer ? new Uint8Array(value) : value;
}

/** Integers arrive as BigInt so that large ones do not throw; the app gets numbers, as on Cloudflare. */
function readable(value: unknown): SqlValue {
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (value instanceof Uint8Array) return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength) as ArrayBuffer;
  return value as string | null;
}

/** An error of the database, worded as the app sees it on Cloudflare. */
export class SqlError extends Error {}

const PRIMARY = ["OK", "ERROR", "INTERNAL", "PERM", "ABORT", "BUSY", "LOCKED", "NOMEM", "READONLY", "INTERRUPT", "IOERR", "CORRUPT", "NOTFOUND", "FULL", "CANTOPEN", "PROTOCOL", "EMPTY", "SCHEMA", "TOOBIG", "CONSTRAINT", "MISMATCH", "MISUSE", "NOLFS", "AUTH", "FORMAT", "RANGE", "NOTADB"];
const CONSTRAINT = ["", "CHECK", "COMMITHOOK", "FOREIGNKEY", "FUNCTION", "NOTNULL", "PRIMARYKEY", "TRIGGER", "UNIQUE", "VTAB", "ROWID", "PINNED", "DATATYPE"];

/** "UNIQUE constraint failed: t.id: SQLITE_CONSTRAINT (extended: SQLITE_CONSTRAINT_PRIMARYKEY)", as Cloudflare words it. */
function describe(error: unknown): Error {
  if (error instanceof SqlError) return error;
  const code = (error as { errcode?: unknown }).errcode;
  const text = error instanceof Error ? error.message : String(error);
  if (typeof code !== "number") return new SqlError(text);
  const primary = PRIMARY[code & 0xff];
  if (!primary) return new SqlError(text);
  const extended = (code & 0xff) === 19 ? CONSTRAINT[code >> 8] : undefined;
  return new SqlError(`${text}: SQLITE_${primary}${extended ? ` (extended: SQLITE_CONSTRAINT_${extended})` : ""}`);
}

// ---------------------------------------------------------------------------
// What a Durable Object's SQLite refuses, this one refuses too. It is also
// what keeps a database inside its own file: no ATTACH, no VACUUM INTO.
// ---------------------------------------------------------------------------

const TRANSACTION = new Set(["BEGIN", "COMMIT", "END", "ROLLBACK", "SAVEPOINT", "RELEASE"]);
/** PRAGMAs the app may use. `false`: only to read, never to set. */
const PRAGMAS = new Map<string, boolean>([
  ["table_info", true], ["table_xinfo", true], ["table_list", true], ["index_list", true], ["index_info", true], ["index_xinfo", true],
  ["foreign_key_list", true], ["foreign_key_check", true], ["quick_check", true], ["optimize", true], ["defer_foreign_keys", true],
  ["case_sensitive_like", true], ["ignore_check_constraints", true], ["reverse_unordered_selects", true], ["legacy_alter_table", true],
  ["recursive_triggers", true], ["foreign_keys", true], ["data_version", false], ["page_size", false],
]);

function refuse(statement: string): void {
  const words = leading(statement);
  const first = words[0]?.toUpperCase() ?? "";
  if (TRANSACTION.has(first)) {
    throw new SqlError("BEGIN, COMMIT, ROLLBACK and SAVEPOINT are not available. To run statements as one transaction, all or nothing, pass them to db.batch([...]).");
  }
  if (first === "VACUUM") throw new SqlError("cannot VACUUM from within a transaction: SQLITE_ERROR");
  const denied = (): never => {
    throw new SqlError("not authorized: SQLITE_AUTH");
  };
  if (first === "ATTACH" || first === "DETACH") denied();
  if (first === "CREATE" && /^TEMP(ORARY)?$/i.test(words[1] ?? "")) denied();
  // Names that start with "_cf_" belong to the platform on Cloudflare.
  if ((first === "CREATE" || first === "ALTER") && words.some((word) => /^_cf_/i.test(word))) denied();
  if (first === "PRAGMA") {
    // PRAGMA name, PRAGMA schema.name, PRAGMA name = value, PRAGMA name(value)
    const name = (words[2] === "." ? words[3] : words[1])?.toLowerCase() ?? "";
    const after = words[2] === "." ? words[4] : words[2];
    const writable = PRAGMAS.get(name);
    if (writable === undefined || (!writable && after !== undefined)) denied();
  }
}

// ---------------------------------------------------------------------------
// A scanner that knows just enough SQL: where strings, names and comments are,
// so that a "?" or a ";" inside one is left alone.
// ---------------------------------------------------------------------------

const SPACE = new Set([" ", "\t", "\n", "\f", "\r"]);
const WORD = /[A-Za-z0-9_$\u0080-\uffff]/;

/** Position after the token (string, quoted name, comment or single character) that starts at `at`. */
function skip(sql: string, at: number): number {
  const char = sql[at]!;
  if (char === "'" || char === '"' || char === "`") {
    for (let i = at + 1; i < sql.length; i++) {
      if (sql[i] !== char) continue;
      if (sql[i + 1] === char) i++;
      else return i + 1;
    }
    return sql.length;
  }
  if (char === "[") {
    const end = sql.indexOf("]", at);
    return end < 0 ? sql.length : end + 1;
  }
  if (char === "-" && sql[at + 1] === "-") {
    const end = sql.indexOf("\n", at);
    return end < 0 ? sql.length : end + 1;
  }
  if (char === "/" && sql[at + 1] === "*") {
    const end = sql.indexOf("*/", at + 2);
    return end < 0 ? sql.length : end + 2;
  }
  return at + 1;
}

const isComment = (sql: string, at: number): boolean => (sql[at] === "-" && sql[at + 1] === "-") || (sql[at] === "/" && sql[at + 1] === "*");

/** Nothing left to run: only spaces, comments and semicolons. */
function isBlank(sql: string): boolean {
  for (let at = 0; at < sql.length; ) {
    if (SPACE.has(sql[at]!) || sql[at] === ";") at++;
    else if (isComment(sql, at)) at = skip(sql, at);
    else return false;
  }
  return true;
}

/** The first few tokens of a statement: words, and the punctuation between them. */
function leading(sql: string): string[] {
  const tokens: string[] = [];
  for (let at = 0; at < sql.length && tokens.length < 8; ) {
    const char = sql[at]!;
    if (SPACE.has(char)) at++;
    else if (isComment(sql, at)) at = skip(sql, at);
    else if (WORD.test(char)) {
      let end = at + 1;
      while (end < sql.length && WORD.test(sql[end]!)) end++;
      tokens.push(sql.slice(at, end));
      at = end;
    } else {
      const end = skip(sql, at);
      // A quoted name counts as the name it quotes.
      tokens.push(end - at > 1 ? sql.slice(at + 1, end - 1) : char);
      at = end;
    }
  }
  return tokens;
}

interface Scanned {
  /** The text with every parameter written as ?1, ?2...: node:sqlite binds those by position, named ones included. */
  text: string;
  parameters: number;
  /** A statement before the last one has parameters. */
  early: boolean;
}

/** Number the parameters the way SQLite does: "?" takes the next number, "?5" is 5, a name keeps the number of its first use. */
function scan(sql: string): Scanned {
  let text = "";
  let copied = 0;
  let highest = 0;
  let early = false;
  /** A ";" came after a parameter: any statement that follows makes it an early one. */
  let closed = false;
  const names = new Map<string, number>();
  for (let at = 0; at < sql.length; ) {
    const char = sql[at]!;
    if (SPACE.has(char)) {
      at++;
      continue;
    }
    if (isComment(sql, at)) {
      at = skip(sql, at);
      continue;
    }
    if (closed && char !== ";") early = true;
    if (char === ";") {
      if (highest > 0) closed = true;
      at++;
    } else if (char === "?" || char === ":" || char === "@" || char === "$") {
      let end = at + 1;
      while (end < sql.length && WORD.test(sql[end]!)) end++;
      const name = sql.slice(at, end);
      let index: number;
      if (char === "?" && end === at + 1) index = ++highest;
      else if (char === "?" && /^\?\d+$/.test(name)) index = Number(name.slice(1));
      else if (end === at + 1) {
        // A lone ":" or "@" is not a parameter: leave it for SQLite to complain about.
        at = end;
        continue;
      } else index = names.get(name) ?? names.set(name, highest + 1).get(name)!;
      highest = Math.max(highest, index);
      text += `${sql.slice(copied, at)}?${index}`;
      copied = end;
      at = end;
    } else if (WORD.test(char)) {
      // A whole word at once, so that the "$" inside a name is not taken for a parameter.
      while (at < sql.length && WORD.test(sql[at]!)) at++;
    } else {
      at = skip(sql, at);
    }
  }
  return { text: text + sql.slice(copied), parameters: highest, early };
}
