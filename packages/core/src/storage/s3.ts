import { createHash, createHmac } from "node:crypto";

import type { ImageFormat, StorageAdapter, StoredFile, UploadTicket } from "../types.ts";

/* ------------------------------------------------------------------ */
/* AWS Signature Version 4 (no SDK)                                    */
/* ------------------------------------------------------------------ */

const sha256Hex = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
const hmacRaw = (key: Uint8Array | string, value: string) => createHmac("sha256", key).update(value).digest();

/** The SigV4 signing key for one day, region and service. */
export function sigV4SigningKey(secret: string, date: string, region: string, service: string): Buffer {
  const kDate = hmacRaw(`AWS4${secret}`, date);
  const kRegion = hmacRaw(kDate, region);
  const kService = hmacRaw(kRegion, service);
  return hmacRaw(kService, "aws4_request");
}

/** RFC 3986 encoding as AWS wants it (keeps "/" when asked). */
function encode(value: string, keepSlash = false): string {
  const encoded = encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return keepSlash ? encoded.replace(/%2F/g, "/") : encoded;
}

function amzDates(now: Date) {
  const iso = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, ""); // 20130524T000000Z
  return { amzDate: iso, date: iso.slice(0, 8) };
}

/**
 * Signs a request with an Authorization header (SigV4). Returns the headers
 * to send. `path` is the URL path, already in canonical (encoded) form.
 */
export function signS3Request(input: {
  method: string;
  host: string;
  path: string;
  query?: Record<string, string>;
  headers?: Record<string, string>;
  payloadHash?: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  now: Date;
}): Record<string, string> {
  const { amzDate, date } = amzDates(input.now);
  const payloadHash = input.payloadHash ?? sha256Hex("");

  const headers: Record<string, string> = {
    host: input.host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
    ...Object.fromEntries(Object.entries(input.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v.trim()])),
  };

  const names = Object.keys(headers).sort();
  const canonicalHeaders = names.map((name) => `${name}:${headers[name]}\n`).join("");
  const signedHeaders = names.join(";");
  const canonicalQuery = Object.keys(input.query ?? {})
    .sort()
    .map((k) => `${encode(k)}=${encode(input.query![k]!)}`)
    .join("&");

  const canonicalRequest = [input.method, input.path, canonicalQuery, canonicalHeaders, signedHeaders, payloadHash].join("\n");
  const scope = `${date}/${input.region}/s3/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256Hex(canonicalRequest)].join("\n");
  const signature = createHmac("sha256", sigV4SigningKey(input.secretAccessKey, date, input.region, "s3"))
    .update(stringToSign)
    .digest("hex");

  const { host: _host, ...rest } = headers;
  return {
    ...rest,
    authorization: `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}

/* ------------------------------------------------------------------ */
/* File type from the first bytes (never trust the browser's type)     */
/* ------------------------------------------------------------------ */

export function sniffImageFormat(bytes: Uint8Array): string | null {
  const b = (i: number) => bytes[i] ?? -1;
  const ascii = (start: number, text: string) => [...text].every((c, i) => b(start + i) === c.charCodeAt(0));

  if (b(0) === 0x89 && ascii(1, "PNG") && b(4) === 0x0d && b(5) === 0x0a) return "png";
  if (b(0) === 0xff && b(1) === 0xd8 && b(2) === 0xff) return "jpg";
  if (ascii(0, "GIF87a") || ascii(0, "GIF89a")) return "gif";
  if (ascii(0, "RIFF") && ascii(8, "WEBP")) return "webp";
  if (ascii(4, "ftyp") && (ascii(8, "avif") || ascii(8, "avis"))) return "avif";
  return null;
}

/* ------------------------------------------------------------------ */
/* Adapter                                                             */
/* ------------------------------------------------------------------ */

export interface S3Options {
  bucket: string;
  /** e.g. "us-east-1". Cloudflare R2: "auto". */
  region: string;
  accessKeyId: string;
  /** Server-side only. */
  secretAccessKey: string;
  /**
   * For S3-compatible services: Cloudflare R2
   * ("https://<account>.r2.cloudflarestorage.com"), MinIO, DigitalOcean
   * Spaces... Uses path-style URLs. Default: AWS S3.
   */
  endpoint?: string;
  /**
   * Public base URL the images are served from (a CDN, an R2 public bucket
   * or custom domain). Default: the bucket's S3 URL, which must then allow
   * public reads of the image folder.
   */
  publicUrl?: string;
  /** For tests. */
  fetch?: typeof fetch;
  now?: () => Date;
}

