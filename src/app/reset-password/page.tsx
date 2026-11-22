import { Suspense } from 'react';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { OtpPasswordForm } from '@/components/auth/OtpPasswordForm';
import { ThemeToggle } from '@/components/ui';

export const metadata = {
  title: 'Reset Password — Collaborator Portal | Meheraj Hasan',
  description: 'Reset your Collaborator Portal password using a verification code.',
};

export default function ResetPasswordPage() {
  return (
    <div className="flex-1 flex flex-col justify-between">
      <header className="mx-auto w-full max-w-6xl px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between">
        <Link
          href="/login"
          className="inline-flex items-center gap-1.5 font-display text-xs font-medium text-slate hover:text-ink transition-colors"
        >
          <ArrowLeft size={14} />
          <span>Back to sign in</span>
        </Link>
        <ThemeToggle />
      </header>

      <main className="flex-1 flex items-center justify-center px-4 py-8">
        <Suspense>
          <OtpPasswordForm
            purpose="password_reset"
            title="Reset your password"
            description="Enter the 6-digit code sent to your email, then choose a new password."
          />
        </Suspense>
      </main>

      <div className="h-8" />
    </div>
  );
}
