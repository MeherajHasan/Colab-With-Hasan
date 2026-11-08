import type { Instrumentation } from 'next';

// Emails the admin when the server hits an unexpected error (a page, server action or
// API route that throws). Set ADMIN_ALERT_EMAIL in Vercel to turn it on.
// Uses Resend's HTTP API with fetch so it works in every runtime.

const THROTTLE_MS = 10 * 60 * 1000; // same error at most once per 10 minutes
const MAX_PER_HOUR = 10; // and never more than 10 alerts an hour

// Per server instance; enough to stop one broken page from flooding the inbox.
const lastSent = new Map<string, number>();
let hourStart = 0;
let sentThisHour = 0;

// Errors Next.js uses for control flow (redirect(), notFound(), dynamic rendering); not bugs.
const IGNORED_DIGESTS = ['NEXT_REDIRECT', 'NEXT_NOT_FOUND', 'NEXT_HTTP_ERROR_FALLBACK', 'DYNAMIC_SERVER_USAGE', 'BAILOUT_TO_CLIENT_SIDE_RENDERING'];

const EXPECTED_MESSAGES = ['Not authenticated', 'Unauthorized', 'Profile not found'];

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

export const onRequestError: Instrumentation.onRequestError = async (err, request, context) => {
  try {
    const to = process.env.ADMIN_ALERT_EMAIL;
    const apiKey = process.env.RESEND_API_KEY;
    // Only the live site (not local dev or Vercel preview deployments)
    const isProduction = process.env.VERCEL_ENV
      ? process.env.VERCEL_ENV === 'production'
      : process.env.NODE_ENV === 'production';
    if (!to || !apiKey || !isProduction) return;

    const message = err instanceof Error ? err.message : String(err);
    const digest =
      typeof err === 'object' && err !== null && 'digest' in err ? String((err as { digest: unknown }).digest) : '';
    if (IGNORED_DIGESTS.some((d) => digest.startsWith(d) || message.startsWith(d))) return;
    // Expected "not allowed" errors thrown by the auth helpers in server actions (signed-out
    // or non-admin calls); anyone could trigger these, so they aren't worth an email.
    if (EXPECTED_MESSAGES.some((m) => message.startsWith(m))) return;

    const now = Date.now();
    const key = `${context.routePath}|${message.slice(0, 200)}`;
    if (now - (lastSent.get(key) ?? 0) < THROTTLE_MS) return;
    if (now - hourStart > 60 * 60 * 1000) {
      hourStart = now;
      sentThisHour = 0;
    }
    if (sentThisHour >= MAX_PER_HOUR) return;
    lastSent.set(key, now);
    sentThisHour++;

    const stack = err instanceof Error && err.stack ? err.stack.split('\n').slice(0, 12).join('\n') : '';
    const rows: [string, string][] = [
      ['When', new Date(now).toISOString()],
      ['Where', `${request.method} ${request.path}`],
      ['Route', `${context.routePath} (${context.routeType})`],
      ['Error', message],
      ['Digest', digest || '-'],
    ];

    const html = `
      <div style="font-family:system-ui,sans-serif;font-size:14px;color:#111">
        <h2 style="margin:0 0 12px">Server error on ColabWithHasan</h2>
        <table style="border-collapse:collapse">
          ${rows
            .map(
              ([k, v]) =>
                `<tr><td style="padding:4px 12px 4px 0;color:#666;vertical-align:top">${k}</td><td style="padding:4px 0">${escapeHtml(v)}</td></tr>`
            )
            .join('')}
        </table>
        ${stack ? `<pre style="background:#f4f4f5;padding:12px;border-radius:6px;font-size:12px;overflow:auto">${escapeHtml(stack)}</pre>` : ''}
        <p style="color:#666">Full details: Vercel → project → Logs (search for the digest).</p>
      </div>`;

    const from = process.env.RESEND_FROM_EMAIL || 'onboarding@resend.dev';
    await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(5000),
      body: JSON.stringify({
        from: `ColabWithHasan Alerts <${from}>`,
        to,
        subject: `⚠️ Server error: ${message.slice(0, 80)}`,
        html,
      }),
    });
  } catch {
    // Never let alerting itself cause trouble
  }
};
