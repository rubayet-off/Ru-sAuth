import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";

import { RusAuthConfigError } from "./errors.ts";
import type { PasswordHasher } from "./types.ts";

/* ------------------------------------------------------------------ */
/* Argon2id (recommended default)                                      */
/* ------------------------------------------------------------------ */

export interface Argon2Options {
  /** Memory in KiB. OWASP minimum for Argon2id: 19456 (19 MiB). */
  memoryCost?: number;
  timeCost?: number;
  parallelism?: number;
}

interface Argon2Module {
  hash(password: string, options: Record<string, number>): Promise<string>;
  verify(hash: string, password: string): Promise<boolean>;
}

/**
 * Argon2id via the optional peer dependency `@node-rs/argon2`, which ships
 * prebuilt binaries for Windows, macOS and Linux (no compiler needed).
 */
export function argon2idHasher(options: Argon2Options = {}): PasswordHasher {
  const params = {
    memoryCost: options.memoryCost ?? 19456,
    timeCost: options.timeCost ?? 2,
    parallelism: options.parallelism ?? 1,
  };

  let modulePromise: Promise<Argon2Module> | undefined;

  function load(): Promise<Argon2Module> {
    modulePromise ??= import("@node-rs/argon2" as string).then(
      (mod: Argon2Module & { default?: Argon2Module }) => mod.default ?? mod,
      () => {
        throw new RusAuthConfigError(
          "Argon2id needs the package @node-rs/argon2. Install it with `npm install @node-rs/argon2`, " +
            "or use `password: { hasher: scryptHasher() }`.",
        );
      },
    );

    return modulePromise;
  }

  return {
    async hash(password) {
      const argon2 = await load();
      // algorithm 2 = Argon2id
      return argon2.hash(password, { ...params, algorithm: 2, outputLen: 32 });
    },

    async verify(hash, password) {
      if (!hash.startsWith("$argon2")) return false;

      const argon2 = await load();

      try {
        return await argon2.verify(hash, password);
      } catch {
        return false;
      }
    },

    needsRehash(hash) {
      const match = /^\$argon2id\$v=\d+\$m=(\d+),t=(\d+),p=(\d+)\$/.exec(hash);

      if (!match) return true;

      return (
        Number(match[1]) < params.memoryCost ||
        Number(match[2]) < params.timeCost ||
        Number(match[3]) < params.parallelism
      );
    },
  };
}

/* ------------------------------------------------------------------ */
/* scrypt (built into Node, no native dependency)                      */
/* ------------------------------------------------------------------ */

export interface ScryptOptions {
  /** log2 of N. OWASP: N = 2^17 with r = 8, p = 1. */
  logN?: number;
  r?: number;
  p?: number;
}

