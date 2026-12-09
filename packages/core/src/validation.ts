export const EMAIL_MAX_LENGTH = 254;
export const NAME_MAX_LENGTH = 100;

export function normalizeEmail(value: unknown): string {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

// Deliberately simple: one "@", a dot in the domain, no spaces or control
// characters. Real validation is the verification email itself.
const EMAIL_PATTERN = /^[^\s@\u0000-\u001f\u007f]+@[^\s@\u0000-\u001f\u007f]+\.[^\s@\u0000-\u001f\u007f]+$/;

export function isValidEmail(email: string): boolean {
  return email.length > 0 && email.length <= EMAIL_MAX_LENGTH && EMAIL_PATTERN.test(email);
}

/** Trims and validates an optional display name. Returns undefined when invalid. */
export function normalizeName(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") return undefined;

  const name = value.trim().replace(/\s+/g, " ");

  if (name.length === 0) return null;
  if ([...name].length > NAME_MAX_LENGTH) return undefined;
  // No control characters.
  if (/[\u0000-\u001f\u007f]/.test(name)) return undefined;

  return name;
}

export function isCode(value: unknown, length: number): value is string {
  return typeof value === "string" && value.length === length && /^\d+$/.test(value);
}

export function isId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 64 && /^[A-Za-z0-9_-]+$/.test(value);
}

/** Masks an email for display: "rubayet@example.com" → "ru•••••@example.com". */
export function maskEmail(email: string): string {
  const [local = "", domain = ""] = email.split("@");
  const visible = local.slice(0, Math.min(2, Math.max(1, local.length - 1)));

  return `${visible}${"•".repeat(Math.max(1, local.length - visible.length))}@${domain}`;
}
