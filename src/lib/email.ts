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

export async function sendEmail({ to, subject, html }: SendEmailParams) {
  // 1. Try Gmail SMTP first if configured (allows sending to anyone without custom domain)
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
    } catch (gmailErr: any) {
      console.error('Gmail SMTP error:', gmailErr);
      // Fall through to Resend or simulation
    }
  }

  // 2. Fall back to Resend
  const resend = getResendClient();
  const fromEmail = process.env.RESEND_FROM_EMAIL || 'onboarding@resend.dev';

  if (!resend) {
    console.warn(
      `[Email Simulation] To: ${to} | Subject: "${subject}". Neither GMAIL nor RESEND configured.`
    );
    return { id: 'simulated-email-id' };
  }

  try {
    const { data, error } = await resend.emails.send({
      from: `ColabWithHasan <${fromEmail}>`,
      to,
      subject,
      html,
    });

    if (error) {
      console.error('Resend email error:', error);
      return { error: error.message };
    }

    return data;
  } catch (err: any) {
    console.error('Resend email exception:', err);
    return { error: err.message || 'Failed to send email' };
  }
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
