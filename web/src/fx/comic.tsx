import { useEffect, useMemo, useRef } from 'react';
import './comic.css';

/* Allo-launch accents over the dark glass: flat sticker tickets that pop out
   (a keyline inset from the edge, a big round word, tiny caps), a scalloped
   seal, inked lettering (CSS, .ink), and a real halftone screen. */

type Tone = 'sun' | 'indigo' | 'sky' | 'lilac';

/**
 * A sticker ticket: one big word with two small caps labels under it,
 * optionally a second card stacked behind and a seal stuck on the corner.
 * `pop` pops it out; until then it is hidden.
 */
export function Sticker({
  word,
  label,
  value,
  tone = 'sun',
  back,
  seal,
  shape = 'ticket',
  size = 28,
  tilt = -6,
  pop = true,
  title,
  className = '',
}: {
  word: string;
  label?: string;
  value?: string;
  tone?: Tone;
  /** a second card peeking out from behind, in another tone */
  back?: Tone;
  seal?: { big: string; small?: string };
  /** 'ticket' rounded corners, 'pill' one fully round end */
  shape?: 'ticket' | 'pill';
  /** the big word's size: px, or any CSS length */
  size?: number | string;
  tilt?: number;
  pop?: boolean;
  /** what it means, for screen readers; without it the sticker is decorative */
  title?: string;
  className?: string;
}) {
  return (
    <span
      className={`sticker stk-${shape}${pop ? ' pop' : ''} ${className}`}
      role={title ? 'img' : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      style={{ ['--sz' as string]: typeof size === 'number' ? `${size}px` : size, ['--tilt' as string]: `${tilt}deg` }}
    >
      {back && <span className={`stk-card stk-back t-${back}`} />}
      <span className={`stk-card stk-face t-${tone}`}>
        <b className="stk-word">{word}</b>
        {(label || value) && (
          <span className="stk-meta">
            <span>{label}</span>
            <span>{value}</span>
          </span>
        )}
      </span>
      {seal && <Seal big={seal.big} small={seal.small} />}
    </span>
  );
}

/** A scalloped seal, like a price sticker. Sized by its parent's --sz. */
export function Seal({ big, small }: { big: string; small?: string }) {
  const d = useMemo(() => {
    const n = 18;
    const pts: string[] = [];
    for (let k = 0; k <= 180; k++) {
      const a = (k / 180) * Math.PI * 2;
      const r = 45 + 4.2 * Math.cos(a * n);
      pts.push(`${(50 + Math.cos(a) * r).toFixed(2)} ${(50 + Math.sin(a) * r).toFixed(2)}`);
    }
    return `M${pts.join(' L')}Z`;
  }, []);
  return (
    <span className="stk-seal">
      <svg viewBox="0 0 100 100" aria-hidden="true">
        <path d={d} className="sl-edge" />
        <circle cx="50" cy="50" r="35" className="sl-ring" />
      </svg>
      <b>{big}</b>
      {small && <small>{small}</small>}
    </span>
  );
}

/**
 * A halftone screen in one corner of its parent: dots on a 45° grid, full
 * size in the corner and shrinking to nothing, like a printed shadow.
 * Drawn once per size on a canvas; it never animates.
 */
export function Halftone({
  corner = 'tr',
  color = '#0078d4',
  pitch = 11,
  reach = 0.75,
  className = '',
}: {
  corner?: 'tl' | 'tr' | 'bl' | 'br';
  color?: string;
  /** distance between dots, px */
  pitch?: number;
  /** how far the dots carry, as a share of the diagonal */
  reach?: number;
  className?: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    const draw = () => {
      const w = cv.clientWidth;
      const h = cv.clientHeight;
      if (!w || !h) return;
      const dpr = Math.min(2, devicePixelRatio || 1);
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(h * dpr);
      const g = cv.getContext('2d');
      if (!g) return;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, h);
      g.fillStyle = color;
      const ox = corner.includes('l') ? 0 : w;
      const oy = corner.includes('t') ? 0 : h;
      const far = Math.hypot(w, h) * reach;
      const max = pitch * 0.5;
      // a 45° screen: rotate the grid, then place each dot back in the box
      const c = Math.SQRT1_2;
      const span = Math.hypot(w, h);
      for (let u = -span; u < span; u += pitch) {
        for (let v = -span; v < span; v += pitch) {
          const x = w / 2 + (u - v) * c;
          const y = h / 2 + (u + v) * c;
          if (x < -max || y < -max || x > w + max || y > h + max) continue;
          const t = 1 - Math.hypot(x - ox, y - oy) / far;
          if (t <= 0) continue;
          const r = max * Math.pow(t, 0.9);
          if (r < 0.45) continue;
          g.beginPath();
          g.arc(x, y, r, 0, Math.PI * 2);
          g.fill();
        }
      }
    };
    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(cv);
    return () => ro.disconnect();
  }, [corner, color, pitch, reach]);
  return <canvas ref={ref} className={`halftone ${corner} ${className}`} aria-hidden="true" />;
}

/* ---------- more kinds of sticker ---------- */

/**
 * A rubber stamp: two rings, words running round the edge, a mark in the
 * middle. It thumps down rather than popping.
 */
