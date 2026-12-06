import { useEffect, useRef, useState, type ReactNode } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { signOut } from '../lib/auth';
import { useApp } from '../lib/context';
import { usePath } from '../lib/router';
import {
  IconAlert,
  IconCheck,
  IconChevronRight,
  IconDrive,
  IconInbox,
  IconKey,
  IconUpload,
  IconLedger,
  IconLogout,
  IconOutbox,
  IconSend,
  IconShield,
  IconUsers,
} from './Icons';
import { AppDownload } from './AppDownload';
import { useReveal, useShellIntro } from './reveal';
import { NavTools } from './NavTools';
import { Link } from './ui';

/* Layout from the Vision UI dashboard (Figma): floating sidebar with a spaced word mark, icon-tile
   nav items, a section label and a help card at the bottom; a breadcrumb navbar over the content. */

/* On the mobile dock the lime pill is one element shared by all items (layoutId): when the page changes
   it slides from the old item to the new one on a bouncy spring. Wider screens hide it in CSS. */
const PILL_SPRING = { type: 'spring', duration: 0.6, bounce: 0.25 } as const;

function NavItem({ to, icon, label, path, extra }: { to: string; icon: ReactNode; label: string; path: string; extra?: boolean }) {
  const current = to === '/' ? path === '/' || path === '/recent' || path.startsWith('/t/') : path.startsWith(to);
  const still = useReducedMotion();
  return (
    <Link to={to} current={current} aria-label={label} className={extra ? 'nav-item nav-extra' : 'nav-item'}>
      {current ? <motion.span layoutId="dock-pill" className="dock-pill" aria-hidden="true" transition={still ? { duration: 0 } : PILL_SPRING} /> : null}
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
  ['/install', 'Get the app'],
  ['/recent', 'Recent files'],
  ['/t/', 'Transfer'],
];
const pageTitle = (path: string) => TITLES.find(([p]) => path.startsWith(p))?.[1] ?? 'Inbox';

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
  // phones: the sidebar is a glass dock at the bottom; "More" opens the rest in a glass card above it
  const [more, setMore] = useState(false);
  useEffect(() => setMore(false), [path]);
  useEffect(() => {
    if (!more) return;
    const away = (e: PointerEvent) => {
      if (!(e.target as Element).closest('[data-dock]')) setMore(false);
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setMore(false);
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [more]);
  useReveal(content, path);

  return (
    <div className="app" ref={app}>
      <aside className="sidenav" ref={rail} data-dock="">
        <Link to="/" className="sidenav-brand" aria-label="Seyf, inbox">
          SEYF
        </Link>
        <hr className="sidenav-hr" />
        <nav className="sidenav-nav" aria-label="Main">
          <NavItem to="/" icon={<IconInbox />} label="Inbox" path={path} />
          <NavItem to="/drive" icon={<IconDrive />} label="My files" path={path} />
          <NavItem to="/sent" icon={<IconOutbox />} label="Sent" path={path} />
          <NavItem to="/send" icon={<IconSend />} label="New transfer" path={path} />
          <NavItem to="/requests" icon={<IconUpload />} label="File requests" path={path} extra />
          <div className="nav-section">Trust</div>
          <NavItem to="/contacts" icon={<IconUsers />} label="Contacts & keys" path={path} extra />
          <NavItem to="/guardian-requests" icon={<IconKey />} label="Guardian requests" path={path} extra />
          {isApprover ? <NavItem to="/approvals" icon={<IconCheck />} label="Approvals" path={path} extra /> : null}
          {isAuditor ? <NavItem to="/audit" icon={<IconLedger />} label="Audit log" path={path} extra /> : null}
          {isAdmin ? <NavItem to="/admin" icon={<IconShield />} label="Administration" path={path} extra /> : null}
        </nav>
        <button type="button" className="dock-more" aria-expanded={more} aria-controls="dock-sheet" aria-label="More" onClick={() => setMore((m) => !m)}>
          <i />
          <i />
          <i />
        </button>
        <nav id="dock-sheet" className="dock-sheet" data-open={more ? '' : undefined} aria-label="More">
          {[
            { to: '/requests', icon: <IconUpload />, label: 'File requests', show: true },
            { to: '/contacts', icon: <IconUsers />, label: 'Contacts & keys', show: true },
            { to: '/guardian-requests', icon: <IconKey />, label: 'Guardian requests', show: true },
            { to: '/approvals', icon: <IconCheck />, label: 'Approvals', show: isApprover },
            { to: '/audit', icon: <IconLedger />, label: 'Audit log', show: isAuditor },
            { to: '/admin', icon: <IconShield />, label: 'Administration', show: isAdmin },
          ]
            .filter((r) => r.show)
            .map((r) => (
              <Link key={r.to} to={r.to} current={path.startsWith(r.to)} className="sheet-row">
                <span className="nav-icon" aria-hidden="true">
                  {r.icon}
                </span>
                <span>{r.label}</span>
                <IconChevronRight />
              </Link>
            ))}
          <button type="button" className="sheet-row sheet-out" onClick={() => void signOut()}>
            <span className="nav-icon" aria-hidden="true">
              <IconLogout />
            </span>
            <span>Sign out</span>
          </button>
        </nav>
      </aside>

      <div className="main">
        <header className="navbar" ref={topbar}>
          <div className="nav-crumbs">
            <div className="crumb">Seyf</div>
            <div className="crumb-title">{title}</div>
          </div>
          <div className="navbar-right">
            <AppDownload />
            <NavTools name={name} ownFp={ownFp} />
          </div>
        </header>
        {anchor.status === 'changed' ? (
          <div className="banner-loud" role="alert">
            <IconAlert />
            <div>
              The server’s audit history changed.{' '}
              <span className="sub">
                Entry #{anchor.seq}, which this device saw earlier, {anchor.detail}. Someone with database or server access may have rewritten or truncated the
                log. Tell your security team; do not rely on the audit log until it is explained.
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
