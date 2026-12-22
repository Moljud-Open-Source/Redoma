// The app's door on Linux: node:http in, the standard Request and Response
// the app works with, node:http out. It does what Cloudflare's edge does for a
// Worker: it says who is really calling, keeps the engine's own headers and
// routes away from outsiders, and serves the public folder before the routes.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import type { Assets } from "./assets.ts";

export interface DoorOptions {
  port: number;
  /** Leave out to listen on all network interfaces. */
  host?: string;
  handler: (request: Request) => Promise<Response>;
  assets?: Assets;
  /** Requests that carry this token come from the local runner: they may use the control routes and name a test app. */
  token?: string;
  /** Receives one line per request: "GET /path 200 OK (3ms)". */
  log?: (line: string) => void;
}

export interface Door {
  port: number;
  /** Stop accepting, let requests in progress finish (for at most `grace` ms), close. */
  close(grace: number): Promise<void>;
}

export class ListenError extends Error {}

const HIDDEN = /^\/(cdn-cgi|__redoma|__cf_local)(\/|$)/i;
/** Only the engine sets these. */
const INTERNAL = new Set(["x-redoma-control", "x-redoma-scope", "cf-connecting-ip"]);
/** About the connection, not the request: the app never sees them, and never sets them. */
const CONNECTION = new Set(["connection", "keep-alive", "transfer-encoding", "proxy-connection", "upgrade", "te", "trailer"]);
const CONTROL_HEADER = "x-redoma-control";
/** A Host header that is a host, optionally with a port: nothing that could pass for part of the path. */
const HOST = /^([A-Za-z0-9._-]+|\[[0-9A-Fa-f:.]+\])(:\d{1,5})?$/;

export function openDoor(options: DoorOptions): Promise<Door> {
  const server = http.createServer((incoming, outgoing) => {
    const started = Date.now();
    void answer(incoming, options)
      .catch((error: unknown) => {
        console.error("The request could not be handled:", error);
        return new Response("Internal Server Error\n", { status: 500 });
      })
      .then((response) => send(response, incoming, outgoing))
      .catch(() => outgoing.destroy())
      .finally(() => {
        if (!options.log) return;
        const path = (incoming.url ?? "/").split("?")[0]!;
        options.log(`${incoming.method} ${path} ${outgoing.statusCode} ${outgoing.statusMessage ?? ""} (${Date.now() - started}ms)`);
      });
  });

  return new Promise((resolve, reject) => {
    server.once("error", (error: NodeJS.ErrnoException) => {
      reject(new ListenError(error.code === "EADDRINUSE" ? `Port ${options.port} is already in use.` : `Cannot listen on port ${options.port}: ${error.message}`));
    });
    server.listen(options.port, options.host, () => {
      resolve({
        port: (server.address() as AddressInfo).port,
        close: (grace) =>
          new Promise((closed) => {
            server.close(() => closed());
            server.closeIdleConnections();
            setTimeout(() => server.closeAllConnections(), grace).unref();
          }),
      });
    });
  });
}

