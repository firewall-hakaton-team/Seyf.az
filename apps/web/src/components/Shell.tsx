import { useRef, type ReactNode } from 'react';
import { signOut } from '../lib/auth';
import { useApp } from '../lib/context';
import { usePath } from '../lib/router';
import { IconAlert, IconChain, IconCheck, IconDevice, IconDrive, IconInbox, IconKey, IconUpload, IconLedger, IconLock, IconLogout, IconOutbox, IconSend, IconShield, IconShieldCheck, IconUsers } from './Icons';
import { useReveal, useShellIntro } from './reveal';
import { Link, initials } from './ui';

/* Layout from the Vision UI dashboard (Figma): floating sidebar with a spaced word mark, icon-tile
   nav items, a section label and a help card at the bottom; a breadcrumb navbar over the content. */

function NavItem({ to, icon, label, path }: { to: string; icon: ReactNode; label: string; path: string }) {
  const current = to === '/' ? path === '/' || path.startsWith('/t/') : path.startsWith(to);
  return (
    <Link to={to} current={current} className="nav-item">
      <span className="nav-icon" aria-hidden="true">
        {icon}
      </span>
      <span className="nav-label">{label}</span>
    </Link>
  );
}

const TITLES: [string, string][] = [
  ['/drive', 'My files'],
  ['/sent', 'Sent'],
  ['/send', 'New transfer'],
  ['/requests', 'File requests'],
  ['/approvals', 'Approvals'],
  ['/contacts', 'Contacts & keys'],
  ['/guardian-requests', 'Guardian requests'],
  ['/audit', 'Audit log'],
  ['/admin', 'Administration'],
  ['/t/', 'Transfer'],
];
const pageTitle = (path: string) => TITLES.find(([p]) => path.startsWith(p))?.[1] ?? 'Inbox';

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
          <IconChain /> Audit anchor recorded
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
  const { me, ownFp, isAuditor, isAdmin, isApprover, anchor } = useApp();
  const path = usePath();
  const name = me.displayName || me.email;
  const title = pageTitle(path);
  const app = useRef<HTMLDivElement>(null);
  const topbar = useRef<HTMLElement>(null);
  const rail = useRef<HTMLElement>(null);
  const content = useRef<HTMLElement>(null);
  useShellIntro(app, topbar, rail);
  useReveal(content, path);

  return (
    <div className="app" ref={app}>
      <aside className="sidenav" ref={rail}>
        <Link to="/" className="sidenav-brand" aria-label="Seyf, inbox">
          SEYF <span>SECURE</span>
        </Link>
        <hr className="sidenav-hr" />
        <nav className="sidenav-nav" aria-label="Main">
          <NavItem to="/" icon={<IconInbox />} label="Inbox" path={path} />
          <NavItem to="/drive" icon={<IconDrive />} label="My files" path={path} />
          <NavItem to="/sent" icon={<IconOutbox />} label="Sent" path={path} />
          <NavItem to="/send" icon={<IconSend />} label="New transfer" path={path} />
          <NavItem to="/requests" icon={<IconUpload />} label="File requests" path={path} />
          <div className="nav-section">Trust</div>
          <NavItem to="/contacts" icon={<IconUsers />} label="Contacts & keys" path={path} />
          <NavItem to="/guardian-requests" icon={<IconKey />} label="Guardian requests" path={path} />
          {isApprover ? <NavItem to="/approvals" icon={<IconCheck />} label="Approvals" path={path} /> : null}
          {isAuditor ? <NavItem to="/audit" icon={<IconLedger />} label="Audit log" path={path} /> : null}
          {isAdmin ? <NavItem to="/admin" icon={<IconShield />} label="Administration" path={path} /> : null}
        </nav>
        <div className="help-card">
          <span className="help-icon" aria-hidden="true">
            <IconShieldCheck />
          </span>
          <b>Encrypted here</b>
          <span>Keys never leave this device</span>
          <Link to="/send" className="help-btn">
            New transfer
          </Link>
        </div>
      </aside>

      <div className="main">
        <header className="navbar" ref={topbar}>
          <div className="crumbs">
            <div className="crumb">
              <span>Seyf</span> / {title}
            </div>
            <div className="crumb-title">{title}</div>
          </div>
          <div className="navbar-right">
            <span className="status-item ok" title="Files are encrypted and decrypted in this browser.">
              <IconLock /> Encrypted in this browser
            </span>
            <span className="status-item ok" title="Your private keys are stored on this device.">
              <IconDevice /> Keys on this device
            </span>
            <AnchorStatus />
            <div className="user-chip" title={`Your key fingerprint: ${ownFp}`}>
              <div className="avatar" aria-hidden="true">
                {initials(name)}
              </div>
              <div className="who-text">
                <div className="who-name">{name}</div>
                <div className="who-mail mono">{ownFp.split(' ').slice(0, 2).join(' ')} …</div>
              </div>
            </div>
            <button type="button" className="icon-btn" onClick={() => void signOut()} aria-label="Sign out" title="Sign out">
              <IconLogout />
            </button>
          </div>
        </header>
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
        <main className="content" ref={content}>
          {children}
        </main>
      </div>
    </div>
  );
}
