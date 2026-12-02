import { useEffect, useRef, type CSSProperties, type ElementType, type ReactNode } from 'react';
import './type.css';

/* Allo's three axes, used as effects:
   wght 100–900, opsz 9–32 (automatic), ROND 0 sharp · 50 friendly · 100 round. */

const still = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const finePointer = () => typeof matchMedia !== 'undefined' && matchMedia('(hover: hover) and (pointer: fine)').matches;

type Line = string | { text: string; className?: string };

/**
 * Text split into letters that ink in: each one arrives thin and sharp and
 * settles at its weight, friendly-round, left to right. With `swell`, letters
 * near the pointer then grow heavier and rounder.
 */
export function Letters({
  as: Tag = 'span',
  lines,
  className = '',
  weight = 480,
  step = 26,
  delay = 0,
  swell = false,
  trigger = 'load',
  gain = 260,
  decorative = false,
  style,
}: {
  gain?: number;
  decorative?: boolean;
  as?: ElementType;
  lines: Line[];
  className?: string;
  weight?: number;
  step?: number;
  delay?: number;
  swell?: boolean;
  /** 'load' inks in on mount; 'view' waits until it scrolls into view. */
  trigger?: 'load' | 'view';
  style?: CSSProperties;
}) {
  const ref = useRef<HTMLElement>(null);
  let i = 0;
  const label = lines.map((l) => (typeof l === 'string' ? l : l.text)).join(' ');

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (still() || trigger === 'load' || !('IntersectionObserver' in window)) {
      el.classList.add('inked');
      return;
    }
    const io = new IntersectionObserver(
      ([e]) => {
        if (e.isIntersecting) {
          el.classList.add('inked');
          io.disconnect();
        }
      },
      { rootMargin: '0px 0px -10% 0px' },
    );
    io.observe(el);
    // never leave it blank if the observer stays quiet
    const t = setTimeout(() => el.getBoundingClientRect().top < innerHeight && el.classList.add('inked'), 1600);
    return () => {
      io.disconnect();
      clearTimeout(t);
    };
  }, [trigger]);

  useSwell(ref, swell, 170, gain);

  const word = (w: string, key: string) => (
    <span className="lt-w" key={key}>
      {[...w].map((ch) => (
        <span className="lt" key={i} style={{ ['--i' as string]: i++ }}>
          {ch}
        </span>
      ))}
    </span>
  );

  return (
    <Tag
      ref={ref}
      className={`letters ${className}`}
      aria-label={decorative ? undefined : label}
      aria-hidden={decorative || undefined}
      style={{ ['--w' as string]: weight, ['--step' as string]: `${step}ms`, ['--delay' as string]: `${delay}ms`, ...style }}
    >
      {lines.map((l, li) => {
        const text = typeof l === 'string' ? l : l.text;
        const cls = typeof l === 'string' ? '' : l.className ?? '';
        const words = text.split(' ');
        const body: ReactNode[] = [];
        words.forEach((w, wi) => {
          body.push(word(w, `${li}-${wi}`));
          if (wi < words.length - 1) body.push(' ');
        });
        return (
          <span className={`lt-line ${cls}`} key={li} aria-hidden="true">
            {body}
          </span>
        );
      })}
    </Tag>
  );
}

/**
 * Letters within reach of the pointer swell: heavier and rounder, easing
 * back when it leaves. Damped, never springy. Off for touch and reduced motion.
 */
export function useSwell(ref: React.RefObject<HTMLElement>, on: boolean, reach = 170, gain = 260) {
  useEffect(() => {
    const el = ref.current;
    if (!el || !on || still() || !finePointer()) return;
    const letters = [...el.querySelectorAll<HTMLElement>('.lt')];
    if (!letters.length) return;
    const cur = letters.map(() => 0);
    let centres: { x: number; y: number }[] = [];
    let px = -1e4;
    let py = -1e4;
    let raf = 0;
    let visible = false;

    const measure = () => {
      centres = letters.map((l) => {
        const r = l.getBoundingClientRect();
        return { x: r.left + r.width / 2 + scrollX, y: r.top + r.height / 2 + scrollY };
      });
    };
    const tick = () => {
      raf = 0;
      let moving = false;
      for (let k = 0; k < letters.length; k++) {
        const c = centres[k];
        const d = c ? Math.hypot(c.x - px, c.y - py) : 1e4;
        const target = d < reach ? (1 - d / reach) ** 2 : 0;
        const next = cur[k] + (target - cur[k]) * 0.14;
        if (Math.abs(next - cur[k]) > 0.002) moving = true;
        cur[k] = Math.abs(next) < 0.002 ? 0 : next;
        letters[k].style.setProperty('--sw', cur[k].toFixed(3));
      }
      if (moving) raf = requestAnimationFrame(tick);
    };
    const kick = () => {
      if (!raf) raf = requestAnimationFrame(tick);
    };
    const move = (e: PointerEvent) => {
      if (!visible) return;
      px = e.pageX;
      py = e.pageY;
      kick();
    };
    const leave = () => {
      px = py = -1e4;
      kick();
    };
    // centres move once the ink-in has settled and whenever the layout does
    const settle = setTimeout(measure, 1400);
    measure();
    const io = new IntersectionObserver(([e]) => {
      visible = e.isIntersecting;
      if (visible) measure();
      else leave();
    });
    io.observe(el);
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    addEventListener('pointermove', move, { passive: true });
    document.addEventListener('pointerleave', leave);
    el.style.setProperty('--gain', String(gain));
    return () => {
      clearTimeout(settle);
      cancelAnimationFrame(raf);
      io.disconnect();
      ro.disconnect();
      removeEventListener('pointermove', move);
      document.removeEventListener('pointerleave', leave);
    };
  }, [ref, on, reach, gain]);
}
