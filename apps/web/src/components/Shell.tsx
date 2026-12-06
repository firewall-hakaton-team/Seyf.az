import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { signOut } from '../lib/auth';
import { useApp } from '../lib/context';
import { navigate, usePath } from '../lib/router';
import { IconAlert, IconCheck, IconChevronDown, IconDevice, IconDrive, IconInbox, IconKey, IconLedger, IconLock, IconLogout, IconMenu, IconOutbox, IconPlus, IconSettings, IconShield, IconUpload, IconUsers, IconX, Logo } from './Icons';
import { Link, initials } from './ui';

/*
 * The frame around every signed-in page: a sidebar (one primary action, the sections, the account menu)
 * and the page. Under 900 px the sidebar becomes a drawer behind a menu button.
 * Security details (fingerprint, audit check) live on Settings → Security, not here; the only security
 * message in the frame is the loud banner when the audit history no longer matches.
 */

function NavItem({ to, icon, label, path }: { to: string; icon: ReactNode; label: string; path: string }) {
  const current = to === '/' ? path === '/' || path.startsWith('/t/') : path.startsWith(to);
  return (
    <Link to={to} current={current} className="nav-item">
      {icon}
      <span>{label}</span>
    </Link>
  );
}

/** Account button and its menu (Settings, the Windows app, Sign out). Arrow keys move, Escape closes. */
function AccountMenu({ placement }: { placement: 'up' | 'down' }) {
  const { me } = useApp();
  const name = me.displayName || me.email;
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    box.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);

  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) button.current?.focus();
  };
  const onKey = (e: ReactKeyboardEvent) => {
    const items = [...(box.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    const i = items.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const n = items.length;
      items[(i + (e.key === 'ArrowDown' ? 1 : n - 1)) % n]?.focus();
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      items[e.key === 'Home' ? 0 : items.length - 1]?.focus();
    } else if (e.key === 'Tab') {
      setOpen(false);
    }
  };
  const go = (to: string) => {
    close(false);
    navigate(to);
  };

  return (
    <div className={`account ${placement}`} ref={box} onKeyDown={open ? onKey : undefined}>
      <button ref={button} type="button" className="account-btn" aria-label="Account" aria-haspopup="menu" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)}>
        <span className="avatar" aria-hidden="true">
          {initials(name)}
        </span>
        <span className="account-name ellipsis">{name}</span>
        <IconChevronDown className="account-chev" />
      </button>
      {open ? (
        <div className="menu" id={id} role="menu" aria-label="Account">
          <div className="menu-head" role="presentation">
            <div className="strong ellipsis">{name}</div>
            {me.displayName ? <div className="muted small ellipsis">{me.email}</div> : null}
          </div>
          <button type="button" role="menuitem" className="menu-item" onClick={() => go('/settings')}>
            <IconSettings /> Settings
          </button>
          <button type="button" role="menuitem" className="menu-item" onClick={() => go('/settings/devices')}>
            <IconDevice /> Get the Windows app
          </button>
          <div className="menu-sep" role="separator" />
          <button
            type="button"
            role="menuitem"
            className="menu-item"
            onClick={() => {
              close(false);
              void signOut();
            }}
          >
            <IconLogout /> Sign out
          </button>
        </div>
      ) : null}
    </div>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const { isAuditor, isAdmin, isApprover, anchor } = useApp();
  const path = usePath();
  const [drawer, setDrawer] = useState(false);
  const menuBtn = useRef<HTMLButtonElement>(null);
  const side = useRef<HTMLElement>(null);

  useEffect(() => setDrawer(false), [path]);
  useEffect(() => {
    if (!drawer) return;
    side.current?.querySelector<HTMLElement>('a, button')?.focus();
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setDrawer(false);
      menuBtn.current?.focus();
    };
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [drawer]);

  const onSend = path.startsWith('/send');
  // Pages with their own main action (send, open, make a request link, verify the chain) keep the one
  // primary button; there the sidebar's New transfer is a plain button.
  const pageHasPrimary = onSend || ['/t/', '/requests', '/audit'].some((p) => path.startsWith(p));

  return (
    <div className="app" data-drawer={drawer ? '' : undefined}>
      <a className="skip" href="#main">
        Skip to content
      </a>

      <header className="topbar">
        <button ref={menuBtn} type="button" className="icon-btn" aria-label="Menu" aria-expanded={drawer} aria-controls="sidebar" onClick={() => setDrawer((d) => !d)}>
          {drawer ? <IconX /> : <IconMenu />}
        </button>
        <Link to="/" className="brand" aria-label="Seyf, inbox">
          <Logo />
        </Link>
        <Link to="/send" className="icon-btn" aria-label="New transfer">
          <IconPlus />
        </Link>
      </header>

      <aside className="side" id="sidebar" ref={side} aria-label="Sidebar">
        <Link to="/" className="brand side-brand" aria-label="Seyf, inbox">
          <Logo />
        </Link>
        <Link to="/send" current={onSend} className={`btn btn-block side-cta ${pageHasPrimary ? 'btn-secondary' : 'btn-primary'}`}>
          <IconPlus /> New transfer
        </Link>
        <nav className="side-nav" aria-label="Main">
          <NavItem to="/" icon={<IconInbox />} label="Inbox" path={path} />
          <NavItem to="/drive" icon={<IconDrive />} label="My files" path={path} />
          <NavItem to="/sent" icon={<IconOutbox />} label="Sent" path={path} />
          <NavItem to="/requests" icon={<IconUpload />} label="File requests" path={path} />
          <div className="nav-section" aria-hidden="true">
            People and keys
          </div>
          <NavItem to="/contacts" icon={<IconUsers />} label="Contacts" path={path} />
          <NavItem to="/guardian-requests" icon={<IconKey />} label="Guardian requests" path={path} />
          {isApprover ? <NavItem to="/approvals" icon={<IconCheck />} label="Approvals" path={path} /> : null}
          {isAuditor ? <NavItem to="/audit" icon={<IconLedger />} label="Audit log" path={path} /> : null}
          {isAdmin ? <NavItem to="/admin" icon={<IconShield />} label="Administration" path={path} /> : null}
        </nav>
        <div className="side-foot">
          <Link to="/settings/security" className="side-status">
            <IconLock /> End-to-end encrypted
          </Link>
          <AccountMenu placement="up" />
        </div>
      </aside>
      <div className="scrim" aria-hidden="true" onClick={() => setDrawer(false)} />

      <div className="main">
        {anchor.status === 'changed' ? (
          <div className="banner-loud" role="alert">
            <IconAlert />
            <div>
              <strong>The server’s audit history changed.</strong>{' '}
              <span>
                Entry #{anchor.seq}, which this device saw earlier, {anchor.detail}. Someone with database or server access may have rewritten or truncated the log.
                Tell your security team, and do not rely on the audit log until it is explained.
              </span>
            </div>
          </div>
        ) : null}
        <main className="content" id="main" tabIndex={-1}>
          {children}
        </main>
      </div>
    </div>
  );
}
