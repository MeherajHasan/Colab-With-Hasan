import { Suspense } from 'react';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { OtpPasswordForm } from '@/components/auth/OtpPasswordForm';
import { ThemeToggle } from '@/components/ui';

export const metadata = {
  title: 'Set Your Password — Collaborator Portal | Meheraj Hasan',
  description: 'Set up your password for your invited Collaborator Portal account.',
};

export default function SetPasswordPage() {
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
            purpose="invite_setup"
            title="Set your password"
            description="Enter the 6-digit code from your invite email, then choose a password."
          />
        </Suspense>
      </main>

      <div className="h-8" />
    </div>
  );
}
