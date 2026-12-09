/**
 * Every expected failure has a stable, machine-readable code. Applications
 * show their own message for each code; the English `message` here is only a
 * sensible default. Codes never change meaning between versions.
 */
export const ERROR_STATUS = {
  INVALID_INPUT: 400,
  INVALID_EMAIL: 400,
  WEAK_PASSWORD: 400,
  INVALID_CREDENTIALS: 401,
  UNAUTHORIZED: 401,
  INVALID_CODE: 400,
  TOO_MANY_ATTEMPTS: 429,
  RATE_LIMITED: 429,
  EMAIL_IN_USE: 409,
  EMAIL_NOT_VERIFIED: 403,
  PASSWORD_NOT_SET: 409,
  PASSWORD_ALREADY_SET: 409,
  SESSION_NOT_FOUND: 404,
  PERMISSION_DENIED: 403,
  USER_NOT_FOUND: 404,
  INVALID_ROLE: 400,
  LAST_ADMIN: 409,
  /** A sensitive action needs a password or an email code (see details.methods). */
  CONFIRMATION_REQUIRED: 403,
  /** The OAuth provider sign-in failed or its state did not match. */
  OAUTH_FAILED: 400,
  /** The user cancelled at the OAuth provider. */
  OAUTH_CANCELLED: 400,
  /** The provider did not confirm the email, so it cannot be used. */
  OAUTH_EMAIL_NOT_VERIFIED: 403,
  /** The uploaded image is missing, too large or not an allowed format (details.reason). */
  INVALID_IMAGE: 400,
  /** The file storage service failed or could not be reached. */
  STORAGE_ERROR: 502,
  /** HTTP layer: the request came from an origin that is not allowed. */
  FORBIDDEN: 403,
  /** HTTP layer: no such route. */
  NOT_FOUND: 404,
  /** HTTP layer: body too large. */
  PAYLOAD_TOO_LARGE: 413,
  /** HTTP layer: unexpected server failure (details are logged, never sent). */
  INTERNAL_ERROR: 500,
} as const;

export type AuthErrorCode = keyof typeof ERROR_STATUS;

const DEFAULT_MESSAGES: Record<AuthErrorCode, string> = {
  INVALID_INPUT: "The request is missing a field or a field is invalid.",
  INVALID_EMAIL: "Please enter a valid email address.",
  WEAK_PASSWORD: "The password does not meet the password policy.",
  INVALID_CREDENTIALS: "Invalid email or password.",
  UNAUTHORIZED: "You are not signed in, or your session has ended.",
  INVALID_CODE: "The code is invalid or has expired.",
  TOO_MANY_ATTEMPTS: "Too many wrong codes. Request a new code.",
  RATE_LIMITED: "Too many requests. Please try again later.",
  EMAIL_IN_USE: "An account already exists for this email.",
  EMAIL_NOT_VERIFIED: "Please verify your email address to continue.",
  PASSWORD_NOT_SET: "This account does not have a password yet.",
  PASSWORD_ALREADY_SET: "This account already has a password.",
  SESSION_NOT_FOUND: "That session does not exist.",
  PERMISSION_DENIED: "You do not have permission to do this.",
  USER_NOT_FOUND: "That user does not exist.",
  INVALID_ROLE: "That role does not exist.",
  LAST_ADMIN: "This is the last user with this role; give it to someone else first.",
  CONFIRMATION_REQUIRED: "Please confirm it's you to continue.",
  OAUTH_FAILED: "Signing in with the provider failed. Please try again.",
  OAUTH_CANCELLED: "Sign-in was cancelled.",
  OAUTH_EMAIL_NOT_VERIFIED: "The provider has not verified this email address.",
  INVALID_IMAGE: "The image is missing, too large or not an allowed format.",
  STORAGE_ERROR: "The image service is not available right now. Please try again.",
  FORBIDDEN: "This request is not allowed from this origin.",
  NOT_FOUND: "Not found.",
  PAYLOAD_TOO_LARGE: "The request body is too large.",
  INTERNAL_ERROR: "Something went wrong. Please try again.",
};

export interface AuthErrorBody {
  code: AuthErrorCode;
  message: string;
  /** HTTP status an HTTP layer should use for this error. */
  status: number;
  /** Seconds to wait before retrying (rate limits, cooldowns). */
  retryAfter?: number;
  /** Field-level details, e.g. which password rules failed. */
  details?: Record<string, unknown>;
}

export type Result<T> =
  | { ok: true; data: T }
  | { ok: false; error: AuthErrorBody };

export function ok<T>(data: T): Result<T> {
  return { ok: true, data };
}

export function fail<T = never>(
  code: AuthErrorCode,
  extra: Partial<Omit<AuthErrorBody, "code" | "status">> = {},
): Result<T> {
  return {
    ok: false,
    error: {
      code,
      status: ERROR_STATUS[code],
      message: extra.message ?? DEFAULT_MESSAGES[code],
      ...(extra.retryAfter !== undefined ? { retryAfter: extra.retryAfter } : {}),
      ...(extra.details !== undefined ? { details: extra.details } : {}),
    },
  };
}

/**
 * Thrown only for programmer or configuration mistakes (missing secret,
 * missing adapter). Expected user-facing failures are returned as Result,
 * never thrown.
 */
export class RusAuthConfigError extends Error {
  constructor(message: string) {
    super(`[rusauth] ${message}`);
    this.name = "RusAuthConfigError";
  }
}
