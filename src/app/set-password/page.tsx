import { Suspense } from 'react';
import { OtpPasswordForm } from '@/components/auth/OtpPasswordForm';

export const metadata = {
  title: 'Set Your Password — ColabWithHasan',
  description: 'Set up your password for your new ColabWithHasan account.',
};

export default function SetPasswordPage() {
  return (
    <div className="min-h-screen flex items-center justify-center px-4 py-12">
      <Suspense>
        <OtpPasswordForm
          purpose="invite_setup"
          title="Set your password"
          description="Enter the 6-digit code from your invite email, then choose a password."
        />
      </Suspense>
    </div>
  );
}