async function answer(incoming: http.IncomingMessage, options: DoorOptions): Promise<Response> {
  const method = incoming.method ?? "GET";
  let url: URL;
  try {
    // The path is appended, not resolved: "//x" is a path here, not another host.
    const target = incoming.url ?? "/";
    const host = HOST.test(incoming.headers.host ?? "") ? incoming.headers.host : "localhost";
    url = new URL(target.startsWith("/") ? `http://${host}${target}` : target);
  } catch {
    return new Response("Bad request\n", { status: 400 });
  }
  const trusted = options.token !== undefined && incoming.headers[CONTROL_HEADER] === options.token;
  if (!trusted && HIDDEN.test(url.pathname)) return new Response("Not found\n", { status: 404, headers: { "content-type": "text/plain" } });

  const headers = new Headers();
  try {
    for (let i = 0; i < incoming.rawHeaders.length; i += 2) {
      const name = incoming.rawHeaders[i]!.toLowerCase();
      if (CONNECTION.has(name) || (!trusted && INTERNAL.has(name))) continue;
      const value = incoming.rawHeaders[i + 1]!;
      // Cookies sent on several lines are one cookie header; anything else repeated is a list.
      if (name === "cookie" && headers.has(name)) headers.set(name, `${headers.get(name)}; ${value}`);
      else headers.append(name, value);
    }
  } catch {
    return new Response("Bad request\n", { status: 400 });
  }
  const peer = (incoming.socket.remoteAddress ?? "").replace(/^::ffff:/, "");
  const local = peer === "127.0.0.1" || peer === "::1";
  if (!trusted || !headers.has("cf-connecting-ip")) {
    // A reverse proxy on this machine (Caddy, nginx) is trusted to say who the client is.
    const via = local ? (headers.get("x-forwarded-for") ?? "").split(",").pop()?.trim() : undefined;
    headers.set("cf-connecting-ip", via || peer);
  }
  if (!local) headers.delete("x-forwarded-proto");

  const bodiless = method === "GET" || method === "HEAD";
  let request: Request;
  try {
    request = new Request(url, {
      method,
      headers,
      body: bodiless ? undefined : (Readable.toWeb(incoming) as ReadableStream),
      duplex: bodiless ? undefined : "half",
    } as RequestInit);
  } catch {
    return new Response(`${method} is not supported.\n`, { status: 405 });
  }

  const control = trusted && url.pathname.startsWith("/__redoma/");
  if (options.assets && !control) {
    const file = await options.assets.respond(request, url);
    if (file) return file;
  }
  return options.handler(request);
}

async function send(response: Response, incoming: http.IncomingMessage, outgoing: http.ServerResponse): Promise<void> {
  const headers: [string, string][] = [];
  let declared = false;
  response.headers.forEach((value, name) => {
    if (CONNECTION.has(name) || name === "set-cookie") return;
    if (name === "content-length") declared = true;
    headers.push([name, value]);
  });
  for (const cookie of response.headers.getSetCookie()) headers.push(["set-cookie", cookie]);
  const head = (extra: [string, string][] = []): void => {
    const all = [...headers, ...extra];
    if (response.statusText) outgoing.writeHead(response.status, response.statusText, all);
    else outgoing.writeHead(response.status, all);
  };

  const body = incoming.method === "HEAD" ? null : response.body;
  if (!body) {
    if (response.body) void response.body.cancel().catch(() => {});
    // An empty answer says so, except where a body is not allowed at all.
    const bodiless = incoming.method === "HEAD" || response.status === 204 || response.status === 304 || response.status < 200;
    head(declared || bodiless ? [] : [["content-length", "0"]]);
    outgoing.end();
    return;
  }

  const reader = body.getReader();
  outgoing.once("close", () => void reader.cancel().catch(() => {}));
  try {
    const first = await reader.read();
    if (first.done) {
      head(declared ? [] : [["content-length", "0"]]);
      outgoing.end();
      return;
    }
    // A body that was a string or a buffer arrives as one piece: send it with
    // its length. Anything that keeps coming is a stream and goes out in chunks.
    let next = reader.read();
    const settled = await Promise.race([next, new Promise<undefined>((resolve) => setImmediate(resolve, undefined))]);
    if (settled?.done) {
      head(declared ? [] : [["content-length", String(first.value.byteLength)]]);
      outgoing.end(first.value);
      return;
    }
    head();
    let value: Uint8Array = first.value;
    for (;;) {
      if (!outgoing.write(value) && !outgoing.destroyed) await new Promise((resolve) => outgoing.once("drain", resolve).once("close", resolve));
      if (outgoing.destroyed) return;
      const chunk = await next;
      if (chunk.done) break;
      value = chunk.value;
      next = reader.read();
    }
    outgoing.end();
  } catch (error) {
    // The app's stream failed halfway: the client must not take what arrived for the whole answer.
    if (!outgoing.headersSent) throw error;
    outgoing.destroy();
  }
}
