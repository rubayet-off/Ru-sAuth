import { createHash } from "node:crypto";

import type { ImageFormat, StorageAdapter, StoredFile, UploadTicket } from "../types.ts";

export { s3Storage, signS3Request, sigV4SigningKey, sniffImageFormat, type S3Options } from "./s3.ts";

/* ------------------------------------------------------------------ */
/* Cloudinary                                                          */
/* ------------------------------------------------------------------ */

export interface CloudinaryOptions {
  cloudName: string;
  apiKey: string;
  /** Server-side only. Never send it to the browser. */
  apiSecret: string;
  /**
   * An incoming transformation applied before the file is stored, e.g.
   * "c_limit,w_1024,h_1024" so large photos are scaled down.
   */
  transformation?: string;
  /** Must match the "Signature algorithm" in your Cloudinary settings. Default "sha1". */
  signatureAlgorithm?: "sha1" | "sha256";
  /** For tests. */
  fetch?: typeof fetch;
}

/**
 * Cloudinary's request signature: parameters sorted by name, joined as
 * `a=1&b=2`, followed by the API secret, then hashed. Empty values and
 * file, api_key, cloud_name and resource_type are not signed.
 */
export function cloudinarySignature(
  params: Record<string, string>,
  apiSecret: string,
  algorithm: "sha1" | "sha256" = "sha1",
): string {
  const skip = new Set(["file", "api_key", "cloud_name", "resource_type", "signature"]);
  const toSign = Object.keys(params)
    .filter((name) => !skip.has(name) && params[name] !== "")
    .sort()
    .map((name) => `${name}=${params[name]}`)
    .join("&");

  return createHash(algorithm).update(toSign + apiSecret).digest("hex");
}

/**
 * Profile images on Cloudinary. The browser uploads straight to Cloudinary
 * with a short-lived signature, so files never pass through your server.
 * Cloudinary itself refuses formats outside the allowed list, and RusAuth
 * then asks Cloudinary for the real format and size before using the file.
 *
 * Needs no SDK: signing and API calls use fetch.
 */
export function cloudinaryStorage(options: CloudinaryOptions): StorageAdapter {
  for (const name of ["cloudName", "apiKey", "apiSecret"] as const) {
    if (!options[name]) throw new Error(`[rusauth] cloudinaryStorage needs ${name}.`);
  }
  if (!/^[A-Za-z0-9_-]+$/.test(options.cloudName)) throw new Error("[rusauth] Invalid Cloudinary cloudName.");

  const doFetch = options.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const algorithm = options.signatureAlgorithm ?? "sha1";
  const api = `https://api.cloudinary.com/v1_1/${options.cloudName}`;
  const basic = `Basic ${Buffer.from(`${options.apiKey}:${options.apiSecret}`).toString("base64")}`;

  const sign = (params: Record<string, string>) => cloudinarySignature(params, options.apiSecret, algorithm);
  const seconds = (date: Date) => String(Math.floor(date.getTime() / 1000));

  return {
    async createUpload({ key, formats, now }): Promise<UploadTicket> {
      // Cloudinary accepts a signature for one hour from `timestamp`;
      // RusAuth's own upload id expires sooner.
      const params: Record<string, string> = {
        public_id: key,
        timestamp: seconds(now),
        allowed_formats: formats.join(","),
        overwrite: "false",
        ...(options.transformation ? { transformation: options.transformation } : {}),
      };

      return {
        url: `${api}/image/upload`,
        method: "POST",
        fields: { ...params, api_key: options.apiKey, signature: sign(params) },
        fileField: "file",
      };
    },

    async inspect(key): Promise<StoredFile | null> {
      const path = key.split("/").map(encodeURIComponent).join("/");
      const response = await doFetch(`${api}/resources/image/upload/${path}`, {
        headers: { Authorization: basic, Accept: "application/json" },
      });

      if (response.status === 404) return null;
      if (!response.ok) throw new Error(`[rusauth] Cloudinary lookup failed (HTTP ${response.status}).`);

      const body = (await response.json()) as Record<string, unknown>;
      if (typeof body.secure_url !== "string" || typeof body.format !== "string" || typeof body.bytes !== "number") {
        throw new Error("[rusauth] Unexpected Cloudinary response.");
      }

      return {
        url: body.secure_url,
        format: body.format,
        bytes: body.bytes,
        ...(typeof body.width === "number" ? { width: body.width } : {}),
        ...(typeof body.height === "number" ? { height: body.height } : {}),
      };
    },

    async delete(key): Promise<void> {
      const params = { public_id: key, timestamp: seconds(new Date()), invalidate: "true" };
      const response = await doFetch(`${api}/image/destroy`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body: new URLSearchParams({ ...params, api_key: options.apiKey, signature: sign(params) }).toString(),
      });

      if (!response.ok) throw new Error(`[rusauth] Cloudinary delete failed (HTTP ${response.status}).`);

      const body = (await response.json()) as { result?: unknown };
      if (body.result !== "ok" && body.result !== "not found") {
        throw new Error(`[rusauth] Cloudinary delete failed (${String(body.result)}).`);
      }
    },
  };
}

/* ------------------------------------------------------------------ */
/* Memory (tests)                                                      */
/* ------------------------------------------------------------------ */

/**
 * In-memory storage for tests. `put` stands in for the browser upload,
 * and `failNext` makes the next call fail like a service outage.
 */
export function memoryStorage(): StorageAdapter & {
  files: Map<string, StoredFile>;
  tickets: { key: string; formats: ImageFormat[]; expiresAt: Date }[];
  put(key: string, file: { format: string; bytes: number }): void;
  failNext(): void;
} {
  const files = new Map<string, StoredFile>();
  const tickets: { key: string; formats: ImageFormat[]; expiresAt: Date }[] = [];
  let fail = false;

  const maybeFail = () => {
    if (fail) {
      fail = false;
      throw new Error("storage is down");
    }
  };

  return {
    files,
    tickets,
    put(key, file) {
      files.set(key, { url: `https://files.example.com/${key}.${file.format}`, ...file });
    },
    failNext() {
      fail = true;
    },
    async createUpload({ key, formats, expiresAt }) {
      maybeFail();
      tickets.push({ key, formats, expiresAt });
      return { url: "https://files.example.com/upload", method: "POST", fields: { key }, fileField: "file" };
    },
    async inspect(key) {
      maybeFail();
      return files.get(key) ?? null;
    },
    async delete(key) {
      maybeFail();
      files.delete(key);
    },
  };
}
