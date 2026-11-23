import 'server-only';
import { Resend } from 'resend';
import nodemailer from 'nodemailer';

function getGmailTransporter() {
  const user = process.env.GMAIL_USER;
  const pass = process.env.GMAIL_APP_PASSWORD;
  if (!user || !pass || user.trim() === '' || pass.trim() === '') {
    return null;
  }
  return nodemailer.createTransport({
    service: 'gmail',
    auth: { user: user.trim(), pass: pass.trim().replace(/\s+/g, '') },
  });
}

function getResendClient() {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey || apiKey.trim() === '') {
    return null;
  }
  return new Resend(apiKey);
}

interface SendEmailParams {
  to: string;
  subject: string;
  html: string;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Sends an email. Resend (from the verified meherajhasan.me domain) is used first;
 * Gmail SMTP is only a fallback when Resend isn't configured or fails.
 * Gmail used to go first, but mail sent through Gmail SMTP *to the same Gmail account*
 * only lands in its Sent folder, so the admin never saw notifications addressed to them.
 */
export async function sendEmail({ to, subject, html }: SendEmailParams) {
  const resend = getResendClient();
  let lastError: string | null = null;

  // 1. Resend
  if (resend) {
    const fromEmail = process.env.RESEND_FROM_EMAIL || 'onboarding@resend.dev';
    // Several notifications can go out at the same moment (e.g. a comment notifies
    // everyone on the task); retry briefly if Resend's per-second limit is hit.
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const { data, error } = await resend.emails.send({
          from: `ColabWithHasan <${fromEmail}>`,
          to,
          subject,
          html,
        });

        if (!error) return data;

        // Only the per-second limit is worth retrying (daily/monthly quota errors are not)
        if (error.name === 'rate_limit_exceeded' && attempt < 3) {
          await sleep(700 * (attempt + 1));
          continue;
        }
        console.error('Resend email error:', error);
        lastError = error.message;
        break;
      } catch (err) {
        console.error('Resend email exception:', err);
        lastError = err instanceof Error ? err.message : 'Failed to send email';
        break;
      }
    }
  }

  // 2. Gmail SMTP fallback
  const gmailTransporter = getGmailTransporter();
  if (gmailTransporter) {
    try {
      const info = await gmailTransporter.sendMail({
        from: `"ColabWithHasan" <${process.env.GMAIL_USER}>`,
        to,
        subject,
        html,
      });
      return { id: info.messageId };
    } catch (gmailErr) {
      console.error('Gmail SMTP error:', gmailErr);
      lastError = (gmailErr instanceof Error && gmailErr.message) || lastError || 'Failed to send email';
    }
  }

  if (lastError) return { error: lastError };

  console.warn(
    `[Email Simulation] To: ${to} | Subject: "${subject}". Neither RESEND nor GMAIL configured.`
  );
  return { id: 'simulated-email-id' };
}

// ---- Helpers ----

/** Public URL of the app, used for links in emails. */
export function appUrl() {
  return (process.env.NEXT_PUBLIC_APP_URL || 'https://colab.meherajhasan.me').replace(/\/+$/, '');
}

/** Escape user-provided text (task titles, comments, names) before putting it in email HTML. */
export function escapeHtml(value: string | null | undefined) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ---- Email templates ----

export function otpEmailHtml(code: string, purpose: 'invite_setup' | 'password_reset') {
  const title =
    purpose === 'invite_setup'
      ? 'Welcome to ColabWithHasan — Set Your Password'
      : 'ColabWithHasan — Password Reset';

  const instruction =
    purpose === 'invite_setup'
      ? "You've been invited to ColabWithHasan. Use the code below to set up your password."
      : "You (or an administrator) requested a password reset. Use the code below to set a new password.";

  return `
    <!DOCTYPE html>
    <html>
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
      </head>
      <body style="margin:0; padding:0; background:#111417; font-family:system-ui,-apple-system,sans-serif;">
        <table width="100%" cellpadding="0" cellspacing="0" style="background:#111417; padding:40px 20px;">
          <tr>
            <td align="center">
              <table width="100%" cellpadding="0" cellspacing="0" style="max-width:460px; background:#1a1e22; border-radius:12px; border:1px solid #2a2f34; padding:40px;">
                <tr>
                  <td>
                    <h1 style="margin:0 0 8px; font-size:20px; font-weight:600; color:#f2f2f2;">
                      ${title}
                    </h1>
                    <p style="margin:0 0 24px; font-size:14px; color:#a3a9ad; line-height:1.6;">
                      ${instruction}
                    </p>
                    <div style="background:#21262b; border-radius:10px; padding:20px; text-align:center; margin-bottom:24px;">
                      <span style="font-size:32px; font-weight:700; letter-spacing:8px; color:#4f8cff; font-family:monospace;">
                        ${code}
                      </span>
                    </div>
                    <p style="margin:0 0 4px; font-size:13px; color:#6b7176;">
                      This code expires in <strong style="color:#e0a63e;">10 minutes</strong>.
                    </p>
                    <p style="margin:0; font-size:13px; color:#6b7176;">
                      If you didn't request this, you can safely ignore this email.
                    </p>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
        </table>
      </body>
    </html>
  `;
}

