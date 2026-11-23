'use client';

import { useId } from 'react';
import { motion, useReducedMotion } from 'framer-motion';

interface LumiMascotProps {
  /** Pixel width & height of the mascot SVG container */
  size?: number;
  /** Triggers an immediate enthusiastic wave + sparkle burst when hovered */
  hovered?: boolean;
  /** Optional additional classes */
  className?: string;
}

/**
 * Animated Lumi snow-owl companion matching /images/lumi-avatar.png:
 * gentle floating breath, periodic natural eye blink, playful head tilt,
 * cute attention-seeking wing wave, and floating cerulean star sparkles.
 */
export function LumiMascot({
  size = 42,
  hovered = false,
  className = '',
}: LumiMascotProps) {
  const prefersReducedMotion = useReducedMotion();
  const uid = useId().replace(/:/g, '');
  const bgGlowId = `lumiBgGlow-${uid}`;
  const bodyGradId = `lumiBodyGrad-${uid}`;
  const wingGradId = `lumiWingGrad-${uid}`;
  const lensGlareId = `lumiLensGlare-${uid}`;
  const circleClipId = `lumiCircleClip-${uid}`;

  return (
    <span
      className={`relative inline-flex items-center justify-center shrink-0 select-none ${className}`}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <svg
        viewBox="0 0 96 96"
        width={size}
        height={size}
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className="overflow-visible"
      >
        <defs>
          <radialGradient id={bgGlowId} cx="50%" cy="46%" r="52%">
            <stop offset="0%" stopColor="#162A4A" />
            <stop offset="68%" stopColor="#0D192E" />
            <stop offset="100%" stopColor="#08101E" />
          </radialGradient>
          <linearGradient id={bodyGradId} x1="48" y1="20" x2="48" y2="88" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#F4FAFF" />
            <stop offset="58%" stopColor="#DCEEFB" />
            <stop offset="100%" stopColor="#B8DDF6" />
          </linearGradient>
          <linearGradient id={wingGradId} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#E6F4FE" />
            <stop offset="100%" stopColor="#A9D4F2" />
          </linearGradient>
          <radialGradient id={lensGlareId} cx="35%" cy="30%" r="65%">
            <stop offset="0%" stopColor="#38BDF8" stopOpacity="0.28" />
            <stop offset="100%" stopColor="#38BDF8" stopOpacity="0.03" />
          </radialGradient>
          <clipPath id={circleClipId}>
            <circle cx="48" cy="48" r="43" />
          </clipPath>
        </defs>

        {/* Circular Midnight Navy Emblem Backdrop */}
        <circle
          cx="48"
          cy="48"
          r="43"
          fill={`url(#${bgGlowId})`}
          stroke="#38BDF8"
          strokeOpacity={hovered ? 0.85 : 0.48}
          strokeWidth="2.2"
        />

        {/* Subtle outer aura pulse when hovered */}
        {!prefersReducedMotion && (
          <motion.circle
            cx="48"
            cy="48"
            r="44.5"
            stroke="#38BDF8"
            strokeWidth="1.4"
            initial={{ opacity: 0.15, scale: 1 }}
            animate={
              hovered
                ? { opacity: [0.2, 0.55, 0.2], scale: [1, 1.05, 1] }
                : { opacity: [0.1, 0.28, 0.1], scale: [1, 1.025, 1] }
            }
            transition={{ duration: hovered ? 1.4 : 3.2, repeat: Infinity, ease: 'easeInOut' }}
            style={{ transformOrigin: '48px 48px' }}
          />
        )}

        {/* Clipped body/head for neat portrait framing */}
        <g clipPath={`url(#${circleClipId})`}>
          <motion.g
            animate={
              prefersReducedMotion
                ? undefined
                : {
                    y: hovered ? [0, -3.5, 0] : [0, -2.2, 0],
                  }
            }
            transition={{
              duration: hovered ? 1.1 : 3.0,
              repeat: Infinity,
              ease: 'easeInOut',
            }}
          >
            {/* Plump Snow Owl Torso */}
            <ellipse cx="48" cy="79" rx="26" ry="22" fill={`url(#${bodyGradId})`} />
            {/* Soft belly feather scallops */}
            <path
              d="M36 78 C39 82, 43 82, 45 78 M45 80 C47.5 84, 50.5 84, 53 80 M53 78 C55 82, 59 82, 61 78"
              stroke="#9FC8E6"
              strokeWidth="1.6"
              strokeLinecap="round"
              opacity="0.7"
            />

            {/* Left Cute Wing (tucked gently, subtle happy wiggle) */}
            <motion.g
              style={{ transformOrigin: '27px 66px' }}
              animate={
                prefersReducedMotion
                  ? undefined
                  : hovered
                    ? { rotate: [0, 12, -6, 10, 0] }
                    : { rotate: [0, 6, -3, 0, 0, 0] }
              }
              transition={{
                duration: hovered ? 0.9 : 5.2,
                repeat: Infinity,
                ease: 'easeInOut',
                repeatDelay: hovered ? 0.15 : 0.4,
              }}
            >
              <path
                d="M27 62 C18 65, 15 76, 20 84 C24 88, 30 85, 31 77 C32 71, 30 65, 27 62 Z"
                fill={`url(#${wingGradId})`}
                stroke="#8EC3E8"
                strokeWidth="1.3"
              />
            </motion.g>

            {/* Head Group (cute playful tilt while waving!) */}
            <motion.g
              style={{ transformOrigin: '48px 54px' }}
              animate={
                prefersReducedMotion
                  ? undefined
                  : hovered
                    ? { rotate: [0, -7, 6, -4, 0] }
                    : { rotate: [0, -5, 4, -2, 0, 0, 0] }
              }
              transition={{
                duration: hovered ? 1.0 : 5.2,
                repeat: Infinity,
                ease: 'easeInOut',
                repeatDelay: hovered ? 0.2 : 0.4,
              }}
            >
              {/* Ear tufts */}
              <path
                d="M26 35 C22 25, 25 19, 32 24 C35 26, 36 29, 36 31 Z"
                fill="#E8F5FE"
                stroke="#B5DBF5"
                strokeWidth="1.2"
              />
              <path
                d="M70 35 C74 25, 71 19, 64 24 C61 26, 60 29, 60 31 Z"
                fill="#E8F5FE"
                stroke="#B5DBF5"
                strokeWidth="1.2"
              />

              {/* Fluffy Round Head */}
              <ellipse
                cx="48"
                cy="44"
                rx="24.5"
                ry="21.5"
                fill={`url(#${bodyGradId})`}
                stroke="#C3E2F7"
                strokeWidth="1.2"
              />

              {/* Subtle forehead feather highlight */}
              <path
                d="M44 26 C46 29, 50 29, 52 26"
                stroke="#B5DBF5"
                strokeWidth="1.5"
                strokeLinecap="round"
              />

              {/* Cute rosy-cerulean cheek blushes */}
              <ellipse cx="30.5" cy="51.5" rx="3.4" ry="2" fill="#7DD3FC" opacity="0.32" />
              <ellipse cx="65.5" cy="51.5" rx="3.4" ry="2" fill="#7DD3FC" opacity="0.32" />

              {/* Eyes with periodic natural blink */}
              <motion.g
                style={{ transformOrigin: '48px 44px' }}
                animate={
                  prefersReducedMotion
                    ? undefined
                    : { scaleY: [1, 1, 0.08, 1, 1] }
                }
                transition={{
                  duration: 4.4,
                  times: [0, 0.9, 0.94, 0.98, 1],
                  repeat: Infinity,
                  ease: 'easeInOut',
                }}
              >
                {/* Left Eye */}
                <circle cx="38" cy="44" r="7.4" fill="#3D2414" />
                <circle cx="38" cy="44" r="5.1" fill="#170E09" />
                <circle cx="35.6" cy="41.4" r="2" fill="#FFFFFF" />
                {/* Tiny cerulean starlight catchlight */}
                <path
                  d="M40.5 45.2 L41.1 46.6 L42.5 47.2 L41.1 47.8 L40.5 49.2 L39.9 47.8 L38.5 47.2 L39.9 46.6 Z"
                  fill="#38BDF8"
                />

                {/* Right Eye */}
                <circle cx="58" cy="44" r="7.4" fill="#3D2414" />
                <circle cx="58" cy="44" r="5.1" fill="#170E09" />
                <circle cx="55.6" cy="41.4" r="2" fill="#FFFFFF" />
                <path
                  d="M60.5 45.2 L61.1 46.6 L62.5 47.2 L61.1 47.8 L60.5 49.2 L59.9 47.8 L58.5 47.2 L59.9 46.6 Z"
                  fill="#38BDF8"
                />
              </motion.g>

              {/* Sleek Round Scholarly Glasses */}
              <circle
                cx="38"
                cy="44"
                r="10.2"
                fill={`url(#${lensGlareId})`}
                stroke="#0F1C33"
                strokeWidth="2.3"
              />
              <circle
                cx="58"
                cy="44"
                r="10.2"
                fill={`url(#${lensGlareId})`}
                stroke="#0F1C33"
                strokeWidth="2.3"
              />
              {/* Glass bridge & temples */}
              <path
                d="M48.2 43.2 C48 42.3, 48.2 42.3, 47.8 43.2"
                stroke="#0F1C33"
                strokeWidth="2.2"
              />
              <line x1="46.8" y1="43.5" x2="49.2" y2="43.5" stroke="#0F1C33" strokeWidth="2.3" />
              <line x1="25" y1="43.5" x2="27.8" y2="43.5" stroke="#0F1C33" strokeWidth="2.2" strokeLinecap="round" />
              <line x1="68.2" y1="43.5" x2="71" y2="43.5" stroke="#0F1C33" strokeWidth="2.2" strokeLinecap="round" />

              {/* Cute Friendly Little Beak */}
              <path
                d="M44.5 51.2 Q48 48.6 51.5 51.2 Q48 56.2 44.5 51.2 Z"
                fill="#7D96AE"
                stroke="#43586E"
                strokeWidth="1.1"
                strokeLinejoin="round"
              />
              <path
                d="M45.8 51.8 Q48 53.5 50.2 51.8"
                stroke="#2E4054"
                strokeWidth="1"
                strokeLinecap="round"
              />
            </motion.g>

            {/* Scholarly Navy Bowtie + Glowing Cerulean Star Pin */}
            <g>
              <path
                d="M36 62.5 L45.5 66.5 L36 71 C34.8 68.4, 34.8 65.1, 36 62.5 Z"
                fill="#11223D"
                stroke="#284770"
                strokeWidth="0.9"
              />
              <path
                d="M60 62.5 L50.5 66.5 L60 71 C61.2 68.4, 61.2 65.1, 60 62.5 Z"
                fill="#11223D"
                stroke="#284770"
                strokeWidth="0.9"
              />
              <rect x="44.8" y="63.4" width="6.4" height="6.4" rx="2" fill="#0B1629" stroke="#284770" strokeWidth="0.8" />
              {/* Glowing cerulean bowtie star */}
              <path
                d="M48 64.4 L48.8 66 L50.4 66.6 L48.8 67.2 L48 68.8 L47.2 67.2 L45.6 66.6 L47.2 66 Z"
                fill="#38BDF8"
              />
            </g>
          </motion.g>
        </g>

        {/* Cute Attention-Seeking Waving Right Wing/Hand (outside clipPath so it peeks & waves freely!) */}
        <motion.g
          style={{ transformOrigin: '70px 67px' }}
          animate={
            prefersReducedMotion
              ? undefined
              : hovered
                ? {
                    rotate: [0, -38, 12, -34, 10, -24, 0],
                    y: [0, -3, -1, -3, -1, -2, 0],
                  }
                : {
                    rotate: [0, -34, 10, -28, 8, -18, 0, 0, 0, 0],
                    y: [0, -2.5, -1, -2.5, -1, -1.5, 0, 0, 0, 0],
                  }
          }
          transition={{
            duration: hovered ? 1.05 : 5.2,
            times: hovered
              ? [0, 0.18, 0.36, 0.54, 0.72, 0.88, 1]
              : [0, 0.08, 0.16, 0.24, 0.32, 0.4, 0.48, 0.65, 0.85, 1],
            repeat: Infinity,
            ease: 'easeInOut',
          }}
        >
          {/* Fluffy little waving wing with cute feather tips */}
          <path
            d="M68 68 C73 61, 82 55, 86 58 C90 61, 87 69, 82 73 C77 77, 71 75, 68 68 Z"
            fill={`url(#${wingGradId})`}
            stroke="#38BDF8"
            strokeOpacity="0.65"
            strokeWidth="1.4"
          />
          <path
            d="M80 61 C83 61, 85 63, 84 66"
            stroke="#7EC5EE"
            strokeWidth="1.2"
            strokeLinecap="round"
          />
        </motion.g>

        {/* Attention-seeking cerulean star sparkles popping above Lumi's waving wing */}
        {!prefersReducedMotion && (
          <>
            <motion.path
              d="M84 36 L85.6 40 L89.6 41.6 L85.6 43.2 L84 47.2 L82.4 43.2 L78.4 41.6 L82.4 40 Z"
              fill="#38BDF8"
              style={{ transformOrigin: '84px 41.6px' }}
              animate={
                hovered
                  ? { opacity: [0.2, 1, 0.3, 1, 0.2], scale: [0.6, 1.15, 0.75, 1.1, 0.6], y: [2, -3, 0, -2, 2] }
                  : { opacity: [0, 1, 0.8, 0, 0], scale: [0.4, 1.05, 0.85, 0.4, 0.4], y: [3, -2, -3, 0, 3] }
              }
              transition={{
                duration: hovered ? 1.05 : 5.2,
                times: hovered ? [0, 0.25, 0.5, 0.75, 1] : [0, 0.14, 0.32, 0.48, 1],
                repeat: Infinity,
                ease: 'easeInOut',
              }}
            />
            <motion.path
              d="M91 49 L92 51.4 L94.4 52.4 L92 53.4 L91 55.8 L90 53.4 L87.6 52.4 L90 51.4 Z"
              fill="#7DD3FC"
              style={{ transformOrigin: '91px 52.4px' }}
              animate={
                hovered
                  ? { opacity: [0, 0.95, 0.2, 0.95, 0], scale: [0.5, 1, 0.6, 1, 0.5] }
                  : { opacity: [0, 0, 0.95, 0, 0], scale: [0.4, 0.4, 1, 0.4, 0.4] }
              }
              transition={{
                duration: hovered ? 1.05 : 5.2,
                times: hovered ? [0, 0.3, 0.6, 0.85, 1] : [0, 0.12, 0.26, 0.44, 1],
                repeat: Infinity,
                ease: 'easeInOut',
              }}
            />
          </>
        )}
      </svg>
    </span>
  );
}