export function Stamp({
  ring,
  mark,
  tone = 'go',
  size = 76,
  tilt = -12,
  title,
  className = '',
}: {
  /** the words round the edge; repeated to fill it */
  ring: string;
  /** the middle: a short word or a glyph */
  mark: string;
  tone?: 'go' | 'indigo' | 'bang';
  size?: number;
  tilt?: number;
  title?: string;
  className?: string;
}) {
  const id = useMemo(() => `stp-${Math.random().toString(36).slice(2, 8)}`, []);
  const text = `${ring} · `.repeat(Math.max(1, Math.round(30 / (ring.length + 3))));
  return (
    <span
      className={`stamp st-${tone} pop ${className}`}
      role={title ? 'img' : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      style={{ ['--sz' as string]: `${size}px`, ['--tilt' as string]: `${tilt}deg` }}
    >
      <svg viewBox="0 0 100 100" aria-hidden="true">
        <defs>
          <path id={id} d="M50 50 m-35 0 a35 35 0 1 1 70 0 a35 35 0 1 1 -70 0" />
        </defs>
        <circle cx="50" cy="50" r="47" className="st-ring" />
        <circle cx="50" cy="50" r="27" className="st-ring thin" />
        <text className="st-text">
          <textPath href={`#${id}`} textLength="218" lengthAdjust="spacing">
            {text}
          </textPath>
        </text>
      </svg>
      <b>{mark}</b>
    </span>
  );
}

/** A price tag on a string: a point, a punched hole, one short word. */
export function Tag({ children, tone = 'bang', tilt = -4, className = '' }: { children: string; tone?: 'bang' | 'sun' | 'go' | 'lilac'; tilt?: number; className?: string }) {
  return (
    <span className={`ptag t-${tone} pop ${className}`} style={{ ['--tilt' as string]: `${tilt}deg` }}>
      <span className="ptag-in">{children}</span>
    </span>
  );
}

/** A numeral card: a caps header band over one big number, like a spec card. */
export function Numeral({
  n,
  label,
  note,
  tone = 'indigo',
  size = 40,
  tilt = 6,
  className = '',
}: {
  n: string;
  label: string;
  note?: string;
  tone?: Tone;
  size?: number;
  tilt?: number;
  className?: string;
}) {
  return (
    <span className={`numeral pop ${className}`} aria-hidden="true" style={{ ['--sz' as string]: `${size}px`, ['--tilt' as string]: `${tilt}deg` }}>
      <span className={`stk-card t-${tone}`}>
        <span className="nm-band">{label}</span>
        <b className="nm-n">{n}</b>
        {note && <span className="nm-note">{note}</span>}
      </span>
    </span>
  );
}

/** A strip of washi tape across a corner of its parent. */
export function Tape({ corner = 'tr', tone = 'sun' }: { corner?: 'tl' | 'tr'; tone?: 'sun' | 'lilac' | 'sky' }) {
  return <span className={`tape ${corner} t-${tone}`} aria-hidden="true" />;
}

/** A speech sticker: a fat round bubble with a tail, one or two words. */
export function Speech({ children, tone = 'sun', tail = 'bl', tilt = -8, size = 22, className = '' }: { children: string; tone?: Tone; tail?: 'bl' | 'br'; tilt?: number; size?: number; className?: string }) {
  return (
    <span className={`speech pop tail-${tail} ${className}`} aria-hidden="true" style={{ ['--sz' as string]: `${size}px`, ['--tilt' as string]: `${tilt}deg` }}>
      <span className={`stk-card t-${tone}`}>{children}</span>
    </span>
  );
}

const ICONS: Record<string, string> = {
  star: 'M10 2.5l2.2 4.6 5 .6-3.7 3.4 1 5-4.5-2.5-4.5 2.5 1-5L2.8 7.7l5-.6Z',
  heart: 'M10 16.5S3 12.4 3 7.6A3.6 3.6 0 0 1 10 6a3.6 3.6 0 0 1 7 1.6c0 4.8-7 8.9-7 8.9Z',
  x: 'M5 5l10 10M15 5 5 15',
  search: 'M8.6 14.2a5.6 5.6 0 1 1 0-11.2 5.6 5.6 0 0 1 0 11.2ZM13 13l4 4',
  cmd: 'M7 7h6v6H7zM7 7V5.5A1.5 1.5 0 1 0 5.5 7H7Zm6 0V5.5A1.5 1.5 0 1 1 14.5 7H13Zm0 6v1.5a1.5 1.5 0 1 0 1.5-1.5H13Zm-6 0v1.5A1.5 1.5 0 1 1 5.5 13H7Z',
  arrow: 'M4 10h12M11 5l5 5-5 5',
};

/** A toolbar sticker: a little strip of icons in sticker colours. */
export function Toolbar({ icons = ['star', 'heart', 'x', 'search', 'cmd', 'arrow'], tilt = 4, className = '' }: { icons?: string[]; tilt?: number; className?: string }) {
  return (
    <span className={`tbar pop ${className}`} aria-hidden="true" style={{ ['--tilt' as string]: `${tilt}deg` }}>
      {icons.map((k, i) => (
        <svg key={k} viewBox="0 0 20 20" className={`ic i${i % 6}`}>
          <path d={ICONS[k]} />
        </svg>
      ))}
    </span>
  );
}
