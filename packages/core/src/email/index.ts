import type { EmailAdapter, EmailMessage, VerificationPurpose } from "../types.ts";

/* ------------------------------------------------------------------ */
/* Templates                                                           */
/* ------------------------------------------------------------------ */

export interface CodeEmailContext {
  appName: string;
  code: string;
  purpose: VerificationPurpose;
  expiresInMinutes: number;
  to: string;
  /** A sign-in link, when the app gives one (email-code sign-in). */
  link?: string;
}

export type CodeEmailTemplate = (
  context: CodeEmailContext,
) => Omit<EmailMessage, "to">;

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const COPY: Record<VerificationPurpose, { subject: string; intro: string }> = {
  "email-verification": {
    subject: "Verify your email",
    intro: "Use this code to verify your email address.",
  },
  "password-reset": {
    subject: "Reset your password",
    intro: "Use this code to reset your password.",
  },
  "add-password": {
    subject: "Confirm it's you",
    intro: "Use this code to add a password to your account.",
  },
  "change-email": {
    subject: "Confirm your new email",
    intro: "Use this code to make this your account's email address.",
  },
  "confirm-change-email": {
    subject: "Confirm it's you",
    intro: "Use this code to confirm changing your account's email address.",
  },
  "confirm-two-factor": {
    subject: "Confirm it's you",
    intro: "Use this code to confirm turning on two-factor sign-in.",
  },
  "sign-in": {
    subject: "Your sign-in code",
    intro: "Use this code to sign in.",
  },
  "confirm-delete-account": {
    subject: "Confirm deleting your account",
    intro: "Use this code to confirm permanently deleting your account. This cannot be undone.",
  },
};

/** A plain, accessible default. Replace it with `email.templates`. */
export const defaultCodeTemplate: CodeEmailTemplate = (context) => {
  const copy = COPY[context.purpose];
  const app = escapeHtml(context.appName);
  const code = escapeHtml(context.code);
  const minutes = context.expiresInMinutes;

  return {
    subject: `${copy.subject} - ${context.appName}`,
    text:
      `${copy.intro}\n\n${context.code}\n\n` +
      (context.link ? `Or open this link: ${context.link}\n\n` : "") +
      `This code expires in ${minutes} minutes. If you did not request it, you can ignore this email.`,
    html:
      `<div style="font-family:Arial,Helvetica,sans-serif;max-width:480px;margin:0 auto;padding:24px;color:#111">` +
      `<h1 style="font-size:20px;margin:0 0 16px">${app}</h1>` +
      `<p style="margin:0 0 16px">${escapeHtml(copy.intro)}</p>` +
      `<p style="font-size:28px;letter-spacing:6px;font-weight:bold;margin:0 0 16px">${code}</p>` +
      (context.link
        ? `<p style="margin:0 0 16px"><a href="${escapeHtml(context.link)}" style="color:#111">Sign in with one click</a></p>`
        : "") +
      `<p style="margin:0;color:#555;font-size:13px">This code expires in ${minutes} minutes. ` +
      `If you did not request it, you can ignore this email.</p></div>`,
  };
};

/** Security notices: emails that tell the user something changed. */
export type NoticeKind = "email-changed" | "organization-invite";

export interface NoticeEmailContext {
  appName: string;
  kind: NoticeKind;
  to: string;
  /** email-changed: the new address, masked (for example "ru•••••@example.com"). */
  newEmailMasked: string;
  /** organization-invite */
  organizationName?: string;
  inviterName?: string;
  role?: string;
  link?: string;
}

export type NoticeEmailTemplate = (context: NoticeEmailContext) => Omit<EmailMessage, "to">;

