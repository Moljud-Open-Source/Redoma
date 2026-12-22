// sandbox/public/ served from disk, answering as Cloudflare's static assets
// do with the settings Redoma deploys with: "/about" serves about.html,
// "/about.html" redirects to it, "/docs" redirects to "/docs/", which serves
// docs/index.html, and a path that matches nothing gets the nearest 404.html.
import { createHash } from "node:crypto";
import { createReadStream, readdirSync, statSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { extname, join } from "node:path";
import { Readable } from "node:stream";

/** Content types by extension, as Cloudflare sends them. An extension that is not here gets no Content-Type. */
const TYPES: Record<string, string> = Object.fromEntries(
  (
    "3gp=video/3gpp|7z=application/x-7z-compressed|aac=audio/aac|apng=image/apng|appcache=text/cache-manifest|atom=application/atom+xml|" +
    "avi=video/x-msvideo|avif=image/avif|bin=application/octet-stream|bmp=image/bmp|cjs=application/node|conf=text/plain|" +
    "crt=application/x-x509-ca-cert|css=text/css|csv=text/csv|dmg=application/octet-stream|doc=application/msword|" +
    "docx=application/vnd.openxmlformats-officedocument.wordprocessingml.document|dtd=application/xml-dtd|eot=application/vnd.ms-fontobject|" +
    "epub=application/epub+zip|exe=application/octet-stream|flac=audio/x-flac|geojson=application/geo+json|gif=image/gif|glb=model/gltf-binary|" +
    "gltf=model/gltf+json|gpx=application/gpx+xml|gz=application/gzip|heic=image/heic|htm=text/html|html=text/html|ico=image/vnd.microsoft.icon|" +
    "ics=text/calendar|ini=text/plain|iso=application/octet-stream|jar=application/java-archive|jpeg=image/jpeg|jpg=image/jpeg|js=text/javascript|" +
    "json=application/json|json5=application/json5|jsonld=application/ld+json|jsx=text/jsx|jxl=image/jxl|kml=application/vnd.google-earth.kml+xml|" +
    "less=text/less|log=text/plain|m3u8=application/vnd.apple.mpegurl|m4a=audio/mp4|m4v=video/x-m4v|manifest=text/cache-manifest|map=application/json|" +
    "markdown=text/markdown|md=text/markdown|midi=audio/midi|mjs=text/javascript|mkv=video/x-matroska|mov=video/quicktime|mp3=audio/mpeg|mp4=video/mp4|" +
    "mpd=application/dash+xml|mpeg=video/mpeg|oga=audio/ogg|ogg=audio/ogg|ogv=video/ogg|opus=audio/ogg|otf=font/otf|pdf=application/pdf|" +
    "pem=application/x-x509-ca-cert|php=application/x-httpd-php|png=image/png|ppt=application/vnd.ms-powerpoint|" +
    "pptx=application/vnd.openxmlformats-officedocument.presentationml.presentation|rar=application/vnd.rar|rss=application/rss+xml|rtf=application/rtf|" +
    "scss=text/x-scss|sh=application/x-sh|sql=application/sql|srt=application/x-subrip|svg=image/svg+xml|swf=application/x-shockwave-flash|" +
    "tar=application/x-tar|text=text/plain|tif=image/tiff|tiff=image/tiff|toml=application/toml|ts=video/mp2t|ttf=font/ttf|txt=text/plain|vtt=text/vtt|" +
    "wasm=application/wasm|wav=audio/wav|weba=audio/webm|webm=video/webm|webmanifest=application/manifest+json|webp=image/webp|woff=font/woff|" +
    "woff2=font/woff2|wsdl=application/wsdl+xml|xhtml=application/xhtml+xml|xls=application/vnd.ms-excel|" +
    "xlsx=application/vnd.openxmlformats-officedocument.spreadsheetml.sheet|xml=application/xml|xsl=application/xml|xslt=application/xslt+xml|" +
    "yaml=text/yaml|yml=text/yaml|zip=application/zip"
  )
    .split("|")
    .map((pair) => pair.split("=") as [string, string])
    .map(([extension, type]) => [extension, type.startsWith("text/") ? `${type}; charset=utf-8` : type]),
);

/** Files up to this size are kept in memory once served; larger ones are streamed from disk. */
const STREAM_FROM = 1024 * 1024;
/** How long a file is served from memory before the disk is asked whether it changed. */
const RECHECK_MS = 1000;

interface Asset {
  path: string;
  type: string | undefined;
  /** When the disk was last asked about this file, and what it said. */
  checked?: number;
  mtime?: number;
  size?: number;
  etag?: string;
  bytes?: Buffer;
}

type Found = { serve: Asset } | { redirect: string };

export class Assets {
  /** URL path ("/about.html") to file. Read once, when the app starts: a deployment's files do not change. */
  #files = new Map<string, Asset>();

  constructor(folder: string) {
    const walk = (directory: string, prefix: string): void => {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name);
        const url = `${prefix}/${entry.name}`;
        const kind = entry.isSymbolicLink() ? statSync(path, { throwIfNoEntry: false }) : entry;
        if (kind?.isDirectory()) walk(path, url);
        else if (kind?.isFile()) this.#files.set(url, { path, type: TYPES[extname(entry.name).slice(1).toLowerCase()] });
      }
    };
    walk(folder, "");
  }

  /**
   * Answer a request that names a file of the public folder, or undefined when
   * it names none and the app's routes should have it. A file wins over a
   * route with the same path.
   */
  async respond(request: Request, url: URL): Promise<Response | undefined> {
    const found = this.#find(url.pathname);
    if (!found) return undefined;
    if (request.method !== "GET" && request.method !== "HEAD") return new Response(null, { status: 405 });
    if ("redirect" in found) return new Response(null, { status: 307, headers: { location: encodePath(found.redirect) + url.search } });
    return this.#serve(found.serve, request, 200);
  }

  /** What a path that matched neither a file nor a route gets: the nearest 404.html, or nothing. */
  async notFound(request: Request): Promise<Response> {
    let directory = decodePath(new URL(request.url).pathname) ?? "/";
    while (directory !== "") {
      directory = directory.slice(0, directory.lastIndexOf("/"));
      const page = this.#files.get(`${directory}/404.html`);
      if (page) return this.#serve(page, request, 404);
    }
    return new Response(null, { status: 404 });
  }

  #find(pathname: string): Found | undefined {
    const path = decodePath(pathname);
    if (path === undefined) return undefined;
    const found = this.#resolve(path);
    if (found || !path.includes("//")) return found;
    const tidy = path.replace(/\/+/g, "/");
    return this.#resolve(tidy) ? { redirect: tidy } : undefined;
  }

  #resolve(path: string): Found | undefined {
    const file = (name: string): Asset | undefined => this.#files.get(name);
    const exact = file(path);
    if (path.endsWith("/index.html")) return exact ? { redirect: path.slice(0, -"index.html".length) } : undefined;
    if (path.endsWith("/index")) {
      if (exact) return { serve: exact };
      return file(`${path}.html`) ? { redirect: path.slice(0, -"index".length) } : undefined;
    }
    if (path.endsWith(".html")) {
      if (!exact) return undefined;
      const bare = path.slice(0, -".html".length);
      // "/about.html" is reached as "/about", unless a file is really named "about".
      return file(bare) ? { serve: exact } : { redirect: bare };
    }
    if (path.endsWith("/")) {
      const index = file(`${path}index.html`);
      if (index) return { serve: index };
      return path.length > 1 && file(`${path.slice(0, -1)}.html`) ? { redirect: path.slice(0, -1) } : undefined;
    }
    if (exact) return { serve: exact };
    const page = file(`${path}.html`);
    if (page) return { serve: page };
    return file(`${path}/index.html`) ? { redirect: `${path}/` } : undefined;
  }

  async #serve(asset: Asset, request: Request, status: number): Promise<Response> {
    const now = Date.now();
    if (asset.checked === undefined || now - asset.checked > RECHECK_MS) {
      let info;
      try {
        info = await stat(asset.path);
      } catch {
        return new Response(null, { status: 404 });
      }
      if (asset.etag === undefined || asset.mtime !== info.mtimeMs || asset.size !== info.size) {
        // New, or edited since it was last served: read it again.
        const bytes = info.size <= STREAM_FROM ? await readFile(asset.path) : undefined;
        asset.etag = `"${bytes ? createHash("md5").update(bytes).digest("hex") : await hashFile(asset.path)}"`;
        asset.bytes = bytes;
        asset.mtime = info.mtimeMs;
        asset.size = bytes ? bytes.length : info.size;
      }
      asset.checked = now;
    }
    const headers = new Headers({ "cache-control": "public, max-age=0, must-revalidate", etag: asset.etag! });
    if (asset.type) headers.set("content-type", asset.type);
    if (status === 200 && matches(request.headers.get("if-none-match"), asset.etag!)) return new Response(null, { status: 304, headers });
    headers.set("content-length", String(asset.size));
    if (request.method === "HEAD") return new Response(null, { status, headers });
    return new Response(asset.bytes ?? (Readable.toWeb(createReadStream(asset.path)) as ReadableStream), { status, headers });
  }
}

function hashFile(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("md5");
    createReadStream(path)
      .on("data", (chunk) => hash.update(chunk))
      .on("error", reject)
      .on("end", () => resolve(hash.digest("hex")));
  });
}

function matches(header: string | null, etag: string): boolean {
  if (!header) return false;
  return header.split(",").some((item) => {
    const value = item.trim().replace(/^W\//, "");
    return value === "*" || value === etag;
  });
}

function decodePath(pathname: string): string | undefined {
  try {
    const path = decodeURIComponent(pathname);
    return path.includes("\0") ? undefined : path;
  } catch {
    return undefined;
  }
}

function encodePath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}
