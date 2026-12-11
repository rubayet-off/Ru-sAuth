/**
 * The code (OTP) step between pages. Kept in this tab's sessionStorage only:
 * it holds the verification id and email, never a password.
 */

export type CodeFlow = {
  purpose: "signup" | "reset";
  verificationId: string;
  email: string;
};

const FLOW_KEY = "rusauth.flow";
const RESET_KEY = "rusauth.reset";

function read<T>(key: string): T | null {
  try {
    const raw = sessionStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

export function saveFlow(flow: CodeFlow) {
  sessionStorage.setItem(FLOW_KEY, JSON.stringify(flow));
}

export const readFlow = () => read<CodeFlow>(FLOW_KEY);

export function clearFlow() {
  sessionStorage.removeItem(FLOW_KEY);
  sessionStorage.removeItem(RESET_KEY);
}

/** The checked reset code, used once by the new-password page. */
export function saveResetCode(value: { verificationId: string; code: string }) {
  sessionStorage.setItem(RESET_KEY, JSON.stringify(value));
}

export const readResetCode = () => read<{ verificationId: string; code: string }>(RESET_KEY);
