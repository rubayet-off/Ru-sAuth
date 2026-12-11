/** Same rules as the server (src/lib/server/auth.ts), for instant feedback. */
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_RULE = "at least 8 characters, with a letter, a number and a symbol";
export const PASSWORD_MAX_LENGTH = 128;
export const EMAIL_MAX_LENGTH = 254;
export const NAME_MAX_LENGTH = 100;
export const OTP_LENGTH = 6;

export const normalizeEmail = (value: string) => value.trim().toLowerCase();

export function isValidEmail(email: string): boolean {
  return email.length <= EMAIL_MAX_LENGTH && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export function passwordError(password: string): string | null {
  const length = [...password].length;
  if (length < PASSWORD_MIN_LENGTH) return `Password must be at least ${PASSWORD_MIN_LENGTH} characters.`;
  if (length > PASSWORD_MAX_LENGTH) return `Password must be at most ${PASSWORD_MAX_LENGTH} characters.`;
  if (!/\p{L}/u.test(password)) return "Password must contain at least one letter.";
  if (!/\p{N}/u.test(password)) return "Password must contain at least one number.";
  if (!/[^\p{L}\p{N}\s]/u.test(password)) return "Password must contain at least one symbol, such as ! @ # $.";
  return null;
}

export const isValidOtp = (value: string) => new RegExp(`^\\d{${OTP_LENGTH}}$`).test(value);

/** Keeps only digits, up to the code length (for code inputs). */
export const digitsOnly = (value: string) => value.replace(/\D/g, "").slice(0, OTP_LENGTH);
