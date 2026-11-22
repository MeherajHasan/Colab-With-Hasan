import { redirect } from 'next/navigation';
import Link from 'next/link';
import { AlertTriangle, Lock } from 'lucide-react';
import { createClient } from '@/lib/supabase/server';
import { isSupabaseConfigured } from '@/lib/supabase/config';
import { LoginForm } from './LoginForm';
import { SetupBanner, ThemeToggle } from '@/components/ui';
import { PageTransition } from '@/components/layout/PageTransition';

export const metadata = {
  title: 'Sign In — Collaborator Portal | Meheraj Hasan',
  description:
    'Sign in to the Research Collaborator Portal to manage manuscripts, tasks, and reviews.',
};

export default async function LoginPage({
  searchParams,
}: {
  searchParams?: Promise<{ deactivated?: string; error?: string }>;
}) {
  const params = await searchParams;
  const configured = isSupabaseConfigured();

  if (configured && !params?.deactivated && !params?.error) {
    try {
      const supabase = await createClient();
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (user) redirect('/dashboard');
    } catch {
      // Ignore in development
    }
  }

  return (
    <div className="flex-1 flex flex-col justify-between">
      <div>
        {!configured && <SetupBanner />}

        <header className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <span className="font-display text-sm sm:text-base font-semibold tracking-tight text-ink inline-flex items-center gap-1.5">
              <span>Meheraj Hasan</span>
              <span
                aria-hidden="true"
                className="inline-block w-[6px] h-[6px] bg-signal translate-y-[1px]"
              />
            </span>
            <span aria-hidden="true" className="hidden sm:inline-block h-3.5 w-px bg-hairline" />
            <span className="hidden sm:inline-block font-display text-xs text-slate">
              Collaborator Portal
            </span>
          </div>

          <ThemeToggle />
        </header>
      </div>

      <main className="flex-1 flex items-center justify-center px-4 py-8 sm:py-10">
        <PageTransition className="w-full max-w-[420px]">
          {/* Editorial identity header */}
          <div className="mb-6">
            <div className="inline-flex items-center gap-2 mb-2.5">
              <span aria-hidden="true" className="inline-block w-1.5 h-1.5 bg-signal" />
              <span className="font-display text-xs font-medium text-slate">
                Medical AI &amp; Computer Vision Research Lab
              </span>
            </div>
            <h1 className="font-display font-semibold text-ink tracking-tight leading-[1.12] text-[clamp(1.75rem,3vw,2.15rem)]">
              Collaborator Portal
            </h1>
            <p className="font-serif text-sm text-slate mt-2 leading-relaxed">
              Sign in with your invited credentials to coordinate manuscripts, sequential experiments, and peer revisions.
            </p>
          </div>

          {/* Crisp architectural login card */}
          <div className="rounded-[2px] border border-hairline bg-surface/95 backdrop-blur-sm p-6 sm:p-7">
            <div className="flex items-center gap-2.5 mb-5 pb-4 border-b border-hairline">
              <div className="w-8 h-8 rounded-[2px] border border-signal/35 bg-signal-dim text-signal flex items-center justify-center shrink-0">
                <Lock size={15} />
              </div>
              <div>
                <h2 className="font-display text-sm font-semibold text-ink leading-tight">
                  Welcome back
                </h2>
                <p className="font-serif text-xs text-slate">
                  Enter your credentials to continue
                </p>
              </div>
            </div>

            {params?.deactivated && (
              <div
                role="alert"
                className="mb-5 flex items-start gap-2.5 rounded-[2px] bg-status-pending-bg border border-status-pending/30 p-3 text-xs text-status-pending font-display"
              >
                <AlertTriangle size={15} className="shrink-0 mt-0.5" />
                <span>
                  This account has been deactivated or requires signing in again.
                </span>
              </div>
            )}

            <LoginForm isConfigured={configured} />

            <div className="mt-6 pt-4 border-t border-hairline flex flex-col gap-2.5 text-xs font-display">
              <Link
                href="/set-password"
                className="inline-flex items-center justify-between text-signal hover:underline font-medium py-0.5"
              >
                <span>First time here? Set password with invite code</span>
                <span aria-hidden="true">→</span>
              </Link>
              <Link
                href="/reset-password"
                className="text-slate hover:text-ink transition-colors py-0.5"
              >
                Forgot password? Request a verification code
              </Link>
            </div>
          </div>

          <p className="font-serif text-xs text-slate text-center mt-5">
            Access is invite-only. Contact your project owner for an invitation.
          </p>
        </PageTransition>
      </main>

      <div className="h-4" />
    </div>
  );
}
