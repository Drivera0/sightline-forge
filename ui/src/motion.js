/**
 * Motion helpers. Every animation here shows a change in the data (a number moving, probability
 * flowing out of a searched sector), and all of them stop when the OS asks for reduced motion.
 */
import { useEffect, useRef, useState } from 'react';

export const reducedMotion = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

export const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);

/**
 * Run `frame(eased t)` on every animation frame for `ms`, then once with 1. Returns a cancel
 * function. With reduced motion it calls `frame(1)` straight away.
 */
export function animate(ms, frame) {
  if (reducedMotion() || ms <= 0) {
    frame(1);
    return () => {};
  }
  let raf = 0;
  const t0 = performance.now();
  const tick = (now) => {
    const t = Math.min(1, (now - t0) / ms);
    frame(easeOutCubic(t));
    if (t < 1) raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
  return () => cancelAnimationFrame(raf);
}

/** A number that glides to its new value instead of jumping. The first value shows at once. */
export function useTween(value, ms = 700) {
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  useEffect(() => {
    const start = from.current;
    if (start === value || !Number.isFinite(start) || !Number.isFinite(value)) {
      from.current = value;
      setShown(value);
      return undefined;
    }
    return animate(ms, (t) => {
      const v = start + (value - start) * t;
      from.current = v;
      setShown(v);
    });
  }, [value, ms]);
  return shown;
}

/** An animated number, formatted. Counts are rounded so they never show fractions. */
export function Num({ value, format = (v) => String(Math.round(v)), ms }) {
  const v = useTween(value, ms);
  return format(v);
}

/**
 * How many pixels of the app's frame are out of sight below the visible part of the Jira page. The
 * frame is taller than what Jira shows of it, so "fixed to the bottom" can be off the screen. The page
 * around the frame is another origin and cannot be measured, but an IntersectionObserver reports what
 * is really visible. Watches only while `on`, and follows scrolling. Falls back to 72 px.
 */
export function useHiddenBelow(on) {
  const [hidden, setHidden] = useState(72);
  useEffect(() => {
    if (!on || typeof IntersectionObserver === 'undefined') return undefined;
    const probe = document.createElement('div');
    probe.setAttribute('aria-hidden', 'true');
    probe.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:-1';
    document.body.appendChild(probe);
    const io = new IntersectionObserver(
      (entries) => {
        const e = entries[entries.length - 1];
        if (e.isIntersecting) setHidden(Math.max(0, Math.round(e.boundingClientRect.bottom - e.intersectionRect.bottom)));
      },
      { threshold: Array.from({ length: 101 }, (_, i) => i / 100) },
    );
    io.observe(probe);
    return () => {
      io.disconnect();
      probe.remove();
    };
  }, [on]);
  return hidden;
}
