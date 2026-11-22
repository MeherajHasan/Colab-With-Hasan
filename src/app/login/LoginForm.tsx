'use client';

import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { useRouter } from 'next/navigation';
import { Loader2, ArrowRight, AlertCircle } from 'lucide-react';
import { FloatingInput } from '@/components/ui';

const loginSchema = z.object({
  email: z.string().email('Please enter a valid email address.'),
  password: z.string().min(1, 'Password is required.'),
});

type LoginValues = z.infer<typeof loginSchema>;

interface LoginFormProps {
  isConfigured?: boolean;
}

export function LoginForm({ isConfigured = true }: LoginFormProps) {
  const [error, setError] = useState<string | null>(null);
  const [isRedirecting, setIsRedirecting] = useState(false);
  const router = useRouter();

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<LoginValues>({
    resolver: zodResolver(loginSchema),
  });

  async function onSubmit(values: LoginValues) {
    setError(null);

    if (!isConfigured) {
      setError(
        'Supabase is not configured yet in .env.local. Click "Explore Demo Mode" below to preview the UI.'
      );
      return;
    }

    const supabase = createClient();

    const { error: signInError } = await supabase.auth.signInWithPassword({
      email: values.email,
      password: values.password,
    });

    if (signInError) {
      setError(
        signInError.message === 'Invalid login credentials'
          ? 'Invalid email or password.'
          : signInError.message
      );
      return;
    }

    setIsRedirecting(true);
    window.location.href = '/dashboard';
  }

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="space-y-5">
      {error && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-[2px] bg-status-danger-bg border border-status-danger/30 px-3.5 py-2.5 font-display text-xs sm:text-sm text-status-danger"
        >
          <AlertCircle size={15} className="shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      <FloatingInput
        id="login-email"
        type="email"
        label="Email address"
        autoComplete="email"
        error={errors.email?.message}
        {...register('email')}
      />

      <FloatingInput
        id="login-password"
        type="password"
        label="Password"
        autoComplete="current-password"
        error={errors.password?.message}
        {...register('password')}
      />

      <button
        type="submit"
        disabled={isSubmitting || isRedirecting}
        className="btn btn-primary w-full min-h-[44px]"
      >
        {isRedirecting ? (
          <>
            <Loader2 size={16} className="animate-spin" />
            <span>Entering workspace…</span>
          </>
        ) : isSubmitting ? (
          <>
            <Loader2 size={16} className="animate-spin" />
            <span>Signing in…</span>
          </>
        ) : (
          <>
            <span>Sign in</span>
            <ArrowRight size={15} />
          </>
        )}
      </button>

      {!isConfigured && (
        <div className="pt-3 border-t border-hairline">
          <button
            type="button"
            onClick={() => router.push('/dashboard')}
            className="btn btn-secondary w-full min-h-[44px]"
          >
            <span>Explore Demo Mode</span>
            <ArrowRight size={15} />
          </button>
        </div>
      )}
    </form>
  );
}
