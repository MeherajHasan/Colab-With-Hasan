'use client';

import { ReactNode } from 'react';
import { MotionConfig, LayoutGroup } from 'framer-motion';
import { MedicalAICanvas } from './MedicalAICanvas';
import { ScrollProgressGauge } from './ScrollProgressGauge';

/**
 * Persistent application shell inside RootLayout:
 * - Enforces reducedMotion="user" globally via Framer Motion MotionConfig
 * - Provides a persistent LayoutGroup so top-nav spotlight glides smoothly across routes
 * - Renders the global ambient canvas backdrop (z-0) behind all pages (z-10)
 * - Renders the responsive scroll progress gauge and consistent scholarly footer
 */
export function AppShell({ children }: { children: ReactNode }) {
  return (
    <MotionConfig reducedMotion="user">
      <LayoutGroup id="portal-shell">
        <MedicalAICanvas />
        <ScrollProgressGauge />
        <div className="relative z-10 min-h-[100svh] flex flex-col">
          <div className="flex-1 flex flex-col">{children}</div>
          <footer className="mt-auto border-t border-hairline/80 bg-paper/70 backdrop-blur-sm">
            <div className="mx-auto max-w-7xl px-4 sm:px-6 xl:px-10 pt-4 pb-20 sm:py-5 grid grid-cols-1 sm:grid-cols-3 items-center gap-2 font-display text-xs text-slate">
              <span className="text-center sm:text-left">
                © 2026 Meheraj Hasan · Dhaka, Bangladesh
              </span>
              <span className="inline-flex items-center justify-center gap-2 text-[11px] text-slate/85">
                <span aria-hidden="true" className="w-1.5 h-1.5 bg-signal inline-block shrink-0" />
                <span>Research Collaborator Portal</span>
              </span>
              <span aria-hidden="true" className="hidden sm:block" />
            </div>
          </footer>
        </div>
      </LayoutGroup>
    </MotionConfig>
  );
}
