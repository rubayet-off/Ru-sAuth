import type { ClientError } from "@rusauth/client";

function waitText(seconds: number): string {
  if (seconds < 60) return `${seconds} second${seconds === 1 ? "" : "s"}`;
  const minutes = Math.ceil(seconds / 60);
  return `${minutes} minute${minutes === 1 ? "" : "s"}`;
}

/** A friendly sentence for any error the auth API returns. */
export function errorMessage(error: ClientError): string {
  const details = error.details ?? {};

  switch (error.code) {
    case "WEAK_PASSWORD": {
      const problems = Array.isArray(details.problems) ? (details.problems as string[]) : [];
      const min = problems.find((p) => p.startsWith("min_length:"));
      const max = problems.find((p) => p.startsWith("max_length:"));
      if (min) return `Password must be at least ${min.split(":")[1]} characters.`;
      if (max) return `Password must be at most ${max.split(":")[1]} characters.`;
      if (problems.includes("missing_letter")) return "Password must contain at least one letter.";
      if (problems.includes("missing_number")) return "Password must contain at least one number.";
      if (problems.includes("missing_symbol")) return "Password must contain at least one symbol, such as ! @ # $.";
      if (problems.includes("same_as_email")) return "Password must not be the same as your email.";
      return "Please choose a stronger password.";
    }
    case "RATE_LIMITED":
      return error.retryAfter
        ? `Too many attempts. Please try again in ${waitText(error.retryAfter)}.`
        : "Too many attempts. Please try again later.";
    case "INVALID_CODE":
      return typeof details.attemptsRemaining === "number"
        ? `Wrong code. ${details.attemptsRemaining} attempt${details.attemptsRemaining === 1 ? "" : "s"} left.`
        : "The code is invalid or has expired.";
    case "TOO_MANY_ATTEMPTS":
      return "Too many wrong codes. Please request a new code.";
    case "INVALID_CREDENTIALS":
      return "Incorrect email or password.";
    case "ACCOUNT_SUSPENDED":
      return typeof details.until === "string"
        ? `This account is suspended until ${new Date(details.until).toLocaleString()}.`
        : "This account is suspended. Contact the administrator.";
    case "SIGN_UP_DISABLED":
      return "Sign-up is closed. Ask an administrator for an account.";
    case "EMAIL_IN_USE":
      return "An account with this email already exists.";
    case "INVALID_IMAGE":
      if (details.reason === "format") return "Please choose a PNG, JPG or JPEG image.";
      if (details.reason === "size") return "The image is too large.";
      return "This image could not be used. Please try another one.";
    case "UNAUTHORIZED":
      return "Your session has ended. Please log in again.";
    case "NETWORK_ERROR":
      return "Could not reach the server. Check your connection.";
    default:
      return error.message || "Something went wrong. Please try again.";
  }
}
