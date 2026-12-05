import type { ReactNode } from 'react';
import { signOut } from '../lib/auth';
import { useApp } from '../lib/context';
import { usePath } from '../lib/router';
import {
  BrandMark,
  IconAlert,
  IconChain,
  IconDevice,
  IconDrive,
  IconInbox,
  IconLedger,
  IconLock,
  IconLogout,
  IconMoon,
  IconOutbox,
  IconSend,
  IconShield,
  IconSun,
  IconUsers,
} from './Icons';
import { Link, initials } from './ui';

function NavItem({ to, icon, children, path }: { to: string; icon: ReactNode; children: ReactNode; path: string }) {
  const current = to === '/' ? path === '/' || path.startsWith('/t/') : path.startsWith(to);
  return (
    <Link to={to} current={current}>
      {icon}
      <span>{children}</span>
    </Link>
  );
}

function AnchorStatus() {
  const { anchor } = useApp();
  switch (anchor.status) {
    case 'ok':
      return (
        <span className="status-item ok" title="The audit entry this device remembered from an earlier visit still has the same hash.">
          <IconChain /> Audit anchor #{anchor.seq} matches
        </span>
      );
    case 'first':
      return (
        <span className="status-item" title="This device has not remembered an audit head yet; it records one now and checks it next time.">
          <IconChain /> Audit anchor recorded on this device
        </span>
      );
    case 'changed':
      return (
        <span className="status-item bad">
          <IconAlert /> Audit history changed
        </span>
      );
    case 'error':
      return (
        <span className="status-item">
          <IconChain /> Audit anchor not checked
        </span>
      );
    default:
      return (
        <span className="status-item">
          <span className="spinner" aria-hidden="true" /> Checking audit anchor…
        </span>
      );
  }
}

export function Shell({ children }: { children: ReactNode }) {
  const { me, ownFp, isAuditor, isAdmin, anchor, theme, toggleTheme } = useApp();
  const path = usePath();
  const name = me.displayName || me.email;

  return (
    <div className="app">
      <aside className="sidebar">
        <Link to="/" className="brand">
          <BrandMark className="brand-mark" />
          <span>
            <div className="brand-name">Seyf</div>
            <div className="brand-sub">Browser-encrypted exchange</div>
          </span>
        </Link>

        <nav className="nav" aria-label="Main">
          <NavItem to="/" icon={<IconInbox />} path={path}>
            Inbox
          </NavItem>
          <NavItem to="/drive" icon={<IconDrive />} path={path}>
            My files
          </NavItem>
          <NavItem to="/sent" icon={<IconOutbox />} path={path}>
            Sent
          </NavItem>
          <NavItem to="/send" icon={<IconSend />} path={path}>
            New transfer
          </NavItem>
          <div className="nav-label">Trust</div>
          <NavItem to="/contacts" icon={<IconUsers />} path={path}>
            Contacts &amp; keys
          </NavItem>
          {isAuditor ? (
            <NavItem to="/audit" icon={<IconLedger />} path={path}>
              Audit log
            </NavItem>
          ) : null}
          {isAdmin ? (
            <NavItem to="/admin" icon={<IconShield />} path={path}>
              Administration
            </NavItem>
          ) : null}
        </nav>

        <div className="sidebar-foot">
          <div className="device-card">
            <div className="who">
              <div className="avatar" aria-hidden="true">
                {initials(name)}
              </div>
              <div className="who-text">
                <div className="who-name">{name}</div>
                <div className="who-mail">{me.email}</div>
              </div>
            </div>
            <div className="fp-mini" title="Your key fingerprint (derived on this device)">
              {ownFp.split(' ').slice(0, 3).join(' ')} …
            </div>
          </div>
          <div className="foot-actions">
            <button type="button" className="icon-btn" onClick={toggleTheme} aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'} title="Theme">
              {theme === 'dark' ? <IconSun /> : <IconMoon />}
            </button>
            <button type="button" className="icon-btn" onClick={() => void signOut()} aria-label="Sign out" title="Sign out">
              <IconLogout />
            </button>
          </div>
        </div>
      </aside>

      <div className="main">
        {anchor.status === 'changed' ? (
          <div className="banner-loud" role="alert">
            <IconAlert />
            <div>
              The server’s audit history changed.{' '}
              <span className="sub">
                Entry #{anchor.seq}, which this device saw earlier, {anchor.detail}. Someone with database or server access may have
                rewritten or truncated the log. Tell your security team; do not rely on the audit log until it is explained.
              </span>
            </div>
          </div>
        ) : null}
        <div className="topbar">
          <div className="status-strip">
            <span className="status-item ok">
              <IconLock /> Encrypted and decrypted in this browser
            </span>
            <span className="status-item ok">
              <IconDevice /> Keys stored on this device
            </span>
            <AnchorStatus />
          </div>
          <Link to="/send" className="btn btn-primary btn-sm">
            <IconSend /> Send a file
          </Link>
        </div>
        <main className="content">{children}</main>
      </div>
    </div>
  );
}
