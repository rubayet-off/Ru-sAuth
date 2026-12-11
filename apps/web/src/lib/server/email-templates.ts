import type { CodeEmailTemplate, NoticeEmailTemplate } from "@rusauth/core/email";
import { escapeHtml } from "@rusauth/core/email";

// Same colours as the website.
const ACCENT = "#BA5B55";
const MUTED = "#787878";

const COPY: Record<string, { heading: string; intro: string }> = {
  "email-verification": { heading: "Verify your email", intro: "Use this code to confirm your email address and finish creating your account." },
  "password-reset": { heading: "Reset your password", intro: "Use this code to choose a new password." },
  "add-password": { heading: "Add a password", intro: "Use this code to add a password to your account." },
  "change-email": { heading: "Confirm your new email", intro: "Use this code to make this the email address of your account." },
  "confirm-change-email": { heading: "Confirm it's you", intro: "Use this code to confirm changing your account's email address." },
  "confirm-delete-account": { heading: "Confirm account deletion", intro: "Use this code to permanently delete your account. This cannot be undone." },
};

function frame(title: string, body: string): string {
  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="light dark" />
    <title>${escapeHtml(title)}</title>
  </head>
  <body style="margin:0;padding:24px 16px;font-family:Arial,Helvetica,sans-serif;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:480px;margin:0 auto;">
      <tr>
        <td style="padding:0 0 28px;">
          <table role="presentation" cellspacing="0" cellpadding="0" style="width:auto;">
            <tr>
              <td style="font-size:24px;line-height:24px;font-weight:800;letter-spacing:-0.6px;padding:0 0 4px;">
                <span style="color:${ACCENT};">Ru's</span><span>Auth</span><span style="display:inline-block;width:6px;height:6px;border-radius:50%;background-color:${ACCENT};margin-left:4px;vertical-align:2px;"></span>
              </td>
            </tr>
            <tr><td height="2" style="height:2px;font-size:0;line-height:0;background-color:${ACCENT};border-radius:2px;">&nbsp;</td></tr>
            <tr><td style="padding:4px 0 0;font-size:12px;line-height:12px;font-weight:500;letter-spacing:0.3px;color:${MUTED};">Safer Than Condoms</td></tr>
          </table>
        </td>
      </tr>
      <tr><td>${body}</td></tr>
    </table>
  </body>
</html>`;
}

export const codeTemplate: CodeEmailTemplate = ({ appName, code, purpose, expiresInMinutes }) => {
  const copy = COPY[purpose] ?? { heading: "Your code", intro: "Use this code to continue." };
  const safeCode = escapeHtml(code);

  const body = `
    <h1 style="margin:0 0 12px;font-size:20px;line-height:1.4;font-weight:700;">${escapeHtml(copy.heading)}</h1>
    <p style="margin:0 0 24px;font-size:14px;line-height:1.7;">${escapeHtml(copy.intro)}</p>
    <p style="margin:0 0 8px;font-size:11px;font-weight:700;letter-spacing:1.5px;color:${MUTED};">YOUR CODE</p>
    <p style="margin:0 0 24px;padding:16px 12px;text-align:center;font-family:'Courier New',Courier,monospace;font-size:32px;line-height:1;font-weight:700;letter-spacing:8px;border:1px solid ${ACCENT};border-radius:8px;">${safeCode}</p>
    <p style="margin:0 0 8px;font-size:13px;line-height:1.6;color:${MUTED};">This code expires in ${expiresInMinutes} minutes. Never share it with anyone, ${escapeHtml(appName)} will never ask you for it.</p>
    <p style="margin:0;font-size:13px;line-height:1.6;color:${MUTED};">If you did not request this, you can safely ignore this email.</p>`;

  return {
    subject: `${copy.heading} - ${appName}`,
    html: frame(copy.heading, body),
    text: `${copy.intro}\n\n${code}\n\nThis code expires in ${expiresInMinutes} minutes. If you did not request it, ignore this email.`,
  };
};

export const emailChangedNotice: NoticeEmailTemplate = ({ appName, newEmailMasked }) => {
  const heading = "Your email address was changed";
  const body = `
    <h1 style="margin:0 0 12px;font-size:20px;line-height:1.4;font-weight:700;">${heading}</h1>
    <p style="margin:0 0 16px;font-size:14px;line-height:1.7;">The email address of your ${escapeHtml(appName)} account was changed to <strong>${escapeHtml(newEmailMasked)}</strong>.</p>
    <p style="margin:0;font-size:13px;line-height:1.6;color:${MUTED};">If you did not make this change, reset your password right away.</p>`;

  return {
    subject: `${heading} - ${appName}`,
    html: frame(heading, body),
    text: `The email address of your ${appName} account was changed to ${newEmailMasked}. If this was not you, reset your password right away.`,
  };
};