/** Sent to the old address after an email change. */
export const defaultNoticeTemplate: NoticeEmailTemplate = (context) => {
  if (context.kind === "organization-invite") {
    const org = context.organizationName ?? "an organization";
    const line = `${context.inviterName ?? "Someone"} invited you to join ${org} on ${context.appName} as ${context.role ?? "a member"}.`;
    const how = context.link
      ? "Open the link below while signed in with this email address."
      : `Sign in to ${context.appName} with this email address to accept.`;
    return {
      subject: `You are invited to ${org} - ${context.appName}`,
      text: `${line}\n\n${how}${context.link ? `\n\n${context.link}` : ""}\n\nIf you did not expect this, ignore this email.`,
      html:
        `<div style="font-family:Arial,Helvetica,sans-serif;max-width:480px;margin:0 auto;padding:24px;color:#111">` +
        `<h1 style="font-size:20px;margin:0 0 16px">${escapeHtml(context.appName)}</h1>` +
        `<p style="margin:0 0 16px">${escapeHtml(line)}</p>` +
        `<p style="margin:0 0 16px">${escapeHtml(how)}</p>` +
        (context.link ? `<p style="margin:0 0 16px"><a href="${escapeHtml(context.link)}" style="color:#111">Accept the invitation</a></p>` : "") +
        `<p style="margin:0;color:#555;font-size:13px">If you did not expect this, ignore this email.</p></div>`,
    };
  }

  const app = escapeHtml(context.appName);
  const masked = escapeHtml(context.newEmailMasked);
  const line = `The email address for your ${context.appName} account was changed to ${context.newEmailMasked}.`;
  const warn = "If you did not make this change, contact support right away.";

  return {
    subject: `Your email address was changed - ${context.appName}`,
    text: `${line}\n\n${warn}`,
    html:
      `<div style="font-family:Arial,Helvetica,sans-serif;max-width:480px;margin:0 auto;padding:24px;color:#111">` +
      `<h1 style="font-size:20px;margin:0 0 16px">${app}</h1>` +
      `<p style="margin:0 0 16px">The email address for your ${app} account was changed to <strong>${masked}</strong>.</p>` +
      `<p style="margin:0;color:#555;font-size:13px">${escapeHtml(warn)}</p></div>`,
  };
};

/* ------------------------------------------------------------------ */
/* Adapters                                                            */
/* ------------------------------------------------------------------ */

/**
 * Development only: prints emails to the console instead of sending them.
 * Refuses to run when NODE_ENV is "production" so codes never end up in
 * production logs.
 */
export function consoleEmail(): EmailAdapter {
  return {
    async send(message) {
      if (process.env.NODE_ENV === "production") {
        throw new Error("[rusauth] consoleEmail() must not be used in production.");
      }

      console.info(`[rusauth] email to ${message.to}: ${message.subject}\n${message.text}`);
    },
  };
}

/** The part of a Nodemailer transporter RusAuth uses. */
export interface NodemailerLikeTransport {
  sendMail(message: {
    from: string;
    to: string;
    subject: string;
    text: string;
    html: string;
  }): Promise<unknown>;
}

/**
 * Sends through a Nodemailer transporter you create (SMTP, Gmail, SES...).
 * RusAuth does not depend on Nodemailer itself.
 */
export function nodemailerEmail(
  transport: NodemailerLikeTransport,
  options: { from: string },
): EmailAdapter {
  return {
    async send(message) {
      await transport.sendMail({ from: options.from, ...message });
    },
  };
}

/** Sends through the Resend HTTP API with fetch (no SDK needed). */
export function resendEmail(options: {
  apiKey: string;
  from: string;
  fetch?: typeof fetch;
}): EmailAdapter {
  const doFetch = options.fetch ?? fetch;

  return {
    async send(message) {
      const response = await doFetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${options.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from: options.from,
          to: [message.to],
          subject: message.subject,
          html: message.html,
          text: message.text,
        }),
      });

      if (!response.ok) {
        throw new Error(`[rusauth] Resend rejected the email (HTTP ${response.status}).`);
      }
    },
  };
}

/** Collects emails in memory. For tests. */
export function memoryEmail(): EmailAdapter & { sent: EmailMessage[] } {
  const sent: EmailMessage[] = [];

  return {
    sent,
    async send(message) {
      sent.push(message);
    },
  };
}
