'use client';

import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useState, useRef, useCallback, useEffect } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  verifyOtpAndSetPassword,
  requestPasswordReset,
  type RequestPasswordResetResult,
} from '@/app/actions/auth';
import { Loader2, CheckCircle, KeyRound, ShieldCheck } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { FloatingInput, BorderTrace } from '@/components/ui';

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

const NOT_REGISTERED_MESSAGE =
  "This email isn't registered. ColabWithHasan is invite-only, so ask Hasan (the admin) to invite you.";
const DEACTIVATED_MESSAGE =
  'This account is deactivated. Ask Hasan (the admin) to reactivate it.';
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
  // Seconds left before "Resend" is enabled again (60s after each code; the server enforces it too)
  const [cooldown, setCooldown] = useState(0);
  const [verifiedEmail, setVerifiedEmail] = useState('');
  const [verifiedOtp, setVerifiedOtp] = useState('');

  const router = useRouter();

  // Count the resend cooldown down once a second
  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = setTimeout(() => setCooldown((s) => Math.max(0, s - 1)), 1000);
    return () => clearTimeout(timer);
  }, [cooldown]);

  /**
   * Handles the result of asking the server for a code. Returns true when a code was
   * sent (or one was sent moments ago), false when the user has to fix something.
   */
  function applyRequestResult(result: RequestPasswordResetResult): boolean {
    if ('notRegistered' in result) {
      setError(NOT_REGISTERED_MESSAGE);
      return false;
    }
    if ('deactivated' in result) {
      setError(DEACTIVATED_MESSAGE);
      return false;
    }
    if ('error' in result) {
      setError(result.error);
      return false;
    }
    // Sent now, or a code was already sent less than a minute ago: wait before resending
    setCooldown(result.retryAfter);
    return true;
  }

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
    let result: RequestPasswordResetResult;
    try {
      result = await requestPasswordReset(email);
    } catch {
      setRequestLoading(false);
      setError('Could not send the code. Please try again.');
      return;
    }
    setRequestLoading(false);
    // Not registered / deactivated: stay here and show why (no email is sent)
    if (!applyRequestResult(result)) return;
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

  // Resend OTP (password reset only; disabled during the cooldown)
  async function handleResend() {
    if (cooldown > 0 || resendLoading) return;
    setError(null);
    const valid = await otpForm.trigger('email');
    if (!valid) return;
    const email = otpForm.getValues('email').trim();
    setResendLoading(true);
    setResendSuccess(false);

    let result: RequestPasswordResetResult;
    try {
      result = await requestPasswordReset(email);
    } catch {
      setResendLoading(false);
      setError('Could not send the code. Please try again.');
      return;
    }
    setResendLoading(false);
    if (!applyRequestResult(result)) return;
    setCodeSentTo(email);
    if ('success' in result) {
      setResendSuccess(true);
      setTimeout(() => setResendSuccess(false), 5000);
    }
  }

  return (
    <div className="w-full max-w-[420px]">
      <div className="mb-6">
        <div className="inline-flex items-center gap-2 mb-2">
          <span aria-hidden="true" className="inline-block w-1.5 h-1.5 bg-signal" />
          <span className="font-display text-xs font-medium text-slate">
            {purpose === 'invite_setup' ? 'Account activation' : 'Account recovery'}
          </span>
        </div>
        <h1 className="font-display font-semibold text-ink tracking-tight text-[clamp(1.55rem,2.6vw,2rem)] leading-tight">
          {title}
        </h1>
        <p className="font-serif text-sm text-slate mt-2 leading-relaxed">
          {step === 'request'
            ? "Enter your account email and we'll send you a 6-digit verification code."
            : description}
        </p>
      </div>

      <div className="rounded-[2px] border border-hairline bg-surface/95 backdrop-blur-sm p-6 sm:p-7 overflow-hidden">
        <div className="flex items-center gap-2.5 mb-5 pb-4 border-b border-hairline">
          <div className="w-8 h-8 rounded-[2px] border border-signal/35 bg-signal-dim text-signal flex items-center justify-center shrink-0">
            {purpose === 'invite_setup' ? <ShieldCheck size={15} /> : <KeyRound size={15} />}
          </div>
          <div>
            <h2 className="font-display text-sm font-semibold text-ink leading-tight">
              {step === 'request'
                ? 'Request verification code'
                : step === 'otp'
                  ? 'Verify 6-digit code'
                  : step === 'password'
                    ? 'Choose your password'
                    : 'All set'}
            </h2>
            <p className="font-serif text-xs text-slate">
              {purpose === 'invite_setup' ? 'First-time account setup' : 'Secure password recovery'}
            </p>
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-[2px] bg-status-danger-bg border border-status-danger/30 px-3.5 py-2.5 font-display text-xs sm:text-sm text-status-danger mb-5"
          >
            {error}
          </div>
        )}

        <AnimatePresence mode="wait" initial={false}>
          {/* Step 0 (password reset): request a code by email */}
          {step === 'request' && (
            <motion.form
              key="step-request"
              initial={{ opacity: 0, x: -12 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: 12 }}
              transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
              onSubmit={handleSendCode}
              className="space-y-5"
            >
              <FloatingInput
                id="request-email"
                type="email"
                label="Email address"
                autoComplete="email"
                autoFocus
                error={otpForm.formState.errors.email?.message}
                {...otpForm.register('email')}
              />

              <button
                type="submit"
                disabled={requestLoading}
                className="btn btn-primary w-full min-h-[44px]"
              >
                {requestLoading ? (
                  <>
                    <Loader2 size={16} className="animate-spin" />
                    <span>Sending code…</span>
                  </>
                ) : (
                  'Send verification code'
                )}
              </button>

              <div className="text-center pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setStep('otp');
                  }}
                  className="font-display text-xs text-signal hover:underline"
                >
                  I already have a 6-digit code
                </button>
              </div>
            </motion.form>
          )}

          {/* Step 1: OTP entry */}
          {step === 'otp' && (
            <motion.form
              key="step-otp"
              initial={{ opacity: 0, x: 12 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -12 }}
              transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
              onSubmit={otpForm.handleSubmit(onOtpSubmit)}
              className="space-y-5"
            >
              {codeSentTo && (
                <div className="rounded-[2px] bg-signal-dim border border-signal/30 px-3.5 py-2.5 font-serif text-xs sm:text-sm text-ink">
                  We sent a 6-digit code to{' '}
                  <span className="font-display font-medium text-ink">{codeSentTo}</span>. It
                  expires in 10 minutes. Check your spam folder too.
                </div>
              )}

              <FloatingInput
                id="otp-email"
                type="email"
                label="Email address"
                autoComplete="email"
                error={otpForm.formState.errors.email?.message}
                {...otpForm.register('email')}
              />

              {/* OTP digits */}
              <div>
                <label className="block font-display text-xs font-medium text-slate mb-2">
                  6-digit verification code
                </label>
                <div className="flex gap-2 justify-between" onPaste={handleDigitPaste}>
                  {digits.map((digit, i) => (
                    <div key={i} className="outline-trace-box relative w-11 h-12">
                      <input
                        ref={(el) => {
                          digitRefs.current[i] = el;
                        }}
                        type="text"
                        inputMode="numeric"
                        maxLength={1}
                        value={digit}
                        onChange={(e) => handleDigitChange(i, e.target.value)}
                        onKeyDown={(e) => handleDigitKeyDown(i, e)}
                        className="!w-11 !h-12 text-center font-display tabular-nums text-lg font-semibold !p-0 focus:!border-hairline focus:!shadow-[0_0_18px_-4px_var(--glow-outer)] focus-visible:!outline-none"
                        autoFocus={i === 0}
                      />
                      <BorderTrace />
                    </div>
                  ))}
                </div>
                {otpForm.formState.errors.otp && (
                  <p className="mt-1.5 font-display text-xs text-status-danger text-center">
                    {otpForm.formState.errors.otp.message}
                  </p>
                )}
              </div>

              <button
                type="submit"
                disabled={otpForm.formState.isSubmitting}
                className="btn btn-primary w-full min-h-[44px]"
              >
                Verify code
              </button>

              {purpose === 'password_reset' ? (
                <div className="text-center space-y-1 pt-1">
                  <button
                    type="button"
                    onClick={handleResend}
                    disabled={resendLoading || cooldown > 0}
                    className="font-display text-xs text-signal hover:underline disabled:opacity-50 disabled:no-underline disabled:cursor-not-allowed"
                  >
                    {resendLoading
                      ? 'Sending…'
                      : resendSuccess
                        ? 'Code sent'
                        : "Didn't get the code? Resend"}
                  </button>
                  {cooldown > 0 && (
                    <p className="font-display tabular-nums text-xs text-slate" aria-live="polite">
                      You can request a new code in {cooldown}s
                    </p>
                  )}
                </div>
              ) : (
                <p className="text-center font-serif text-xs text-slate pt-1">
                  Didn&apos;t get a code? Ask Hasan (the admin) to send you a new invite code.
                </p>
              )}
            </motion.form>
          )}

          {/* Step 2: Set new password */}
          {step === 'password' && (
            <motion.form
              key="step-password"
              initial={{ opacity: 0, x: 12 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -12 }}
              transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
              onSubmit={passwordForm.handleSubmit(onPasswordSubmit)}
              className="space-y-5"
            >
              <FloatingInput
                id="new-password"
                type="password"
                label="New password (min 8 chars)"
                autoComplete="new-password"
                error={passwordForm.formState.errors.newPassword?.message}
                {...passwordForm.register('newPassword')}
              />

              <FloatingInput
                id="confirm-password"
                type="password"
                label="Confirm password"
                autoComplete="new-password"
                error={passwordForm.formState.errors.confirmPassword?.message}
                {...passwordForm.register('confirmPassword')}
              />

              <button
                type="submit"
                disabled={passwordForm.formState.isSubmitting}
                className="btn btn-primary w-full min-h-[44px]"
              >
                {passwordForm.formState.isSubmitting ? (
                  <>
                    <Loader2 size={16} className="animate-spin" />
                    <span>Setting password…</span>
                  </>
                ) : (
                  'Set password'
                )}
              </button>

              <button
                type="button"
                onClick={() => setStep('otp')}
                className="btn btn-ghost w-full text-xs"
              >
                ← Back to code entry
              </button>
            </motion.form>
          )}

          {/* Success */}
          {step === 'success' && (
            <motion.div
              key="step-success"
              initial={{ opacity: 0, scale: 0.97 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ duration: 0.2 }}
              className="text-center py-4"
            >
              <CheckCircle size={40} className="text-status-published mx-auto mb-3" />
              <p className="font-display text-ink font-semibold">
                Password set successfully
              </p>
              <p className="font-serif text-sm text-slate mt-1">
                Redirecting to sign in…
              </p>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}
