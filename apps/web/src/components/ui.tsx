import { useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import type { Label } from '@seyf/contracts';
import { LABEL_INFO } from '../lib/labels';
import { formatRemaining } from '../lib/format';
import { navigate } from '../lib/router';
import { IconAlert, IconCopy, IconInfo, IconShieldCheck } from './Icons';
import { DrawnTick } from './feedback';

/* ---------------- buttons ---------------- */

type BtnVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export function Button({
  variant = 'secondary',
  size,
  block,
  busy,
  className,
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: BtnVariant; size?: 'sm' | 'lg'; block?: boolean; busy?: boolean }) {
  const cls = ['btn', `btn-${variant}`, size ? `btn-${size}` : '', block ? 'btn-block' : '', className ?? ''].filter(Boolean).join(' ');
  return (
    <button type="button" {...rest} className={cls} disabled={rest.disabled || busy} aria-busy={busy || undefined}>
      {busy ? <span className="spinner" aria-hidden="true" /> : null}
      {children}
    </button>
  );
}

/** In-app link using the history router. */
export function Link({ to, className, children, current, 'aria-label': ariaLabel }: { to: string; className?: string; children: ReactNode; current?: boolean; 'aria-label'?: string }) {
  return (
    <a
      href={to}
      className={className}
      aria-label={ariaLabel}
      aria-current={current ? 'page' : undefined}
      onClick={(e) => {
        if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        navigate(to);
      }}
    >
      {children}
    </a>
  );
}

/* ---------------- badges ---------------- */

export type Tone = 'ok' | 'accent' | 'warn' | 'danger' | 'info' | 'neutral';
export function Badge({ tone = 'neutral', children, icon }: { tone?: Tone; children: ReactNode; icon?: ReactNode }) {
  return (
    <span className={`badge ${tone}`}>
      {icon}
      {children}
    </span>
  );
}

export function LabelChip({ label }: { label: Label | string }) {
  const known = (LABEL_INFO as Record<string, { title: string } | undefined>)[label];
  return <span className={`label-chip label-${known ? label : 'public'}`}>{known ? known.title : label}</span>;
}

/* ---------------- banners ---------------- */

export function Banner({ tone = 'info', title, children, icon }: { tone?: 'info' | 'ok' | 'accent' | 'warn' | 'danger'; title?: ReactNode; children?: ReactNode; icon?: ReactNode }) {
  const ic = icon ?? (tone === 'ok' || tone === 'accent' ? <IconShieldCheck /> : tone === 'info' ? <IconInfo /> : <IconAlert />);
  return (
    <div className={`banner ${tone}`} role={tone === 'danger' ? 'alert' : undefined}>
      {ic}
      <div>
        {title ? <div className="banner-title">{title}</div> : null}
        {children ? <div className="banner-body">{children}</div> : null}
      </div>
    </div>
  );
}

/* ---------------- fingerprint ---------------- */

/** Render "K3M9Q 7TXA2 …" as grouped mono blocks. Text only. */
export function Fingerprint({ value, size, changed, label }: { value: string; size?: 'lg'; changed?: boolean; label?: string }) {
  const groups = value.split(/\s+/).filter(Boolean);
  return (
    <span className={`fp ${size ?? ''} ${changed ? 'changed' : ''}`} aria-label={label ?? `Fingerprint ${value}`} role="text">
      {groups.map((g, i) => (
        <span key={i}>{g}</span>
      ))}
    </span>
  );
}

/* ---------------- copy ---------------- */

export function CopyButton({ text, label = 'Copy', size = 'sm' }: { text: string; label?: string; size?: 'sm' | 'lg' }) {
  const [done, setDone] = useState(0);
  const wrap = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!done) return;
    const t = window.setTimeout(() => setDone(0), 1800);
    return () => window.clearTimeout(t);
  }, [done]);
  return (
    <span className="copy-wrap" ref={wrap}>
      <Button
        size={size}
        variant="secondary"
        onClick={() => {
          void navigator.clipboard.writeText(text).then(
            () => {
              setDone((n) => n + 1);
              flashCopied(wrap.current);
            },
            () => setDone(0),
          );
        }}
      >
        {done ? <DrawnTick key={done} className="copy-tick" /> : <IconCopy />}
        {label}
      </Button>
      {done ? (
        <span className="copied-tip" role="status" key={done}>
          Copied
        </span>
      ) : null}
    </span>
  );
}

