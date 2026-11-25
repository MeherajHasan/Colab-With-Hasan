'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AnimatePresence,
  motion,
  useReducedMotion,
  type Variants,
} from 'framer-motion';
import {
  AtSign,
  ListChecks,
  Search,
  ShieldCheck,
  Sparkles,
  X,
  type LucideIcon,
} from 'lucide-react';
import { LumiMascot } from '@/components/ai/LumiMascot';

/**
 * Module-level visit tracker: persists across Next.js App Router client-side
 * navigations within the same website visit, and resets naturally on a fresh
 * load, new tab, sign-in redirect, or return visit.
 */
const seenIntroUserIds = new Set<string>();

export function hasSeenLumiIntroThisVisit(userId: string): boolean {
  return seenIntroUserIds.has(userId);
}

export function markLumiIntroSeenThisVisit(userId: string): void {
  seenIntroUserIds.add(userId);
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'textarea:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

interface LumiIntroModalProps {
  open: boolean;
  isOwner: boolean;
  onClose: () => void;
  onOpenLumi: () => void;
}

interface IntroFeature {
  icon: LucideIcon;
  title: string;
  description: string;
}

interface LumiIntroDialogProps {
  isOwner: boolean;
  isHandingOffToLumi: () => boolean;
  onClose: () => void;
  onHandoffToLumi: () => void;
}

function LumiIntroDialog({
  isOwner,
  isHandingOffToLumi,
  onClose,
  onHandoffToLumi,
}: LumiIntroDialogProps) {
  const [mascotHovered, setMascotHovered] = useState(false);
  const prefersReducedMotion = useReducedMotion();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const primaryButtonRef = useRef<HTMLButtonElement | null>(null);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const previousActiveElement =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    (primaryButtonRef.current ?? dialogRef.current)?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCloseRef.current();
        return;
      }

      if (event.key !== 'Tab') return;
      const container = dialogRef.current;
      if (!container) return;

      const focusables = Array.from(
        container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
      ).filter(
        (el) =>
          el.tabIndex !== -1 &&
          !el.hasAttribute('disabled') &&
          el.offsetParent !== null
      );

      if (focusables.length === 0) {
        event.preventDefault();
        container.focus();
        return;
      }

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;

      if (event.shiftKey) {
        if (active === first || !container.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || !container.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    };

    window.addEventListener('keydown', handleKeyDown);

    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', handleKeyDown);
      if (
        !isHandingOffToLumi() &&
        previousActiveElement &&
        previousActiveElement.isConnected
      ) {
        previousActiveElement.focus();
      }
    };
  }, [isHandingOffToLumi]);

  const scrimVariants: Variants = {
    initial: { opacity: 0 },
    animate: {
      opacity: 1,
      transition: { duration: prefersReducedMotion ? 0.01 : 0.18 },
    },
    exit: (isFast: boolean) => ({
      opacity: 0,
      transition: {
        duration: prefersReducedMotion ? 0.01 : isFast ? 0.13 : 0.18,
      },
    }),
  };

  const cardVariants: Variants = {
    initial: prefersReducedMotion
      ? { opacity: 0 }
      : { opacity: 0, y: 10, scale: 0.985 },
    animate: {
      opacity: 1,
      y: 0,
      scale: 1,
      transition: {
        duration: prefersReducedMotion ? 0.01 : 0.22,
        ease: [0.22, 1, 0.36, 1],
      },
    },
    exit: (isFast: boolean) =>
      prefersReducedMotion
        ? { opacity: 0, transition: { duration: 0.01 } }
        : {
            opacity: 0,
            y: isFast ? 4 : 6,
            scale: 0.99,
            transition: {
              duration: isFast ? 0.13 : 0.18,
              ease: [0.22, 1, 0.36, 1],
            },
          },
  };

  const features: IntroFeature[] = [
    {
      icon: Search,
      title: 'Ask across projects and files',
      description:
        'Get answers with clickable links to tasks, comments, PDFs, and Word documents.',
    },
    {
      icon: Sparkles,
      title: 'Catch up in one click',
      description:
        'Spot overdue tasks, blocked sequential steps, and pending shared sign-offs instantly.',
    },
    {
      icon: AtSign,
      title: 'Mention @lumi in comments',
      description:
        'Ask a question inside any task thread and Lumi replies directly underneath.',
    },
    isOwner
      ? {
          icon: ListChecks,
          title: 'Draft task plans from a goal',
          description:
            "Describe a milestone in Add Tasks and edit Lumi's plan before creating anything.",
        }
      : {
          icon: ShieldCheck,
          title: 'Scoped to your projects',
          description:
            'Only searches projects you belong to, with chats saved until you delete them.',
        },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="lumi-intro-title"
      aria-describedby="lumi-intro-description"
    >
      {/* Scrim backdrop */}
      <motion.div
        className="absolute inset-0 bg-black/60 backdrop-blur-[3px]"
        variants={scrimVariants}
        initial="initial"
        animate="animate"
        exit="exit"
        onClick={onClose}
        aria-hidden="true"
      />

      {/* Centered architectural spotlight card */}
      <motion.div
        ref={dialogRef}
        tabIndex={-1}
        className="relative z-10 flex w-full max-w-[500px] max-h-[90svh] flex-col overflow-hidden rounded-[2px] border border-hairline bg-surface text-ink shadow-[0_20px_50px_-14px_rgba(16,32,51,0.34)] dark:shadow-[0_24px_64px_-16px_rgba(4,10,22,0.72)] [.light_&]:shadow-[0_20px_50px_-14px_rgba(16,32,51,0.34)] [.dark_&]:shadow-[0_24px_64px_-16px_rgba(4,10,22,0.72)] focus:outline-none"
        variants={cardVariants}
        initial="initial"
        animate="animate"
        exit="exit"
      >
        {/* Signature luminous cerulean spotlight bar */}
        <div className="nav-lamp-bar h-[2px] w-full shrink-0" aria-hidden="true" />

        {/* Soft downward ambient cerulean wash illuminating Lumi */}
        <div
          className="pointer-events-none absolute inset-x-0 top-[2px] h-44"
          style={{
            background:
              'radial-gradient(68% 100% at 50% 0%, var(--nav-beam-top) 0%, var(--nav-beam-mid) 48%, transparent 100%)',
          }}
          aria-hidden="true"
        />

        {/* Top-right close control anchored to card */}
        <button
          type="button"
          onClick={onClose}
          aria-label="Close Lumi welcome card"
          className="absolute top-3 right-3 z-20 inline-flex h-9 w-9 items-center justify-center rounded-[2px] border border-transparent text-slate transition-colors hover:border-hairline hover:bg-glow-surface hover:text-ink"
        >
          <X size={16} />
        </button>

        {/* Scrollable hero + editorial capabilities section */}
        <div className="relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
          {/* Hero stage — Lumi focal moment + editorial introduction */}
          <div className="relative px-6 pt-7 pb-4 text-center">
            <div className="relative mx-auto mb-3.5 inline-flex items-center justify-center">
              {/* Quiet breathing cerulean halo ring */}
              <motion.span
                aria-hidden="true"
                className="pointer-events-none absolute -inset-3 rounded-full border border-signal/30"
                animate={
                  prefersReducedMotion
                    ? undefined
                    : {
                        scale: mascotHovered ? [1, 1.08, 1] : [1, 1.05, 1],
                        opacity: mascotHovered
                          ? [0.35, 0.7, 0.35]
                          : [0.2, 0.45, 0.2],
                      }
                }
                transition={{
                  duration: mascotHovered ? 1.4 : 3.4,
                  repeat: Infinity,
                  ease: 'easeInOut',
                }}
              />

              {/* Interactive Lumi stage */}
              <button
                type="button"
                onClick={onHandoffToLumi}
                onMouseEnter={() => setMascotHovered(true)}
                onMouseLeave={() => setMascotHovered(false)}
                onFocus={() => setMascotHovered(true)}
                onBlur={() => setMascotHovered(false)}
                aria-label="Open Lumi"
                className="relative inline-flex items-center justify-center rounded-full p-1 motion-safe:transition-transform motion-safe:duration-200 motion-safe:hover:scale-[1.03]"
              >
                <LumiMascot size={92} hovered={mascotHovered} />
              </button>

              {/* Floating greeting speech chip above-right of Lumi's waving wing */}
              <motion.div
                aria-hidden="true"
                className="pointer-events-none absolute top-6 sm:top-2 left-[calc(100%-6px)] whitespace-nowrap rounded-[2px] border border-signal/35 bg-glow-surface px-2.5 py-1 font-display text-[11px] sm:text-xs font-medium text-ink shadow-[0_6px_18px_-6px_var(--glow-outer)]"
                animate={
                  prefersReducedMotion
                    ? undefined
                    : {
                        y: mascotHovered ? [0, -3.5, 0] : [0, -2.5, 0],
                      }
                }
                transition={{
                  duration: mascotHovered ? 1.1 : 3.0,
                  repeat: Infinity,
                  ease: 'easeInOut',
                }}
              >
                <span>Hi! I&apos;m Lumi</span>
                <span className="absolute -left-[5px] bottom-2 h-2 w-2 rotate-45 border-b border-l border-signal/35 bg-glow-surface" />
              </motion.div>
            </div>

            <h2
              id="lumi-intro-title"
              className="font-display text-2xl font-semibold tracking-tight text-ink"
            >
              Meet Lumi
            </h2>
            <p
              id="lumi-intro-description"
              className="mx-auto mt-1.5 max-w-[40ch] font-serif text-sm sm:text-[15px] leading-relaxed text-slate"
            >
              Your free research companion is now live across your projects,
              tasks, and attached documents.
            </p>
          </div>

          {/* Hairline-divided editorial capabilities list */}
          <div className="px-6 pb-4">
            <ul className="divide-y divide-hairline border-y border-hairline">
              {features.map((feature) => {
                const Icon = feature.icon;
                return (
                  <li
                    key={feature.title}
                    className="flex items-start gap-3.5 py-2.5 sm:py-3 text-left"
                  >
                    <span
                      className="mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[2px] bg-signal-dim/65 text-signal"
                      aria-hidden="true"
                    >
                      <Icon size={15} />
                    </span>
                    <div className="min-w-0">
                      <p className="font-display text-sm font-medium leading-snug text-ink">
                        {feature.title}
                      </p>
                      <p className="mt-0.5 font-serif text-xs sm:text-[13px] leading-relaxed text-slate">
                        {feature.description}
                      </p>
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>

        {/* Pinned action footer */}
        <div className="shrink-0 flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-end gap-2.5 border-t border-hairline bg-paper/55 px-6 py-3.5">
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Continue to dashboard
          </button>
          <button
            ref={primaryButtonRef}
            type="button"
            className="btn btn-primary"
            onClick={onHandoffToLumi}
          >
            Open Lumi
          </button>
        </div>
      </motion.div>
    </div>
  );
}

export function LumiIntroModal({
  open,
  isOwner,
  onClose,
  onOpenLumi,
}: LumiIntroModalProps) {
  const handoffToLumiRef = useRef(false);
  const [fastExit, setFastExit] = useState(false);
  const onOpenLumiRef = useRef(onOpenLumi);

  useEffect(() => {
    onOpenLumiRef.current = onOpenLumi;
  }, [onOpenLumi]);

  const isHandingOffToLumi = useCallback(() => handoffToLumiRef.current, []);

  const handleHandoffToLumi = () => {
    handoffToLumiRef.current = true;
    setFastExit(true);
    onClose();
  };

  const handleExitComplete = () => {
    setFastExit(false);
    if (handoffToLumiRef.current) {
      handoffToLumiRef.current = false;
      onOpenLumiRef.current();
    }
  };

  return (
    <AnimatePresence custom={fastExit} onExitComplete={handleExitComplete}>
      {open && (
        <LumiIntroDialog
          key="lumi-intro-dialog"
          isOwner={isOwner}
          isHandingOffToLumi={isHandingOffToLumi}
          onClose={onClose}
          onHandoffToLumi={handleHandoffToLumi}
        />
      )}
    </AnimatePresence>
  );
}