export function taskAssignmentEmailHtml(
  projectName: string,
  taskTitle: string,
  assignedByName: string,
  isReassignment: boolean
) {
  projectName = escapeHtml(projectName);
  taskTitle = escapeHtml(taskTitle);
  assignedByName = escapeHtml(assignedByName);

  const title = isReassignment
    ? `Task Reassigned — ${projectName}`
    : `New Task Assigned — ${projectName}`;

  const instruction = isReassignment
    ? `You've been reassigned a task by ${assignedByName}.`
    : `${assignedByName} assigned you a new task.`;

  return `
    <!DOCTYPE html>
    <html>
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
      </head>
      <body style="margin:0; padding:0; background:#111417; font-family:system-ui,-apple-system,sans-serif;">
        <table width="100%" cellpadding="0" cellspacing="0" style="background:#111417; padding:40px 20px;">
          <tr>
            <td align="center">
              <table width="100%" cellpadding="0" cellspacing="0" style="max-width:460px; background:#1a1e22; border-radius:12px; border:1px solid #2a2f34; padding:40px;">
                <tr>
                  <td>
                    <h1 style="margin:0 0 8px; font-size:20px; font-weight:600; color:#f2f2f2;">
                      ${title}
                    </h1>
                    <p style="margin:0 0 16px; font-size:14px; color:#a3a9ad; line-height:1.6;">
                      ${instruction}
                    </p>
                    <div style="background:#21262b; border-radius:10px; padding:16px; margin-bottom:24px;">
                      <p style="margin:0 0 4px; font-size:11px; color:#6b7176; text-transform:uppercase; letter-spacing:1px;">
                        Task
                      </p>
                      <p style="margin:0; font-size:16px; font-weight:600; color:#f2f2f2;">
                        ${taskTitle}
                      </p>
                    </div>
                    <p style="margin:0; font-size:13px; color:#6b7176;">
                      <a href="${appUrl()}/dashboard" style="color:#4f8cff; text-decoration:none;">Log in to ColabWithHasan</a> to view your tasks and get started.
                    </p>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
        </table>
      </body>
    </html>
  `;
}

/**
 * Generic email for in-app notifications (task completed, comment, project updated, ...).
 * Same look as the other ColabWithHasan emails.
 */
export function notificationEmailHtml({
  recipientName,
  title,
  message,
  link,
}: {
  recipientName?: string | null;
  title: string;
  message?: string | null;
  link: string;
}) {
  const greeting = recipientName ? `Hi ${escapeHtml(recipientName)},` : 'Hi,';

  return `
    <!DOCTYPE html>
    <html>
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
      </head>
      <body style="margin:0; padding:0; background:#111417; font-family:system-ui,-apple-system,sans-serif;">
        <table width="100%" cellpadding="0" cellspacing="0" style="background:#111417; padding:40px 20px;">
          <tr>
            <td align="center">
              <table width="100%" cellpadding="0" cellspacing="0" style="max-width:460px; background:#1a1e22; border-radius:12px; border:1px solid #2a2f34; padding:40px;">
                <tr>
                  <td>
                    <p style="margin:0 0 12px; font-size:14px; color:#a3a9ad;">
                      ${greeting}
                    </p>
                    <h1 style="margin:0 0 16px; font-size:18px; font-weight:600; color:#f2f2f2; line-height:1.4;">
                      ${escapeHtml(title)}
                    </h1>
                    ${
                      message
                        ? `<div style="background:#21262b; border-radius:10px; padding:16px; margin-bottom:24px;">
                      <p style="margin:0; font-size:14px; color:#e6e6e6; line-height:1.6; white-space:pre-wrap;">${escapeHtml(message)}</p>
                    </div>`
                        : ''
                    }
                    <a href="${escapeHtml(link)}" style="display:inline-block; background:#4f8cff; color:#ffffff; text-decoration:none; font-size:14px; font-weight:600; padding:10px 18px; border-radius:8px;">
                      Open in ColabWithHasan
                    </a>
                    <p style="margin:24px 0 0; font-size:12px; color:#6b7176;">
                      You're receiving this because you're part of a project on ColabWithHasan.
                    </p>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
        </table>
      </body>
    </html>
  `;
}