/** The copied value's box flashes lime for a moment. */
function flashCopied(from: Element | null) {
  const box = from?.closest('.link-box, .code-group, .guest-secret, .guest-code, .kv, .panel');
  if (!box || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  box.animate(
    [
      { boxShadow: 'inset 0 0 0 1px rgba(218, 244, 63, 0)' },
      { boxShadow: 'inset 0 0 0 1px rgba(218, 244, 63, 0.75), 0 0 24px -6px rgba(218, 244, 63, 0.45)', offset: 0.15 },
      { boxShadow: 'inset 0 0 0 1px rgba(218, 244, 63, 0)' },
    ],
    { duration: 1200, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' },
  );
}

/* ---------------- dialog (native <dialog>, never window.confirm) ---------------- */

/** Matches --dur-modal-out in styles/app.css. */
const MODAL_EXIT_MS = 180;

export function Dialog({
  open,
  onClose,
  title,
  tone = 'accent',
  icon,
  children,
  footer,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  tone?: 'accent' | 'danger';
  icon?: ReactNode;
  children: ReactNode;
  footer: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  // Content stays rendered while the close transition plays, then unmounts.
  const [closing, setClosing] = useState(false);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open) {
      setClosing(false);
      if (!d.open) d.showModal();
      return;
    }
    if (!d.open) return;
    d.close();
    setClosing(true);
    const t = window.setTimeout(() => setClosing(false), MODAL_EXIT_MS);
    return () => window.clearTimeout(t);
  }, [open]);
  return (
    <dialog
      ref={ref}
      className="modal"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      aria-labelledby="modal-title"
    >
      {open || closing ? (
        <>
          <div className="modal-head">
            <div className={`modal-icon ${tone === 'danger' ? 'danger' : ''}`}>{icon ?? <IconAlert />}</div>
            <div>
              <h2 id="modal-title">{title}</h2>
            </div>
          </div>
          <div className="modal-body">{children}</div>
          <div className="modal-foot">{footer}</div>
        </>
      ) : null}
    </dialog>
  );
}

/* ---------------- misc ---------------- */

/** Secondary detail, closed by default. */
export function More({ label = 'Details', children }: { label?: string; children: ReactNode }) {
  return (
    <details className="more">
      <summary>{label}</summary>
      <div className="more-body">{children}</div>
    </details>
  );
}

export function PageHead({ meta, title, sub, actions }: { meta?: ReactNode; title: ReactNode; sub?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="page-head">
      <div>
        <h1>{title}</h1>
        {meta ? <div className="page-meta">{meta}</div> : null}
        {sub ? <p>{sub}</p> : null}
      </div>
      {actions ? <div className="row">{actions}</div> : null}
    </header>
  );
}

export function Empty({ icon, title, children, action }: { icon: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <div className="empty-icon">{icon}</div>
      <h3>{title}</h3>
      {children ? <p>{children}</p> : null}
      {action}
    </div>
  );
}

export function Loading({ text = 'Loading…' }: { text?: string }) {
  return (
    <div className="empty">
      <span className="spinner lg" aria-hidden="true" />
      <p>{text}</p>
    </div>
  );
}

/** Re-render every `ms` (for countdowns). */
export function useNow(ms = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(t);
  }, [ms]);
  return now;
}

export function Countdown({ until, now, short }: { until: string; now: number; short?: boolean }) {
  const ms = new Date(until).getTime() - now;
  return <span className="nowrap">{ms <= 0 ? 'expired' : `${short ? 'in' : 'expires in'} ${formatRemaining(ms)}`}</span>;
}

export function initials(nameOrEmail: string): string {
  const parts = nameOrEmail.replace(/@.*/, '').split(/[\s._-]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '?') + (parts[1]?.[0] ?? '')).toUpperCase();
}