function scryptAsync(
  password: string,
  salt: Buffer,
  keyLength: number,
  options: { N: number; r: number; p: number; maxmem: number },
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCallback(password, salt, keyLength, options, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

export function scryptHasher(options: ScryptOptions = {}): PasswordHasher {
  const logN = options.logN ?? 17;
  const r = options.r ?? 8;
  const p = options.p ?? 1;

  const params = (ln: number, rr: number, pp: number) => {
    const N = 2 ** ln;
    return { N, r: rr, p: pp, maxmem: 256 * N * rr + 1024 * 1024 };
  };

  return {
    async hash(password) {
      const salt = randomBytes(16);
      const key = await scryptAsync(password, salt, 32, params(logN, r, p));

      return `$scrypt$ln=${logN},r=${r},p=${p}$${salt.toString("base64")}$${key.toString("base64")}`;
    },

    async verify(hash, password) {
      const match = /^\$scrypt\$ln=(\d+),r=(\d+),p=(\d+)\$([^$]+)\$([^$]+)$/.exec(hash);

      if (!match) return false;

      const ln = Number(match[1]);
      const rr = Number(match[2]);
      const pp = Number(match[3]);

      // Refuse absurd parameters from a tampered database row.
      if (ln > 22 || rr > 32 || pp > 16) return false;

      const salt = Buffer.from(match[4]!, "base64");
      const expected = Buffer.from(match[5]!, "base64");
      const actual = await scryptAsync(password, salt, expected.length, params(ln, rr, pp));

      return actual.length === expected.length && timingSafeEqual(actual, expected);
    },

    needsRehash(hash) {
      const match = /^\$scrypt\$ln=(\d+),r=(\d+),p=(\d+)\$/.exec(hash);

      if (!match) return true;

      return Number(match[1]) < logN || Number(match[2]) < r || Number(match[3]) < p;
    },
  };
}

/* ------------------------------------------------------------------ */
/* Policy                                                              */
/* ------------------------------------------------------------------ */

export interface PasswordPolicy {
  /** Default 12. NIST SP 800-63B-4 asks for 15 when a password is the only factor. */
  minLength: number;
  /** Default 128. Caps the cost of hashing very long inputs. */
  maxLength: number;
  /**
   * Characters the password must contain. All off by default (NIST prefers
   * length over composition rules), but many sites want them:
   * `{ letter: true, number: true, symbol: true }`.
   * - letter / lowercase / uppercase: any alphabet, not only A-Z
   * - number: any digit
   * - symbol: anything that is not a letter, digit or space (!, @, #, ...)
   */
  require?: {
    letter?: boolean;
    lowercase?: boolean;
    uppercase?: boolean;
    number?: boolean;
    symbol?: boolean;
  };
  /** Extra checks, e.g. a breached-password lookup. Return problems found. */
  validate?: (
    password: string,
    context: { email: string },
  ) => string[] | Promise<string[]>;
}

export const DEFAULT_PASSWORD_POLICY: PasswordPolicy = {
  minLength: 12,
  maxLength: 128,
};

/** Returns the list of failed rules; empty means the password is acceptable. */
export async function checkPassword(
  password: unknown,
  policy: PasswordPolicy,
  context: { email: string },
): Promise<string[]> {
  if (typeof password !== "string") return ["required"];

  const problems: string[] = [];
  const length = [...password].length;

  if (length < policy.minLength) problems.push(`min_length:${policy.minLength}`);
  if (length > policy.maxLength) problems.push(`max_length:${policy.maxLength}`);
  if (password.trim().length === 0) problems.push("blank");

  if (context.email && password.toLowerCase() === context.email.toLowerCase()) {
    problems.push("same_as_email");
  }

  const need = policy.require ?? {};
  if (need.letter && !/\p{L}/u.test(password)) problems.push("missing_letter");
  if (need.lowercase && !/\p{Ll}/u.test(password)) problems.push("missing_lowercase");
  if (need.uppercase && !/\p{Lu}/u.test(password)) problems.push("missing_uppercase");
  if (need.number && !/\p{N}/u.test(password)) problems.push("missing_number");
  if (need.symbol && !/[^\p{L}\p{N}\s]/u.test(password)) problems.push("missing_symbol");

  if (problems.length === 0 && policy.validate) {
    problems.push(...(await policy.validate(password, context)));
  }

  return problems;
}

/* ------------------------------------------------------------------ */
/* Verification with migration support                                 */
/* ------------------------------------------------------------------ */

export interface PasswordService {
  hash(password: string): Promise<string>;
  /**
   * Checks a password. When `storedHash` is null (unknown user, no password)
   * it still spends one full hash so timing does not reveal the difference.
   * `rehash` is set when the stored hash should be replaced (old parameters,
   * other algorithm or a legacy hash such as bcrypt).
   */
  verify(
    storedHash: string | null,
    password: string,
  ): Promise<{ valid: boolean; rehash: boolean }>;
}

export function createPasswordService(
  hasher: PasswordHasher,
  legacyVerify?: (hash: string, password: string) => Promise<boolean>,
): PasswordService {
  const builtIns = [hasher, scryptHasher()];
  let dummyHash: Promise<string> | undefined;

  return {
    hash: (password) => hasher.hash(password),

    async verify(storedHash, password) {
      if (!storedHash) {
        dummyHash ??= hasher.hash(randomBytes(16).toString("hex"));
        await hasher.verify(await dummyHash, password);
        return { valid: false, rehash: false };
      }

      if (await hasher.verify(storedHash, password)) {
        return { valid: true, rehash: hasher.needsRehash?.(storedHash) ?? false };
      }

      // A hash made by another built-in hasher (after switching algorithm).
      for (const other of builtIns.slice(1)) {
        if (other !== hasher && (await other.verify(storedHash, password))) {
          return { valid: true, rehash: true };
        }
      }

      if (legacyVerify && !storedHash.startsWith("$argon2") && !storedHash.startsWith("$scrypt")) {
        if (await legacyVerify(storedHash, password)) {
          return { valid: true, rehash: true };
        }
      }

      return { valid: false, rehash: false };
    },
  };
}
