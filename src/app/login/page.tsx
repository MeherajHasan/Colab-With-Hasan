import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { isSupabaseConfigured } from '@/lib/supabase/config';
import { LoginForm } from './LoginForm';
import { SetupBanner } from '@/components/ui';

export const metadata = {
  title: 'Sign In — ColabWithHasan',
  description: 'Sign in to your ColabWithHasan account to manage your research projects and tasks.',
};

export default async function LoginPage({
  searchParams,
}: {
  searchParams?: Promise<{ deactivated?: string; error?: string }>;
}) {
  const params = await searchParams;
  const configured = isSupabaseConfigured();

  // If Supabase is configured and already logged in (and no error/deactivated flag), redirect to dashboard
  if (configured && !params?.deactivated && !params?.error) {
    try {
      const supabase = await createClient();
      const { data: { user } } = await supabase.auth.getUser();
      if (user) redirect('/dashboard');
    } catch {
      // Ignore in development
    }
  }

  return (
    <div className="min-h-screen flex flex-col justify-between">
      {!configured && <SetupBanner />}

      <div className="flex-1 flex items-center justify-center px-4 py-12">
        <div className="w-full max-w-sm">
          {/* Logo / App name */}
          <div className="text-center mb-8">
            <h1 className="text-2xl font-bold text-text-primary tracking-tight">
              ColabWithHasan
            </h1>
            <p className="text-sm text-text-muted mt-1">
              Research Task Collaboration
            </p>
          </div>

          {/* Login card */}
          <div className="card p-6">
            <h2 className="text-lg font-semibold text-text-primary mb-1">
              Sign in
            </h2>
            <p className="text-sm text-text-secondary mb-6">
              Enter your credentials to access your projects.
            </p>

            {params?.deactivated && (
              <div className="mb-4 rounded-md bg-warning/10 border border-warning/20 p-3 text-xs text-warning">
                This account has been deactivated or requires signing in again.
              </div>
            )}

            <LoginForm isConfigured={configured} />

            <div className="mt-5 pt-3 border-t border-border/50 flex flex-col items-center gap-2 text-xs">
              <a
                href="/set-password"
                className="text-accent hover:underline font-medium"
              >
                First time? Set password with invite code →
              </a>
              <a
                href="/reset-password"
                className="text-text-muted hover:text-text-primary transition-colors"
              >
                Forgot password?
              </a>
            </div>
          </div>

          <p className="text-xs text-text-muted text-center mt-6">
            No account? Contact your project owner for an invitation.
          </p>
        </div>
      </div>
      <div />
    </div>
  );
}
