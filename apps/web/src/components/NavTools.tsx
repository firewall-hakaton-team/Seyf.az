import { useEffect, useId, useRef, useState } from 'react';
import { signOut } from '../lib/auth';
import { useTheme } from '../lib/theme';
import { IconChevronDown, IconLogout, IconMoon, IconSun } from './Icons';
import { PersonArt } from './PersonArt';
import { Link } from './ui';

/*
 * Navbar tools: a bell, the theme button and the profile with its name and a chevron, divided by hairlines.
 * The theme switch slides left (light, sun) and right (dark, moon); both icons stay visible in the track and
 * the knob carries the active one. Pure CSS state, no style attributes: CSP style-src 'self'.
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
  return (
    <button
      type="button"
      role="switch"
      aria-checked={dark}
      aria-label="Dark mode"
      title={dark ? 'Switch to light mode' : 'Switch to dark mode'}
      className={dark ? 'nt-theme on' : 'nt-theme'}
      onClick={toggle}
    >
      <span className="nt-theme-ico sun" aria-hidden="true">
        <IconSun />
      </span>
      <span className="nt-theme-ico moon" aria-hidden="true">
        <IconMoon />
      </span>
      <span className="nt-theme-knob" aria-hidden="true">
        {dark ? <IconMoon /> : <IconSun />}
      </span>
    </button>
  );
}

export function NavTools({ name, ownFp }: { name: string; ownFp: string }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);

  return (
    <div className="nav-tools">
      <Link to="/" className="nt-icon" aria-label="Inbox">
        <Bell />
      </Link>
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
