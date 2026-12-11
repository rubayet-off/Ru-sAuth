import { createHmac, randomBytes, randomInt } from "node:crypto";

/**
 * Time-based one-time passwords (RFC 6238), the 6-digit codes of Google
 * Authenticator, Microsoft Authenticator, 1Password, Authy...
 * SHA-1, 6 digits, 30-second steps: what every authenticator app supports.
 */

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let output = "";

  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += ALPHABET[(value << (5 - bits)) & 31];
  return output;
}

export function base32Decode(text: string): Buffer {
  const clean = text.replace(/[\s=-]/g, "").toUpperCase();
  let bits = 0;
  let value = 0;
  const out: number[] = [];

  for (const char of clean) {
    const index = ALPHABET.indexOf(char);
    if (index === -1) throw new Error("Invalid base32");
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** A new 160-bit secret, base32 (what authenticator apps expect). */
export function newTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

/** RFC 4226 HOTP. */
export function hotp(key: Uint8Array, counter: number, digits = 6): string {
  const message = new Uint8Array(8);
  const view = new DataView(message.buffer);
  view.setUint32(0, Math.floor(counter / 2 ** 32));
  view.setUint32(4, counter >>> 0);

  const digest = createHmac("sha1", key).update(message).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const binary =
    ((digest[offset]! & 0x7f) << 24) |
    (digest[offset + 1]! << 16) |
    (digest[offset + 2]! << 8) |
    digest[offset + 3]!;

  return String(binary % 10 ** digits).padStart(digits, "0");
}

export const TOTP_PERIOD = 30;

export function totpStep(now: Date): number {
  return Math.floor(now.getTime() / 1000 / TOTP_PERIOD);
}

/**
 * Checks a code against the current step and one step either side (phone
 * clocks drift). Returns the matching step, so the caller can refuse a code
 * that was already used (replay), or null.
 */
export function verifyTotp(secret: string, code: unknown, now: Date, window = 1): number | null {
  if (typeof code !== "string" || !/^\d{6}$/.test(code)) return null;

  const key = base32Decode(secret);
  const current = totpStep(now);

  for (let delta = -window; delta <= window; delta += 1) {
    const step = current + delta;
    const expected = hotp(key, step);
    // Constant-time comparison of two 6-character strings.
    let diff = 0;
    for (let i = 0; i < 6; i += 1) diff |= expected.charCodeAt(i) ^ code.charCodeAt(i);
    if (diff === 0) return step;
  }
  return null;
}

/** The link an authenticator app reads from a QR code. */
export function otpauthUrl(input: { secret: string; issuer: string; account: string }): string {
  const label = encodeURIComponent(`${input.issuer}:${input.account}`);
  const params = new URLSearchParams({ secret: input.secret, issuer: input.issuer, algorithm: "SHA1", digits: "6", period: "30" });
  return `otpauth://totp/${label}?${params.toString()}`;
}

/** Ten one-time backup codes like "k7m2-q9xd", for when the phone is lost. */
export function newBackupCodes(count = 10): string[] {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789"; // no 0/o, 1/l/i
  return Array.from({ length: count }, () => {
    let code = "";
    for (let i = 0; i < 8; i += 1) code += alphabet[randomInt(alphabet.length)];
    return `${code.slice(0, 4)}-${code.slice(4)}`;
  });
}

export function normalizeBackupCode(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const clean = value.toLowerCase().replace(/[\s-]/g, "");
  return /^[a-z2-9]{8}$/.test(clean) ? `${clean.slice(0, 4)}-${clean.slice(4)}` : null;
}
