import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  randomInt,
  timingSafeEqual,
} from "node:crypto";

import { RusAuthConfigError } from "./errors.ts";

/** URL-safe random token. 32 bytes = 256 bits of entropy. */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

/** Public identifiers (session ids, verification ids). 128 bits. */
export function randomId(): string {
  return randomBytes(16).toString("base64url");
}

/** Numeric one-time code with a uniform distribution (no modulo bias). */
export function randomOtp(length: number): string {
  let code = "";
  for (let i = 0; i < length; i += 1) code += String(randomInt(0, 10));
  return code;
}

/**
 * SHA-256 is the right hash for high-entropy session tokens: a 256-bit random
 * token cannot be brute-forced, so a slow password hash would add nothing.
 */
export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function hmac(key: Buffer, value: string): string {
  return createHmac("sha256", key).update(value).digest("hex");
}

/** base64url SHA-256, used for the PKCE code challenge (S256). */
export function sha256Base64Url(value: string): string {
  return createHash("sha256").update(value).digest("base64url");
}

/**
 * Encrypts and authenticates a small value (AES-256-GCM) so it can be kept
 * in a cookie: the browser can neither read nor change it.
 */
export function seal(key: Buffer, plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);

  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url");
}

/** Opens a sealed value with any of the keys; null when it was changed or is not ours. */
export function unseal(keys: Buffer[], sealed: string): string | null {
  if (typeof sealed !== "string" || sealed.length > 4096) return null;

  const raw = Buffer.from(sealed, "base64url");
  if (raw.length < 29) return null;

  const iv = raw.subarray(0, 12);
  const tag = raw.subarray(12, 28);
  const body = raw.subarray(28);

  for (const key of keys) {
    try {
      const decipher = createDecipheriv("aes-256-gcm", key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8");
    } catch {
      // Wrong key or tampered value: try the next key.
    }
  }

  return null;
}

/** Constant-time comparison of two hex digests. */
export function safeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length || a.length % 2 !== 0) return false;

  const left = Buffer.from(a, "hex");
  const right = Buffer.from(b, "hex");

  return left.length === right.length && timingSafeEqual(left, right);
}

export type KeyPurpose = "otp" | "rate-limit" | "reset" | "oauth" | "upload" | "two-factor";

export interface KeyRing {
  /** Key used for anything new. */
  current(purpose: KeyPurpose): Buffer;
  /** Every key, newest first, for verifying values made before a rotation. */
  all(purpose: KeyPurpose): Buffer[];
}

const MIN_SECRET_LENGTH = 32;

/**
 * One AUTH_SECRET is expanded with HKDF into an independent key per purpose,
 * so a key used for OTP codes can never be confused with one used for rate
 * limit keys. Passing several secrets (newest first) allows rotation: new
 * values use the first, old values still verify with the others.
 */
export function createKeyRing(secrets: string | string[]): KeyRing {
  const list = (Array.isArray(secrets) ? secrets : [secrets]).filter(Boolean);

  if (list.length === 0) {
    throw new RusAuthConfigError(
      "A secret is required. Set AUTH_SECRET to a random value of at least 32 characters " +
        "(for example: node -e \"console.log(require('crypto').randomBytes(32).toString('base64url'))\").",
    );
  }

  for (const secret of list) {
    if (secret.length < MIN_SECRET_LENGTH) {
      throw new RusAuthConfigError(
        `Every secret must be at least ${MIN_SECRET_LENGTH} characters long.`,
      );
    }
  }

  const cache = new Map<string, Buffer>();

  function derive(secret: string, purpose: KeyPurpose): Buffer {
    const cacheKey = `${purpose}\u0000${secret}`;
    let key = cache.get(cacheKey);

    if (!key) {
      key = Buffer.from(
        new Uint8Array(hkdfSync("sha256", secret, "rusauth/v1", `rusauth:${purpose}`, 32)),
      );
      cache.set(cacheKey, key);
    }

    return key;
  }

  return {
    current: (purpose) => derive(list[0]!, purpose),
    all: (purpose) => list.map((secret) => derive(secret, purpose)),
  };
}
