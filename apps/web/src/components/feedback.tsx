import { useEffect, useRef, useState, type ReactNode } from 'react';
import { IconRefresh } from './Icons';

/*
 * Feedback patterns (from the "Feedback Patterns" reference board), in Seyf's colours:
 *  - a field that refuses a value shakes (decaying sine, 4 px, 0.45 s) and drops a coral hint in;
 *    one that accepts it draws a lime circle and tick at its right end;
 *  - a busy button shrinks to a circle whose arc fills with the real progress, turns lime with a
 *    drawn tick, then widens to its done label;
 *  - Refresh spins its icon twice while the list shows shimmering skeleton rows.
 * State lives in classes and SVG attributes; the shake is WAAPI. No style attributes (CSP).
 */

const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** The field refuses the value: a shake that dies out over 0.45 s. */
export function shake(el: Element | null) {
  if (!el || reduced()) return;
  const n = 18;
  const frames = Array.from({ length: n + 1 }, (_, i) => {
    const t = (i / n) * 0.45;
    return { transform: `translateX(${(Math.sin(t * 60) * 4 * (1 - t / 0.45)).toFixed(2)}px)` };
  });
  el.animate(frames, { duration: 450, easing: 'linear' });
}

/** A circle and a tick that draw themselves when `on`. */
export function DrawnCheck({ on, className }: { on: boolean; className?: string }) {
  return (
    <svg className={`drawn-check${on ? ' on' : ''}${className ? ` ${className}` : ''}`} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <circle cx="12" cy="12" r="9" pathLength={1} />
      <path d="m8 12.5 2.6 2.6L16 9.6" pathLength={1} />
    </svg>
  );
}

/** A tick alone that draws itself when it mounts. */
export function DrawnTick({ className }: { className?: string }) {
  return (
    <svg className={`drawn-tick${className ? ` ${className}` : ''}`} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="m5 12.5 4.5 4.5L19 7.5" pathLength={1} />
    </svg>
  );
}

export type FieldState = 'idle' | 'error' | 'ok';

/**
 * Wraps one input: coral line and ring with a shake on `error`, lime line and a drawn check on `ok`,
 * and a hint that drops in under it. `attempt` re-plays the shake for the same error.
 */
export function CheckField({ state, hint, attempt, children }: { state: FieldState; hint?: ReactNode; attempt?: number; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (state === 'error') shake(box.current);
  }, [state, attempt]);
  return (
    <div className={`vfield ${state}`}>
      <div className="vfield-box" ref={box}>
        {children}
        <DrawnCheck on={state === 'ok'} />
      </div>
      {hint ? (
        <span className="vhint" key={`${state}-${attempt ?? 0}`} role={state === 'error' ? 'alert' : undefined}>
          {hint}
        </span>
      ) : null}
    </div>
  );
}

/**
 * The primary action of a long job: full width while idle; a circle with a filling arc while busy
 * (`progress` 0–1); lime with a drawn tick, then widening to `doneLabel` when done.
 */
export function ProgressButton({
  state,
  progress = 0,
  label,
  doneLabel,
  disabled,
  onClick,
}: {
  state: 'idle' | 'busy' | 'done';
  progress?: number;
  label: string;
  doneLabel: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  const p = Math.max(0.04, Math.min(1, progress));
  return (
    <button
      type="button"
      className={`pbtn ${state}`}
      disabled={disabled || state !== 'idle'}
      aria-busy={state === 'busy' || undefined}
      aria-label={state === 'busy' ? `${label}: ${Math.round(p * 100)}%` : state === 'done' ? doneLabel : undefined}
      onClick={onClick}
    >
      <span className="pbtn-label">{label}</span>
      <span className="pbtn-done">{doneLabel}</span>
      <svg className="pbtn-spin" viewBox="0 0 28 28" aria-hidden="true" focusable="false">
        <circle className="pbtn-track" cx="14" cy="14" r="11" />
        <circle className="pbtn-arc" cx="14" cy="14" r="11" pathLength={1} strokeDasharray="1" strokeDashoffset={1 - p} transform="rotate(-90 14 14)" />
      </svg>
      {state === 'done' ? <DrawnTick className="pbtn-tick" /> : null}
    </button>
  );
}

/** Refresh: the icon turns twice on each press. */
export function RefreshButton({ onClick, label = 'Refresh', variant = 'ghost' }: { onClick: () => void; label?: string; variant?: 'ghost' | 'secondary' }) {
  const [turns, setTurns] = useState(0);
  return (
    <button
      type="button"
      className={`btn btn-${variant} btn-sm`}
      onClick={() => {
        setTurns((n) => n + 1);
        onClick();
      }}
    >
      <IconRefresh key={turns} className={turns ? 'spin-twice' : undefined} /> {label}
    </button>
  );
}

/** Shimmering placeholder rows while a list loads. */
export function SkeletonRows({ rows = 3, label = 'Loading…' }: { rows?: number; label?: string }) {
  return (
    <div className="skeleton" role="status" aria-label={label}>
      {Array.from({ length: rows }, (_, i) => (
        <div className="sk-row" key={i} aria-hidden="true">
          <i className="sk-a" />
          <i className="sk-l1" />
          <i className="sk-l2" />
          <i className="sk-pill" />
        </div>
      ))}
    </div>
  );
}

/** Keeps a manual refresh on screen long enough to be seen (the skeleton should not flash). */
export function atLeast<T>(p: Promise<T>, ms: number): Promise<T> {
  const wait = new Promise((r) => window.setTimeout(r, reduced() ? 0 : ms));
  return Promise.all([p, wait]).then(([v]) => v);
}
