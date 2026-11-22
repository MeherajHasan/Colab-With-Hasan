'use client';

import { useEffect, useRef } from 'react';

interface OrbitNode {
  x: number;
  y: number;
  vx: number;
  vy: number;
  kind: 'diamond' | 'circle';
  size: number;
  phase: number;
}

interface ArcPacket {
  fromIdx: number;
  toIdx: number;
  t: number;
  speed: number;
  curve: number;
}

interface Palette {
  isDark: boolean;
  hairline: string;
  slate: string;
  signal: string;
  published: string;
}

function readPalette(): Palette {
  const root = document.documentElement;
  const styles = getComputedStyle(root);
  const isDark = root.classList.contains('dark') || !root.classList.contains('light');
  return {
    isDark,
    hairline: styles.getPropertyValue('--hairline').trim() || (isDark ? '#1E2E47' : '#CAD6E5'),
    slate: styles.getPropertyValue('--slate').trim() || (isDark ? '#8A9BB5' : '#4D627A'),
    signal: styles.getPropertyValue('--signal').trim() || (isDark ? '#5CAEEB' : '#1D6FA5'),
    published: styles.getPropertyValue('--status-published').trim() || (isDark ? '#34D399' : '#047857'),
  };
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '').trim();
  if (clean.length === 3) {
    const r = parseInt(clean[0] + clean[0], 16);
    const g = parseInt(clean[1] + clean[1], 16);
    const b = parseInt(clean[2] + clean[2], 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }
  if (clean.length === 6) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }
  return hex;
}

/**
 * Bespoke Collaborative Research Field backdrop (distinct sibling of the portfolio):
 * 1. Scroll-parallaxed fine micro-dot blueprint grid
 * 2. Three slowly flowing harmonic biosignal / tensor ribbons across the viewport
 * 3. Sparse collaborative constellation (hollow architectural diamonds & nodes)
 *    linked by gentle curved Bezier arcs with smooth cerulean flow packets
 * 4. Quiet magnetic cursor halo that subtly tethers nearby constellation nodes
 */
