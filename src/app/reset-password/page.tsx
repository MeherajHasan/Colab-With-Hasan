import { Suspense } from 'react';
import { OtpPasswordForm } from '@/components/auth/OtpPasswordForm';

export const metadata = {
  title: 'Reset Password — ColabWithHasan',
  description: 'Reset your ColabWithHasan password using a verification code.',
};

export default function ResetPasswordPage() {
  return (
    <div className="min-h-screen flex items-center justify-center px-4 py-12">
      <Suspense>
        <OtpPasswordForm
          purpose="password_reset"
          title="Reset your password"
          description="Enter the 6-digit code sent to your email, then choose a new password."
        />
      </Suspense>
    </div>
  );
}
