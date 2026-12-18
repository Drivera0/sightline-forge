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
