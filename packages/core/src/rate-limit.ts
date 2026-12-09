import { hmac, type KeyRing } from "./crypto.ts";
import type { DatabaseAdapter } from "./types.ts";

export interface RateLimitRule {
  max: number;
  windowSeconds: number;
}

/** What each limited action is counted by. */
export interface RateLimitRules {
  signInPerEmail: RateLimitRule;
  signInPerIp: RateLimitRule;
  signUpPerIp: RateLimitRule;
  sendCodePerEmail: RateLimitRule;
  sendCodePerIp: RateLimitRule;
  verifyCodePerIp: RateLimitRule;
  passwordCheckPerUser: RateLimitRule;
  imageUploadPerUser: RateLimitRule;
}

export const DEFAULT_RATE_LIMITS: RateLimitRules = {
  signInPerEmail: { max: 10, windowSeconds: 15 * 60 },
  signInPerIp: { max: 50, windowSeconds: 15 * 60 },
  signUpPerIp: { max: 10, windowSeconds: 60 * 60 },
  sendCodePerEmail: { max: 5, windowSeconds: 60 * 60 },
  sendCodePerIp: { max: 20, windowSeconds: 60 * 60 },
  verifyCodePerIp: { max: 30, windowSeconds: 15 * 60 },
  passwordCheckPerUser: { max: 10, windowSeconds: 15 * 60 },
  imageUploadPerUser: { max: 20, windowSeconds: 60 * 60 },
};

export interface RateLimiter {
  /**
   * Counts one hit for every (rule, subject) pair and returns the longest
   * wait if any is over its limit. Subjects that are empty are skipped.
   */
  check(
    hits: [rule: keyof RateLimitRules, subject: string | null | undefined][],
  ): Promise<{ limited: false } | { limited: true; retryAfter: number }>;
}

export function createRateLimiter(
  db: DatabaseAdapter,
  keys: KeyRing,
  rules: RateLimitRules | false,
): RateLimiter {
  return {
    async check(hits) {
      if (rules === false) return { limited: false };

      let retryAfter = 0;
      const now = Date.now();

      for (const [ruleName, subject] of hits) {
        if (!subject) continue;

        const rule = rules[ruleName];
        // Keys are HMACs: the table never holds raw emails or IP addresses.
        const key = hmac(keys.current("rate-limit"), `${ruleName}|${subject}`);
        const hit = await db.hitRateLimit(key, rule.windowSeconds * 1000);

        if (hit.count > rule.max) {
          retryAfter = Math.max(
            retryAfter,
            Math.max(1, Math.ceil((hit.resetAt.getTime() - now) / 1000)),
          );
        }
      }

      return retryAfter > 0 ? { limited: true, retryAfter } : { limited: false };
    },
  };
}
