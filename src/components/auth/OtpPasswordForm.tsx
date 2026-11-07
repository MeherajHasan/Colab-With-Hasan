'use client';

import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useState, useRef, useCallback } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { verifyOtpAndSetPassword, requestPasswordReset } from '@/app/actions/auth';
import { Loader2, CheckCircle } from 'lucide-react';

const otpSchema = z.object({
  email: z.string().email('Please enter a valid email.'),
  otp: z.string().length(6, 'Enter the 6-digit code.'),
});

const passwordSchema = z
  .object({
    newPassword: z.string().min(8, 'Password must be at least 8 characters.'),
    confirmPassword: z.string(),
  })
  .refine((data) => data.newPassword === data.confirmPassword, {
    message: "Passwords don't match.",
    path: ['confirmPassword'],
  });

type OtpValues = z.infer<typeof otpSchema>;
type PasswordValues = z.infer<typeof passwordSchema>;

interface OtpPasswordFormProps {
  /** Whether this is for invite setup or password reset */
  purpose: 'invite_setup' | 'password_reset';
  /** Title to display */
  title: string;
  /** Description text */
  description: string;
}

export function OtpPasswordForm({ purpose, title, description }: OtpPasswordFormProps) {
  const searchParams = useSearchParams();
  // Password reset starts by asking for the email and sending a code, unless the link
  // already carries the email (then the code was sent already, e.g. by an admin reset).
  const [step, setStep] = useState<'request' | 'otp' | 'password' | 'success'>(
    purpose === 'password_reset' && !searchParams.get('email') ? 'request' : 'otp'
  );
  const [error, setError] = useState<string | null>(null);
  const [requestLoading, setRequestLoading] = useState(false);
  const [codeSentTo, setCodeSentTo] = useState<string | null>(null);
  const [resendLoading, setResendLoading] = useState(false);
  const [resendSuccess, setResendSuccess] = useState(false);
  const [verifiedEmail, setVerifiedEmail] = useState('');
  const [verifiedOtp, setVerifiedOtp] = useState('');

  const router = useRouter();

  // OTP digit refs for auto-advance
  const digitRefs = useRef<(HTMLInputElement | null)[]>([]);

  const otpForm = useForm<OtpValues>({
    resolver: zodResolver(otpSchema),
    defaultValues: {
      email: searchParams.get('email') || '',
      otp: '',
    },
  });

  const passwordForm = useForm<PasswordValues>({
    resolver: zodResolver(passwordSchema),
  });

  // OTP digit input handler (6 individual boxes, auto-advance)
  const [digits, setDigits] = useState<string[]>(['', '', '', '', '', '']);

  const handleDigitChange = useCallback(
    (index: number, value: string) => {
      if (!/^\d?$/.test(value)) return; // only single digit
      const newDigits = [...digits];
      newDigits[index] = value;
      setDigits(newDigits);

      // Update the form value
      const otpString = newDigits.join('');
      otpForm.setValue('otp', otpString);

      // Auto-advance to next input
      if (value && index < 5) {
        digitRefs.current[index + 1]?.focus();
      }
    },
    [digits, otpForm]
  );

  const handleDigitKeyDown = useCallback(
    (index: number, e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key === 'Backspace' && !digits[index] && index > 0) {
        digitRefs.current[index - 1]?.focus();
      }
    },
    [digits]
  );

  const handleDigitPaste = useCallback(
    (e: React.ClipboardEvent) => {
      e.preventDefault();
      const pasted = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, 6);
      const newDigits = Array.from({ length: 6 }, (_, i) => pasted[i] || '');
      setDigits(newDigits);
      otpForm.setValue('otp', newDigits.join(''));
      if (pasted.length === 6) {
        digitRefs.current[5]?.focus();
      } else {
        digitRefs.current[Math.min(pasted.length, 5)]?.focus();
      }
    },
    [otpForm]
  );

  // Step 0 (password reset): email the user a 6-digit code
  async function handleSendCode(e?: React.FormEvent) {
    e?.preventDefault();
    setError(null);
    const valid = await otpForm.trigger('email');
    if (!valid) return;
    const email = otpForm.getValues('email').trim();
    setRequestLoading(true);
    try {
      await requestPasswordReset(email);
    } catch {
      setRequestLoading(false);
      setError('Could not send the code. Please try again.');
      return;
    }
    setRequestLoading(false);
    setCodeSentTo(email);
    setStep('otp');
  }

  // Step 1: Verify OTP (just store it, proceed to password step)
  async function onOtpSubmit(values: OtpValues) {
    setError(null);
    setVerifiedEmail(values.email);
    setVerifiedOtp(values.otp);
    setStep('password');
  }

  // Step 2: Set new password
  async function onPasswordSubmit(values: PasswordValues) {
    setError(null);

    const result = await verifyOtpAndSetPassword({
      email: verifiedEmail,
      otp: verifiedOtp,
      newPassword: values.newPassword,
    });

    if (result.error) {
      setError(result.error);
      // If code is invalid, go back to OTP step
      if (result.error.includes('Invalid') || result.error.includes('expired')) {
        setStep('otp');
      }
      return;
    }

    setStep('success');
    setTimeout(() => router.push('/login'), 2000);
  }

  // Resend OTP
  async function handleResend() {
    const email = otpForm.getValues('email');
    if (!email) return;
    setResendLoading(true);
    setResendSuccess(false);

    await requestPasswordReset(email);

    setResendLoading(false);
    setResendSuccess(true);
    setTimeout(() => setResendSuccess(false), 5000);
  }

  return (
    <div className="w-full max-w-sm">
      <div className="text-center mb-8">
        <h1 className="text-2xl font-bold text-text-primary tracking-tight">
          ColabWithHasan
        </h1>
        <p className="text-sm text-text-muted mt-1">
          Research Task Collaboration
        </p>
      </div>

      <div className="card p-6">
        <h2 className="text-lg font-semibold text-text-primary mb-1">{title}</h2>
        <p className="text-sm text-text-secondary mb-6">
          {step === 'request'
            ? "Enter your account email and we'll send you a 6-digit code."
            : description}
        </p>

        {error && (
          <div className="rounded-[var(--radius)] bg-danger/10 border border-danger/20 px-4 py-3 text-sm text-danger mb-4">
            {error}
          </div>
        )}

        {/* Step 0 (password reset): request a code by email */}
        {step === 'request' && (
          <form onSubmit={handleSendCode} className="space-y-4">
            <div>
              <label
                htmlFor="request-email"
                className="block text-sm font-medium text-text-secondary mb-1.5"
              >
                Email
              </label>
              <input
                id="request-email"
                type="email"
                autoComplete="email"
                placeholder="you@example.com"
                autoFocus
                {...otpForm.register('email')}
              />
              {otpForm.formState.errors.email && (
                <p className="mt-1 text-xs text-danger">
                  {otpForm.formState.errors.email.message}
                </p>
              )}
            </div>

            <button type="submit" disabled={requestLoading} className="btn btn-primary w-full">
              {requestLoading ? (
                <>
                  <Loader2 size={16} className="animate-spin" />
                  Sending code…
                </>
              ) : (
                'Send code'
              )}
            </button>

            <div className="text-center">
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setStep('otp');
                }}
                className="text-sm text-accent hover:underline"
              >
                I already have a code
              </button>
            </div>
          </form>
        )}

        {/* Step 1: OTP entry */}
        {step === 'otp' && (
          <form onSubmit={otpForm.handleSubmit(onOtpSubmit)} className="space-y-4">
            {codeSentTo && (
              <div className="rounded-[var(--radius)] bg-accent/10 border border-accent/20 px-4 py-3 text-sm text-text-secondary">
                If an account exists for <span className="font-medium text-text-primary">{codeSentTo}</span>,
                a 6-digit code is on its way. It expires in 10 minutes. Check your spam folder too.
              </div>
            )}
            {/* Email */}
            <div>
              <label
                htmlFor="otp-email"
                className="block text-sm font-medium text-text-secondary mb-1.5"
              >
                Email
              </label>
              <input
                id="otp-email"
                type="email"
                autoComplete="email"
                placeholder="you@example.com"
                {...otpForm.register('email')}
              />
              {otpForm.formState.errors.email && (
                <p className="mt-1 text-xs text-danger">
                  {otpForm.formState.errors.email.message}
                </p>
              )}
            </div>

            {/* OTP digits */}
            <div>
              <label className="block text-sm font-medium text-text-secondary mb-1.5">
                6-digit code
              </label>
              <div className="flex gap-2 justify-center" onPaste={handleDigitPaste}>
                {digits.map((digit, i) => (
                  <input
                    key={i}
                    ref={(el) => { digitRefs.current[i] = el; }}
                    type="text"
                    inputMode="numeric"
                    maxLength={1}
                    value={digit}
                    onChange={(e) => handleDigitChange(i, e.target.value)}
                    onKeyDown={(e) => handleDigitKeyDown(i, e)}
                    className="!w-11 !h-12 text-center text-lg font-semibold !p-0"
                    autoFocus={i === 0}
                  />
                ))}
              </div>
              {otpForm.formState.errors.otp && (
                <p className="mt-1 text-xs text-danger text-center">
                  {otpForm.formState.errors.otp.message}
                </p>
              )}
            </div>

            <button
              type="submit"
              disabled={otpForm.formState.isSubmitting}
              className="btn btn-primary w-full"
            >
              Verify Code
            </button>

            {/* Resend */}
            <div className="text-center">
              <button
                type="button"
                onClick={handleResend}
                disabled={resendLoading}
                className="text-sm text-accent hover:underline disabled:opacity-50"
              >
                {resendLoading
                  ? 'Sending…'
                  : resendSuccess
                    ? '✓ Code sent!'
                    : "Didn't get the code? Resend"}
              </button>
            </div>
          </form>
        )}

        {/* Step 2: Set new password */}
        {step === 'password' && (
          <form onSubmit={passwordForm.handleSubmit(onPasswordSubmit)} className="space-y-4">
            <div>
              <label
                htmlFor="new-password"
                className="block text-sm font-medium text-text-secondary mb-1.5"
              >
                New password
              </label>
              <input
                id="new-password"
                type="password"
                autoComplete="new-password"
                placeholder="At least 8 characters"
                {...passwordForm.register('newPassword')}
              />
              {passwordForm.formState.errors.newPassword && (
                <p className="mt-1 text-xs text-danger">
                  {passwordForm.formState.errors.newPassword.message}
                </p>
              )}
            </div>

            <div>
              <label
                htmlFor="confirm-password"
                className="block text-sm font-medium text-text-secondary mb-1.5"
              >
                Confirm password
              </label>
              <input
                id="confirm-password"
                type="password"
                autoComplete="new-password"
                placeholder="Re-enter your password"
                {...passwordForm.register('confirmPassword')}
              />
              {passwordForm.formState.errors.confirmPassword && (
                <p className="mt-1 text-xs text-danger">
                  {passwordForm.formState.errors.confirmPassword.message}
                </p>
              )}
            </div>

            <button
              type="submit"
              disabled={passwordForm.formState.isSubmitting}
              className="btn btn-primary w-full"
            >
              {passwordForm.formState.isSubmitting ? (
                <>
                  <Loader2 size={16} className="animate-spin" />
                  Setting password…
                </>
              ) : (
                'Set password'
              )}
            </button>

            <button
              type="button"
              onClick={() => setStep('otp')}
              className="btn btn-ghost w-full text-sm"
            >
              ← Back to code entry
            </button>
          </form>
        )}

        {/* Success */}
        {step === 'success' && (
          <div className="text-center py-4">
            <CheckCircle size={48} className="text-success mx-auto mb-3" />
            <p className="text-text-primary font-medium">Password set successfully!</p>
            <p className="text-sm text-text-secondary mt-1">Redirecting to sign in…</p>
          </div>
        )}
      </div>
    </div>
  );
}
