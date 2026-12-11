import { hmac, randomId, randomOtp, safeEqualHex, type KeyRing } from "./crypto.ts";
import { fail, ok, type Result } from "./errors.ts";
import type { CodeEmailTemplate } from "./email/index.ts";
import type {
  DatabaseAdapter,
  EmailAdapter,
  VerificationPurpose,
  VerificationRecord,
} from "./types.ts";
import { isCode, isId } from "./validation.ts";

export interface VerificationOptions {
  /** Digits in a code. Default 6. */
  codeLength: number;
  /** Seconds a code stays valid. Default 600 (10 minutes). */
  expiresIn: number;
  /** Wrong codes allowed before the code is destroyed. Default 5. */
  maxAttempts: number;
  /** Seconds before a new code can be sent. Default 60. */
  resendCooldown: number;
}

export const DEFAULT_VERIFICATION_OPTIONS: VerificationOptions = {
  codeLength: 6,
  expiresIn: 10 * 60,
  maxAttempts: 5,
  resendCooldown: 60,
};

/** What the application gets after a code is sent: never the code itself. */
export interface CodeChallenge {
  verificationId: string;
  expiresAt: Date;
  /** When the next code may be requested. */
  resendAvailableAt: Date;
}

export interface VerificationDeps {
  keys: KeyRing;
  options: VerificationOptions;
  email: EmailAdapter;
  appName: string;
  templates: Partial<Record<VerificationPurpose, CodeEmailTemplate>>;
  defaultTemplate: CodeEmailTemplate;
  now: () => Date;
  logError: (message: string, error: unknown) => void;
}

export function createVerificationEngine(deps: VerificationDeps) {
  const { keys, options, now } = deps;

  function codeHash(key: Buffer, id: string, purpose: VerificationPurpose, code: string) {
    return hmac(key, `${id}|${purpose}|${code}`);
  }

  function challengeOf(record: VerificationRecord): CodeChallenge {
    return {
      verificationId: record.id,
      expiresAt: record.expiresAt,
      resendAvailableAt: new Date(record.createdAt.getTime() + options.resendCooldown * 1000),
    };
  }

  function cooldownLeft(record: VerificationRecord | null): number {
    if (!record) return 0;

    const ms = record.createdAt.getTime() + options.resendCooldown * 1000 - now().getTime();
    return ms > 0 ? Math.ceil(ms / 1000) : 0;
  }

  /** A challenge that looks real but matches nothing (anti-enumeration). */
  function decoy(): CodeChallenge {
    const createdAt = now();

    return {
      verificationId: randomId(),
      expiresAt: new Date(createdAt.getTime() + options.expiresIn * 1000),
      resendAvailableAt: new Date(createdAt.getTime() + options.resendCooldown * 1000),
    };
  }

  return {
    decoy,
    challengeOf,
    cooldownLeft,

    /**
     * Creates a code and emails it. If one was sent within the cooldown, the
     * existing challenge is returned instead (no second email), so double
     * clicks and retries are safe.
     */
    async issue(
      db: DatabaseAdapter,
      input: { userId: string; email: string; purpose: VerificationPurpose },
      delivery: {
        background?: (task: Promise<unknown>) => void;
        /** Builds a link for the email from the new code. */
        link?: (challenge: { verificationId: string; code: string }) => string;
      } = {},
    ): Promise<{ challenge: CodeChallenge; sent: boolean; reused: boolean }> {
      const latest = await db.findLatestVerification(input.userId, input.purpose);

      // Reuse only a code sent to the same address: asking to change email
      // to a different address must not return the earlier address's code.
      if (
        latest &&
        latest.email === input.email &&
        latest.attempts < options.maxAttempts &&
        cooldownLeft(latest) > 0 &&
        latest.expiresAt > now()
      ) {
        return { challenge: challengeOf(latest), sent: false, reused: true };
      }

      const createdAt = now();
      const id = randomId();
      const code = randomOtp(options.codeLength);

      const record: VerificationRecord = {
        id,
        userId: input.userId,
        purpose: input.purpose,
        email: input.email,
        codeHash: codeHash(keys.current("otp"), id, input.purpose, code),
        attempts: 0,
        createdAt,
        expiresAt: new Date(createdAt.getTime() + options.expiresIn * 1000),
      };

      await db.createVerification(record);

      const template = deps.templates[input.purpose] ?? deps.defaultTemplate;
      const content = template({
        appName: deps.appName,
        code,
        purpose: input.purpose,
        expiresInMinutes: Math.round(options.expiresIn / 60),
        to: input.email,
        ...(delivery.link ? { link: delivery.link({ verificationId: id, code }) } : {}),
      });

      const sending = deps.email.send({ to: input.email, ...content }).then(
        () => true,
        (error: unknown) => {
          deps.logError("Sending a verification email failed", error);
          return false;
        },
      );

      // In the background the response does not wait for the email provider.
      if (delivery.background) {
        delivery.background(sending);
        return { challenge: challengeOf(record), sent: true, reused: false };
      }

      return { challenge: challengeOf(record), sent: await sending, reused: false };
    },

    /**
     * Checks a code. Every check uses up one attempt, atomically, before the
     * comparison, so parallel guesses cannot exceed maxAttempts.
     * With `consume`, a correct code is deleted; only one concurrent caller
     * can win.
     */
    async check(
      db: DatabaseAdapter,
      input: {
        verificationId: unknown;
        code: unknown;
        purpose: VerificationPurpose;
        userId?: string;
        consume: boolean;
      },
    ): Promise<Result<VerificationRecord>> {
      if (!isId(input.verificationId) || !isCode(input.code, options.codeLength)) {
        return fail("INVALID_CODE");
      }

      const record = await db.findVerification(input.verificationId);

      if (
        !record ||
        record.purpose !== input.purpose ||
        (input.userId !== undefined && record.userId !== input.userId)
      ) {
        return fail("INVALID_CODE");
      }

      if (record.expiresAt <= now()) {
        await db.deleteVerification(record.id);
        return fail("INVALID_CODE");
      }

      const counted = await db.consumeVerificationAttempt(record.id, options.maxAttempts);

      // Out of attempts. The record is not deleted here: another request
      // that was counted in time (it may carry the right code) must still be
      // able to use it. It can take no more attempts, a new code replaces
      // it, and cleanup() removes it.
      if (!counted) return fail("TOO_MANY_ATTEMPTS");

      const matches = keys
        .all("otp")
        .some((key) =>
          safeEqualHex(codeHash(key, record.id, record.purpose, input.code as string), record.codeHash),
        );

      if (!matches) {
        const remaining = options.maxAttempts - counted.attempts;

        if (remaining <= 0) return fail("TOO_MANY_ATTEMPTS");

        return fail("INVALID_CODE", { details: { attemptsRemaining: remaining } });
      }

      if (input.consume && !(await db.deleteVerification(record.id))) {
        // Someone else used this code at the same moment.
        return fail("INVALID_CODE");
      }

      return ok(record);
    },
  };
}

export type VerificationEngine = ReturnType<typeof createVerificationEngine>;
