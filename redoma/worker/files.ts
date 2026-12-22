// deps.files: objects by key. This file holds what is the same everywhere:
// key rules and the response a file becomes. Where the bytes live is the
// platform's business: R2 on Cloudflare (cloudflare.ts), the disk on Linux
// (../native/files.ts).
import type { Files } from "../../deps/files.ts";
import { type Bucket, type FileBody, type Platform, PublicError } from "./platform.ts";

type FileInfo = Awaited<ReturnType<Files["list"]>>[number];

const LIST_LIMIT = 1000;

/** `prefix` keeps the files of each test app apart; it is empty for the real app. */
export function createFiles(platform: Platform, prefix: string): Files {
  const bucket = (): Bucket => {
    const found = platform.bucket();
    if (found) return found;
    throw new PublicError(
      "deps.files is not switched on for this deployment yet. On your computer run `npm run test` " +
        "(it updates wrangler.jsonc), commit the change and publish again. " +
        "The Cloudflare account also needs R2 enabled: dashboard → R2 → follow the one-time setup.",
    );
  };

  const full = (method: string, key: string): string => {
    if (typeof key !== "string" || key === "" || key.length > 900) {
      throw new TypeError(`files.${method}: the key must be a non-empty string of at most 900 characters (got ${JSON.stringify(key)}).`);
    }
    return prefix + key;
  };

  return {
    async put(key: string, body: FileBody, contentType?: string): Promise<void> {
      await bucket().put(full("put", key), body, contentType || undefined);
    },

    async get(key: string): Promise<Response | null> {
      const file = await bucket().get(full("get", key));
      if (!file) return null;
      const headers = new Headers();
      headers.set("content-type", file.contentType || "application/octet-stream");
      headers.set("etag", file.etag);
      headers.set("last-modified", file.uploaded.toUTCString());
      // The length is known, so the client gets Content-Length instead of a chunked body.
      headers.set("content-length", String(file.size));
      return new Response(file.body, { headers });
    },

    async delete(key: string): Promise<void> {
      await bucket().delete(full("delete", key));
    },

    async list(listPrefix = ""): Promise<FileInfo[]> {
      if (typeof listPrefix !== "string") throw new TypeError("files.list: the prefix must be a string.");
      const found = await bucket().list(prefix + listPrefix, LIST_LIMIT);
      return found.map((file) => ({ key: file.name.slice(prefix.length), size: file.size, uploaded: file.uploaded }));
    },
  };
}