/**
 * Profile images on Amazon S3, Cloudflare R2 or any S3-compatible storage.
 * The browser uploads with a short-lived presigned POST whose policy fixes
 * the exact key, an image content type and the size limit, so S3 itself
 * refuses anything else. RusAuth then reads the first bytes of the stored
 * file to confirm it really is an allowed image.
 *
 * The bucket needs CORS allowing POST from your site.
 */
export function s3Storage(options: S3Options): StorageAdapter {
  for (const name of ["bucket", "region", "accessKeyId", "secretAccessKey"] as const) {
    if (!options[name]) throw new Error(`[rusauth] s3Storage needs ${name}.`);
  }

  const doFetch = options.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const clock = options.now ?? (() => new Date());

  const endpoint = options.endpoint ? new URL(options.endpoint) : null;
  const host = endpoint ? endpoint.host : `${options.bucket}.s3.${options.region}.amazonaws.com`;
  const origin = endpoint ? endpoint.origin : `https://${host}`;
  // Path-style for custom endpoints, virtual-hosted for AWS.
  const objectPath = (key: string) => `${endpoint ? `/${encode(options.bucket)}` : ""}/${encode(key, true)}`;
  const publicBase = (options.publicUrl ?? `${origin}${endpoint ? `/${options.bucket}` : ""}`).replace(/\/+$/, "");

  const signed = (method: string, key: string, headers: Record<string, string> = {}) =>
    signS3Request({
      method,
      host,
      path: objectPath(key),
      headers,
      region: options.region,
      accessKeyId: options.accessKeyId,
      secretAccessKey: options.secretAccessKey,
      now: clock(),
    });

  return {
    async createUpload({ key, formats, maxBytes, now, expiresAt }): Promise<UploadTicket> {
      const { amzDate, date } = amzDates(now);
      const credential = `${options.accessKeyId}/${date}/${options.region}/s3/aws4_request`;
      void formats; // enforced from the file's bytes in setImage
      const policy = {
        expiration: expiresAt.toISOString(),
        conditions: [
          { bucket: options.bucket },
          { key },
          ["content-length-range", 1, maxBytes],
          // One of the allowed types; checked again from the bytes later.
          ["starts-with", "$Content-Type", "image/"],
          { "x-amz-algorithm": "AWS4-HMAC-SHA256" },
          { "x-amz-credential": credential },
          { "x-amz-date": amzDate },
        ],
      };

      const encodedPolicy = Buffer.from(JSON.stringify(policy)).toString("base64");
      const signature = createHmac("sha256", sigV4SigningKey(options.secretAccessKey, date, options.region, "s3"))
        .update(encodedPolicy)
        .digest("hex");

      return {
        url: endpoint ? `${origin}/${options.bucket}` : origin,
        method: "POST",
        fields: {
          key,
          "x-amz-algorithm": "AWS4-HMAC-SHA256",
          "x-amz-credential": credential,
          "x-amz-date": amzDate,
          policy: encodedPolicy,
          "x-amz-signature": signature,
        },
        contentTypeField: "Content-Type",
        fileField: "file",
      };
    },

    async inspect(key): Promise<StoredFile | null> {
      // Only the first bytes: enough to recognise the format.
      const response = await doFetch(`${origin}${objectPath(key)}`, { headers: signed("GET", key, { range: "bytes=0-31" }) });

      if (response.status === 404 || response.status === 416) return null;
      if (!response.ok) throw new Error(`[rusauth] S3 lookup failed (HTTP ${response.status}).`);

      const head = new Uint8Array(await response.arrayBuffer());
      const total = Number(/\/(\d+)$/.exec(response.headers.get("content-range") ?? "")?.[1] ?? response.headers.get("content-length"));

      return {
        url: `${publicBase}/${encode(key, true)}`,
        format: sniffImageFormat(head) ?? "unknown",
        bytes: Number.isFinite(total) ? total : head.length,
      };
    },

    async delete(key): Promise<void> {
      const response = await doFetch(`${origin}${objectPath(key)}`, { method: "DELETE", headers: signed("DELETE", key) });
      if (!response.ok && response.status !== 404) throw new Error(`[rusauth] S3 delete failed (HTTP ${response.status}).`);
    },
  };
}

export type { ImageFormat };
