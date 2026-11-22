'use client';

import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { motion, useScroll, useSpring, useMotionValueEvent } from 'framer-motion';

const AUTH_ROUTES = ['/login', '/set-password', '/reset-password'];

/**
 * Scroll progress gauge:
 * - xl+ (>=1280px): fixed vertical 2px hairline rail on the far left margin with spring-smoothed
 *   signal fill and tiny tabular 00%-100% readout (hidden on non-scrollable pages).
 * - <1280px: ultra-thin 2px horizontal signal bar tucked directly beneath the sticky h-16 header.
 */
export function ScrollProgressGauge() {
  const pathname = usePathname();
  const { scrollYProgress } = useScroll();
  const smoothProgress = useSpring(scrollYProgress, {
    stiffness: 180,
    damping: 28,
    restDelta: 0.001,
  });

  const [percent, setPercent] = useState(0);
  const [scrollable, setScrollable] = useState(false);

  const isAuthPage = AUTH_ROUTES.some((p) => pathname.startsWith(p));

  useMotionValueEvent(smoothProgress, 'change', (latest) => {
    const clamped = Math.max(0, Math.min(100, Math.round(latest * 100)));
    setPercent(clamped);
  });

  useEffect(() => {
    const measure = () => {
      const maxScroll = document.documentElement.scrollHeight - window.innerHeight;
      setScrollable(maxScroll > 64);
    };

    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(document.body);
    window.addEventListener('resize', measure, { passive: true });
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [pathname]);

  if (!scrollable) return null;

  const padded = String(percent).padStart(2, '0');

  return (
    <>
      {/* Wide desktop (xl+): vertical left-margin hairline rail + tabular percentage */}
      <div
        aria-hidden="true"
        className="hidden xl:flex fixed left-4 top-1/2 -translate-y-1/2 z-30 flex-col items-center gap-2.5 pointer-events-none select-none"
      >
        <div className="relative h-40 w-[2px] bg-hairline overflow-hidden rounded-[1px]">
          <motion.div
            className="w-full h-full bg-signal origin-top"
            style={{ scaleY: smoothProgress }}
          />
        </div>
        <span className="font-display tabular-nums text-[10px] font-medium tracking-tight text-slate">
          {padded}%
        </span>
      </div>

      {/* Phone / tablet / compact laptop (<xl): ultra-thin 2px horizontal bar tucked under sticky header */}
      <div
        aria-hidden="true"
        className={`xl:hidden fixed left-0 right-0 z-30 h-[2px] bg-transparent pointer-events-none ${
          isAuthPage ? 'top-0' : 'top-16'
        }`}
      >
        <motion.div
          className="h-full w-full bg-signal origin-left"
          style={{ scaleX: smoothProgress }}
        />
      </div>
    </>
  );
}