export function MedicalAICanvas() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    let reducedMotion = motionQuery.matches;
    let palette = readPalette();
    let rafId: number | null = null;
    let width = 0;
    let height = 0;
    let dpr = 1;
    let scrollY = window.scrollY;
    let nodes: OrbitNode[] = [];
    let packets: ArcPacket[] = [];
    let lastSpawn = 0;

    const pointer = { x: -9999, y: -9999, active: false };
    const halo = { x: 0, y: 0, opacity: 0, initialized: false };

    const initNodes = (w: number, h: number) => {
      const count = w < 640 ? 12 : w < 1024 ? 18 : 24;
      nodes = Array.from({ length: count }, (_, i) => {
        const angle = i * 2.399963;
        const fx = ((Math.sin(i * 19.137) * 43758.5453) % 1 + 1) % 1;
        const fy = ((Math.sin(i * 67.421) * 43758.5453) % 1 + 1) % 1;
        return {
          x: fx * w,
          y: fy * h,
          vx: Math.cos(angle) * (0.08 + (i % 3) * 0.03),
          vy: Math.sin(angle) * (0.08 + ((i + 1) % 3) * 0.03),
          kind: i % 3 === 0 ? 'diamond' : 'circle',
          size: i % 3 === 0 ? 3.5 : 2.1,
          phase: i * 0.85,
        };
      });
      packets = [];
    };

    const resize = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      initNodes(width, height);
      if (reducedMotion) drawFrame(0);
    };

    const drawHarmonicWave = (
      baseY: number,
      amplitude: number,
      freq: number,
      speed: number,
      phase: number,
      time: number,
      color: string,
      alpha: number,
      dashed: boolean
    ) => {
      const step = width < 640 ? 18 : 14;
      const t = reducedMotion ? 0 : time * speed;
      ctx.save();
      ctx.beginPath();
      for (let x = -step; x <= width + step; x += step) {
        const nx = x / Math.max(width, 600);
        const y =
          baseY +
          Math.sin(nx * Math.PI * freq + t + phase) * amplitude +
          Math.cos(nx * Math.PI * (freq * 1.7) - t * 0.7 + phase) * (amplitude * 0.42);
        if (x <= -step) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      if (dashed) ctx.setLineDash([4, 7]);
      ctx.strokeStyle = hexToRgba(color, alpha);
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.restore();
    };

    const quadPoint = (
      ax: number,
      ay: number,
      cx: number,
      cy: number,
      bx: number,
      by: number,
      t: number
    ) => {
      const u = 1 - t;
      return {
        x: u * u * ax + 2 * u * t * cx + t * t * bx,
        y: u * u * ay + 2 * u * t * cy + t * t * by,
      };
    };

    const drawFrame = (time: number) => {
      ctx.clearRect(0, 0, width, height);

      // 1. Scroll-parallaxed fine architectural micro-dot matrix
      const spacing = width < 640 ? 44 : 52;
      const parallaxY = -((scrollY * 0.12) % spacing);
      ctx.fillStyle = palette.isDark
        ? hexToRgba(palette.hairline, 0.95)
        : hexToRgba(palette.slate, 0.2);

      for (let x = (width % spacing) * 0.5; x < width; x += spacing) {
        for (let y = parallaxY; y < height + spacing; y += spacing) {
          if (y < -2 || y > height + 2) continue;
          ctx.fillRect(Math.round(x), Math.round(y), 1.4, 1.4);
        }
      }

      // 2. Three gentle flowing harmonic signal ribbons (biosignal / research telemetry aesthetic)
      const waveParallax = Math.min(scrollY * 0.04, 70);
      drawHarmonicWave(
        height * 0.22 - waveParallax * 0.4,
        22,
        2.2,
        0.00032,
        0.4,
        time,
        palette.signal,
        palette.isDark ? 0.16 : 0.14,
        false
      );
      drawHarmonicWave(
        height * 0.54 - waveParallax * 0.2,
        28,
        1.8,
        0.00024,
        2.1,
        time,
        palette.slate,
        palette.isDark ? 0.13 : 0.14,
        true
      );
      drawHarmonicWave(
        height * 0.82 - waveParallax * 0.3,
        18,
        2.6,
        0.00028,
        4.3,
        time,
        palette.published,
        palette.isDark ? 0.12 : 0.11,
        false
      );

      // 3. Collaborative constellation with curved Bezier handoff arcs
      const maxDist = width < 640 ? 165 : 225;
      const maxDistSq = maxDist * maxDist;
      const arcs: [number, number, number][] = [];

      if (!reducedMotion) {
        for (const n of nodes) {
          n.x += n.vx;
          n.y += n.vy;
          if (n.x < -24) n.x = width + 24;
          if (n.x > width + 24) n.x = -24;
          if (n.y < -24) n.y = height + 24;
          if (n.y > height + 24) n.y = -24;
        }
      }

      for (let i = 0; i < nodes.length; i++) {
        for (let j = i + 1; j < nodes.length; j++) {
          const a = nodes[i];
          const b = nodes[j];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const distSq = dx * dx + dy * dy;
          if (distSq < maxDistSq) {
            const dist = Math.sqrt(distSq);
            const ratio = 1 - dist / maxDist;
            const curveSign = (i + j) % 2 === 0 ? 1 : -1;
            const bend = Math.min(28, dist * 0.14) * curveSign;
            const mx = (a.x + b.x) * 0.5 - (dy / (dist || 1)) * bend;
            const my = (a.y + b.y) * 0.5 + (dx / (dist || 1)) * bend;

            arcs.push([i, j, bend]);

            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.quadraticCurveTo(mx, my, b.x, b.y);
            ctx.strokeStyle = hexToRgba(
              palette.slate,
              ratio * (palette.isDark ? 0.15 : 0.16)
            );
            ctx.lineWidth = 0.85;
            ctx.stroke();
          }
        }
      }

      // Spawn smooth cerulean packets gliding along curved arcs
      if (!reducedMotion && arcs.length > 0 && time - lastSpawn > 1450 && packets.length < 4) {
        const [i, j, bend] = arcs[Math.floor(Math.random() * arcs.length)];
        const flip = Math.random() > 0.5;
        packets.push({
          fromIdx: flip ? i : j,
          toIdx: flip ? j : i,
          t: 0,
          speed: 0.0065 + Math.random() * 0.004,
          curve: flip ? bend : -bend,
        });
        lastSpawn = time;
      }

      for (let k = packets.length - 1; k >= 0; k--) {
        const p = packets[k];
        p.t += p.speed;
        if (p.t >= 1) {
          packets.splice(k, 1);
          continue;
        }
        const a = nodes[p.fromIdx];
        const b = nodes[p.toIdx];
        if (!a || !b) {
          packets.splice(k, 1);
          continue;
        }
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.hypot(dx, dy) || 1;
        const mx = (a.x + b.x) * 0.5 - (dy / dist) * p.curve;
        const my = (a.y + b.y) * 0.5 + (dx / dist) * p.curve;

        const head = quadPoint(a.x, a.y, mx, my, b.x, b.y, p.t);
        const tail = quadPoint(a.x, a.y, mx, my, b.x, b.y, Math.max(0, p.t - 0.15));

        const grad = ctx.createLinearGradient(tail.x, tail.y, head.x, head.y);
        grad.addColorStop(0, hexToRgba(palette.signal, 0));
        grad.addColorStop(1, hexToRgba(palette.signal, palette.isDark ? 0.72 : 0.58));

        ctx.beginPath();
        ctx.moveTo(tail.x, tail.y);
        ctx.lineTo(head.x, head.y);
        ctx.strokeStyle = grad;
        ctx.lineWidth = 1.6;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(head.x, head.y, 2.3, 0, Math.PI * 2);
        ctx.fillStyle = hexToRgba(palette.signal, palette.isDark ? 0.9 : 0.78);
        ctx.fill();
      }

      // 4. Quiet magnetic cursor halo + subtle node tethers
      if (!reducedMotion && pointer.active) {
        if (!halo.initialized) {
          halo.x = pointer.x;
          halo.y = pointer.y;
          halo.initialized = true;
        } else {
          halo.x += (pointer.x - halo.x) * 0.12;
          halo.y += (pointer.y - halo.y) * 0.12;
        }
        halo.opacity += (1 - halo.opacity) * 0.1;
      } else {
        halo.opacity += (0 - halo.opacity) * 0.08;
      }

      if (halo.opacity > 0.02) {
        const radius = 155;
        const radiusSq = radius * radius;

        // Soft concentric ambient ring around pointer
        ctx.beginPath();
        ctx.arc(halo.x, halo.y, 18, 0, Math.PI * 2);
        ctx.strokeStyle = hexToRgba(palette.signal, halo.opacity * (palette.isDark ? 0.34 : 0.28));
        ctx.lineWidth = 1;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(halo.x, halo.y, 3, 0, Math.PI * 2);
        ctx.fillStyle = hexToRgba(palette.signal, halo.opacity * (palette.isDark ? 0.55 : 0.45));
        ctx.fill();

        // Delicate tethers to nearby nodes
        for (const n of nodes) {
          const dx = n.x - halo.x;
          const dy = n.y - halo.y;
          const dSq = dx * dx + dy * dy;
          if (dSq < radiusSq) {
            const strength = (1 - Math.sqrt(dSq) / radius) * halo.opacity;
            ctx.beginPath();
            ctx.moveTo(halo.x, halo.y);
            ctx.lineTo(n.x, n.y);
            ctx.strokeStyle = hexToRgba(
              palette.signal,
              strength * (palette.isDark ? 0.28 : 0.24)
            );
            ctx.lineWidth = 0.9;
            ctx.stroke();
          }
        }
      }

      // Draw constellation nodes (hollow architectural diamonds & circles)
      for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i];
        const glow = reducedMotion ? 0.5 : 0.5 + 0.5 * Math.sin(time * 0.0012 + n.phase);
        const nearPointer =
          halo.opacity > 0.05 &&
          (n.x - halo.x) ** 2 + (n.y - halo.y) ** 2 < 155 * 155;

        if (n.kind === 'diamond') {
          const s = n.size + (nearPointer ? 0.9 : 0);
          ctx.beginPath();
          ctx.moveTo(n.x, n.y - s);
          ctx.lineTo(n.x + s, n.y);
          ctx.lineTo(n.x, n.y + s);
          ctx.lineTo(n.x - s, n.y);
          ctx.closePath();
          ctx.strokeStyle = hexToRgba(
            palette.signal,
            nearPointer
              ? palette.isDark ? 0.78 : 0.68
              : (palette.isDark ? 0.34 : 0.3) + glow * 0.14
          );
          ctx.lineWidth = 1.1;
          ctx.stroke();
        } else {
          ctx.beginPath();
          ctx.arc(n.x, n.y, n.size, 0, Math.PI * 2);
          ctx.fillStyle = nearPointer
            ? hexToRgba(palette.signal, palette.isDark ? 0.72 : 0.6)
            : hexToRgba(palette.slate, (palette.isDark ? 0.28 : 0.3) + glow * 0.12);
          ctx.fill();
        }
      }
    };

    const tick = (time: number) => {
      if (document.hidden || reducedMotion) {
        rafId = null;
        return;
      }
      drawFrame(time);
      rafId = requestAnimationFrame(tick);
    };

    const startLoop = () => {
      if (reducedMotion) {
        drawFrame(0);
        return;
      }
      if (rafId === null && !document.hidden) {
        rafId = requestAnimationFrame(tick);
      }
    };

    const stopLoop = () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    };

    const handleScroll = () => {
      scrollY = window.scrollY;
      if (reducedMotion) drawFrame(0);
    };

    const handlePointerMove = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      pointer.x = e.clientX;
      pointer.y = e.clientY;
      pointer.active = true;
    };

    const handlePointerLeave = () => {
      pointer.active = false;
    };

    const handleVisibility = () => {
      if (document.hidden) stopLoop();
      else startLoop();
    };

    const handleMotionChange = (e: MediaQueryListEvent) => {
      reducedMotion = e.matches;
      if (reducedMotion) {
        stopLoop();
        drawFrame(0);
      } else {
        startLoop();
      }
    };

    const themeObserver = new MutationObserver(() => {
      palette = readPalette();
      if (reducedMotion || document.hidden) drawFrame(0);
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class'],
    });

    resize();
    startLoop();

    window.addEventListener('resize', resize, { passive: true });
    window.addEventListener('scroll', handleScroll, { passive: true });
    window.addEventListener('pointermove', handlePointerMove, { passive: true });
    document.addEventListener('pointerleave', handlePointerLeave);
    document.addEventListener('visibilitychange', handleVisibility);
    motionQuery.addEventListener('change', handleMotionChange);

    return () => {
      stopLoop();
      themeObserver.disconnect();
      window.removeEventListener('resize', resize);
      window.removeEventListener('scroll', handleScroll);
      window.removeEventListener('pointermove', handlePointerMove);
      document.removeEventListener('pointerleave', handlePointerLeave);
      document.removeEventListener('visibilitychange', handleVisibility);
      motionQuery.removeEventListener('change', handleMotionChange);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="fixed inset-0 z-0 pointer-events-none select-none"
    />
  );
}
