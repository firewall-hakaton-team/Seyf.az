import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import type { InboxItem } from '@seyf/contracts';
import { api } from '../lib/api';
import { formatDateTime } from '../lib/format';
import { signOut } from '../lib/auth';
import { useTheme } from '../lib/theme';
import { IconChevronDown, IconLogout } from './Icons';
import { PersonArt } from './PersonArt';
import { Link } from './ui';

/*
 * Navbar tools: a bell, the theme button and the profile with its name and a chevron, divided by hairlines.
 * The theme button is one SVG: a sun in light mode that turns into a moon in dark mode. Pure CSS state, no
 * style attributes: CSP style-src 'self'.
 */

function Bell() {
  return (
    <svg className="nt-bell" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M6 9.5a6 6 0 0 1 12 0c0 4.2 1.4 5.6 2 6.5H4c.6-.9 2-2.3 2-6.5z" />
      <path d="M10 19.2a2.2 2.2 0 0 0 4 0" />
    </svg>
  );
}

function ThemeSwitch() {
  const [theme, toggle] = useTheme();
  const dark = theme === 'dark';
  const mask = `sm-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  return (
    <button
      type="button"
      className={dark ? 'nt-icon nt-theme on' : 'nt-icon nt-theme'}
      aria-pressed={dark}
      aria-label="Dark mode"
      title={dark ? 'Switch to light mode' : 'Switch to dark mode'}
      onClick={toggle}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <mask id={mask}>
          <rect x="-4" y="-4" width="32" height="32" fill="#fff" />
          <circle className="sm-bite" cx="16" cy="8" r="6" fill="#000" />
        </mask>
        <circle className="sm-body" cx="12" cy="12" r="5" mask={`url(#${mask})`} />
        <g className="sm-rays">
          <path d="M12 1.5v2M12 20.5v2M1.5 12h2M20.5 12h2M4.6 4.6l1.4 1.4M18 18l1.4 1.4M4.6 19.4 6 18M18 6l1.4-1.4" />
        </g>
      </svg>
    </button>
  );
}

/** Close a popover on a click outside it or on Escape. */
function useDismiss(open: boolean, box: RefObject<HTMLElement | null>, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) close();
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && close();
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [open, box, close]);
}

/** New files: sent to you, ready, not opened yet. Checked on load, every minute and when the panel opens. */
function Notifications() {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<InboxItem[] | null>(null);
  const [failed, setFailed] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const id = useId();
  const close = useRef(() => setOpen(false)).current;
  useDismiss(open, box, close);
  const load = useRef(() =>
    api.inbox().then(
      (r) => {
        setFailed(false);
        setItems(r.filter((i) => i.openable && i.opensUsed === 0).sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
      },
      () => setFailed(true),
    ),
  ).current;
  useEffect(() => {
    void load();
    const t = window.setInterval(() => void load(), 60_000);
    return () => window.clearInterval(t);
  }, [load]);
  const n = items?.length ?? 0;
  return (
    <div className="nt-profile" ref={box}>
      <button
        type="button"
        className="nt-icon nt-bell-btn"
        aria-expanded={open}
        aria-controls={id}
        aria-haspopup="true"
        aria-label={n ? `Notifications, ${n} new` : 'Notifications'}
        onClick={() => {
          if (!open) void load();
          setOpen((o) => !o);
        }}
      >
        <Bell />
        {n ? <span className="nt-dot" aria-hidden="true">{n > 9 ? '9+' : n}</span> : null}
      </button>
      {open ? (
        <div className="nt-pop nt-notes" id={id} role="group" aria-label="Notifications" onClick={(e) => (e.target as HTMLElement).closest('a') && close()}>
          <div className="nt-notes-head">Notifications</div>
          {failed && !items ? (
            <p className="nt-notes-empty">Could not load. Try again in a moment.</p>
          ) : items === null ? (
            <p className="nt-notes-empty">Loading…</p>
          ) : n === 0 ? (
            <div className="nt-notes-empty">
              <b>No new notifications</b>
              <span>New files sent to you appear here.</span>
            </div>
          ) : (
            <ul className="nt-notes-list">
              {items.slice(0, 6).map((i) => (
                <li key={i.transferId}>
                  <Link to={`/t/${i.transferId}`} className="nt-pop-row nt-note">
                    <span className="nt-note-dot" aria-hidden="true" />
                    <span className="nt-note-text">
                      <b>New file from {i.external ? i.external.email : i.senderDisplayName || i.senderEmail}</b>
                      <span>{formatDateTime(i.createdAt)}</span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          <Link to="/" className="nt-pop-row nt-notes-all">
            Open inbox{n > 6 ? ` (${n} new)` : ''}
          </Link>
        </div>
      ) : null}
    </div>
  );
}

export function NavTools({ name, ownFp }: { name: string; ownFp: string }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const id = useId();
  const close = useRef(() => setOpen(false)).current;
  useDismiss(open, box, close);

  return (
    <div className="nav-tools">
      <Notifications />
      <span className="nt-div" aria-hidden="true" />
      <ThemeSwitch />
      <span className="nt-div" aria-hidden="true" />
      <div className="nt-profile" ref={box}>
        <button
          type="button"
          className="nt-me"
          aria-expanded={open}
          aria-controls={id}
          aria-haspopup="true"
          onClick={() => setOpen((o) => !o)}
          title={`Your key fingerprint: ${ownFp}`}
        >
          <span className="nt-photo" aria-hidden="true">
            <PersonArt seed={name} head />
          </span>
          <span className="nt-name who-text">{name}</span>
          <IconChevronDown className="nt-chev" aria-hidden="true" />
        </button>
        {open ? (
          <div className="nt-pop" id={id} role="group" aria-label="Account">
            <div className="nt-pop-fp">
              <span>Key fingerprint</span>
              <b className="mono">{ownFp}</b>
            </div>
            <button type="button" className="nt-pop-row" onClick={() => void signOut()}>
              <IconLogout />
              Sign out
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
