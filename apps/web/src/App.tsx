import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { MeResponse } from '@seyf/contracts';
import { ready, type IdentityKeys } from '@seyf/crypto';
import { ROLES } from '@seyf/contracts';
import { IconAlert, IconLock, IconRefresh, Logo } from './components/Icons';
import { Shell } from './components/Shell';
import { Banner, Button, More } from './components/ui';
import { api, ApiError, setAuditHeadObserver } from './lib/api';
import { completeSignIn, probeSignIn, session, signIn, signOut, wasProbed, wasSignedIn, type Session } from './lib/auth';
import { bootAction } from './lib/bootauth';
import { Ctx, type AnchorState, type AppCtx } from './lib/context';
import { UserDb, type AuditHeadMemo } from './lib/db';
import { isLoggedKey, TransparencyError } from './lib/transparency';
import { navigate, parseRoute, useRoute } from './lib/router';
import { useTheme, type ThemePref } from './lib/theme';
import { dropKeys, holdKeys, ownFingerprint, unlock } from './lib/vault';
import { setSessionEndHandler, type EndReason } from './lib/wipe';
import { AdminPage } from './pages/Admin';
import { ApprovalsPage } from './pages/Approvals';
import { AuditPage } from './pages/Audit';
import { ContactsPage } from './pages/Contacts';
import { DrivePage } from './pages/Drive';
import { GuestPage } from './pages/Guest';
import { RequestUploadPage } from './pages/RequestUpload';
import { RequestsPage } from './pages/Requests';
import { InboxPage } from './pages/Inbox';
import { OnboardingPage } from './pages/Onboarding';
import { OpenPage } from './pages/Open';
import { RecoverPage } from './pages/Recover';
import { GuardianRequestsPage } from './pages/GuardianRequests';
import { SendPage } from './pages/Send';
import { SignInPage } from './pages/SignIn';
import { SentPage } from './pages/Sent';
import { SettingsPage } from './pages/Settings';

export interface Base {
  session: Session;
  me: MeResponse;
  db: UserDb;
}

type Phase =
  | { k: 'boot'; msg: string }
  | { k: 'error'; title: string; detail: string }
  | { k: 'onboarding'; base: Base; deviceHasKeys: boolean }
  | { k: 'recover'; base: Base; why: 'no-local-keys' | 'mismatch' }
  | { k: 'mismatch'; base: Base; detail: string }
  | { k: 'ready'; base: Base; keys: IdentityKeys }
  | { k: 'signin' }
  | { k: 'ended'; reason: EndReason };

async function checkAnchor(remembered: AuditHeadMemo | undefined): Promise<AnchorState> {
  // seq 0 is the empty chain (no event yet): nothing to compare against.
  if (!remembered || remembered.seq < 1) return { status: 'first' };
  try {
    const h = await api.auditHead(remembered.seq);
    if (h.seq === remembered.seq && h.hash === remembered.hash) return { status: 'ok', seq: remembered.seq };
    return { status: 'changed', seq: remembered.seq, detail: 'now has a different hash' };
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return { status: 'changed', seq: remembered.seq, detail: 'no longer exists' };
    return { status: 'error' };
  }
}

export function App() {
  // A guest link is opened without an account: no sign-in, no keys, no local database.
  const route = parseRoute(location.pathname);
  if (route.name === 'guest') return <GuestPage linkId={route.linkId} />;
  if (route.name === 'request-upload') return <RequestUploadPage requestId={route.requestId} />;
  return <MemberApp />;
}

function MemberApp() {
  const [phase, setPhase] = useState<Phase>({ k: 'boot', msg: 'Starting…' });
  const [anchor, setAnchor] = useState<AnchorState>({ status: 'checking' });
  const [theme, setTheme] = useTheme();
  const started = useRef(false);

  useEffect(() => {
    setSessionEndHandler((reason) => {
      dropKeys();
      setAuditHeadObserver(null);
      setPhase({ k: 'ended', reason });
      if (reason !== 'signed-out') window.setTimeout(() => void signIn(location.pathname), 1500);
    });
  }, []);

  const boot = useCallback(async () => {
    try {
      if (__SEYF_HARNESS__) {
        const h = await import('./harness/harness');
        h.harnessBoot();
      }
      const action = bootAction({ isCallback: parseRoute(location.pathname).name === 'callback', hasSession: !!session(), signedInBefore: wasSignedIn(), probed: wasProbed() });
      if (action === 'callback') {
        const r = await completeSignIn();
        history.replaceState(null, '', r.returnTo);
        if (!r.ok) {
          setPhase({ k: 'signin' });
          return;
        }
      } else if (action === 'signin') {
        setPhase({ k: 'signin' });
        return;
      } else if (action === 'probe') {
        await probeSignIn(location.pathname);
        if (__SEYF_HARNESS__) setPhase({ k: 'signin' });
        return;
      } else if (action === 'resume') {
        await signIn(location.pathname);
        return;
      }
      const s = session();
      if (!s) throw new Error('no session');

      setPhase({ k: 'boot', msg: 'Starting encryption engine…' });
      await ready();

      setPhase({ k: 'boot', msg: 'Loading your account…' });
      const me = await api.me();
      if (me.userId !== s.sub) {
        setPhase({ k: 'error', title: 'Account mismatch', detail: 'The server returned a different user than the one signed in.' });
        return;
      }
      const db = await UserDb.open(me.userId);
      const base: Base = { session: s, me, db };

      // Audit anchor: compare the head remembered from an earlier visit, then keep the newest one seen.
      const remembered = await db.getAuditHead();
      let storedSeq = remembered?.seq ?? -1;
      setAuditHeadObserver((seq, hash) => {
        if (seq <= storedSeq) return;
        storedSeq = seq;
        void db.setAuditHead({ seq, hash, seenAt: new Date().toISOString() });
      });
      void checkAnchor(remembered).then(setAnchor);

      if (!me.hasKeys) {
        const local = await db.getKeys();
        setPhase({ k: 'onboarding', base, deviceHasKeys: !!local });
        return;
      }
      setPhase({ k: 'boot', msg: 'Checking your keys…' });
      const server = await api.myKeys();
      const r = await unlock(db, me.userId, server);
      if (r.ok) {
        // Key transparency (#27): the newest logged key for me must be the one this device holds.
        let ownLogged = true;
        try {
          ownLogged = await isLoggedKey(db, me.userId, server.keyRecord);
        } catch (e) {
          if (e instanceof TransparencyError) {
            setPhase({ k: 'mismatch', base, detail: e.message });
            return;
          }
          throw e;
        }
        if (!ownLogged) {
          setPhase({ k: 'mismatch', base, detail: 'The key transparency log shows a key for you that this device did not create.' });
          return;
        }
        holdKeys(r.keys);
        setPhase({ k: 'ready', base, keys: r.keys });
        const route = parseRoute(location.pathname).name;
        if (route === 'onboarding' || route === 'recover') navigate('/', { replace: true });
      } else if (r.reason === 'no-local-keys') {
        setPhase({ k: 'recover', base, why: 'no-local-keys' });
      } else {
        setPhase({ k: 'mismatch', base, detail: r.detail });
      }
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return; // session-end handler takes over
      setPhase({
        k: 'error',
        title: 'Seyf could not start',
        detail: e instanceof ApiError ? `The server answered ${e.status} ${e.code}.` : e instanceof Error ? e.message : 'Unknown error.',
      });
    }
  }, []);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void boot();
  }, [boot]);

  const onKeysReady = useCallback((base: Base, keys: IdentityKeys) => {
    holdKeys(keys);
    setPhase({ k: 'ready', base, keys });
    navigate('/', { replace: true });
  }, []);

  switch (phase.k) {
    case 'boot':
      return <BootSkeleton msg={phase.msg} />;
    case 'signin':
      return <SignInPage />;
    case 'ended':
      return (
        <Splash title={phase.reason === 'signed-out' ? 'Signed out' : 'Your session ended'} msg="Keys and open files were cleared from memory." icon={<IconLock />}>
          {phase.reason !== 'signed-out' ? (
            <Button variant="primary" onClick={() => void signIn(location.pathname)}>
              Sign in again
            </Button>
          ) : (
            <Button variant="primary" onClick={() => setPhase({ k: 'signin' })}>
              Sign in
            </Button>
          )}
        </Splash>
      );
    case 'error':
      return (
        <Splash title={phase.title} msg={phase.detail} icon={<IconAlert />} tone="danger">
          <Button variant="primary" onClick={() => location.reload()}>
            <IconRefresh /> Try again
          </Button>
        </Splash>
      );
    case 'onboarding':
      return <OnboardingPage base={phase.base} deviceHasKeys={phase.deviceHasKeys} onDone={(k) => onKeysReady(phase.base, k)} onNeedRecovery={() => setPhase({ k: 'recover', base: phase.base, why: 'no-local-keys' })} />;
    case 'recover':
      return <RecoverPage base={phase.base} why={phase.why} onDone={(k) => onKeysReady(phase.base, k)} />;
    case 'mismatch':
      return <KeyMismatch detail={phase.detail} onRecover={() => setPhase({ k: 'recover', base: phase.base, why: 'mismatch' })} />;
    case 'ready':
      return <Ready base={phase.base} keys={phase.keys} anchor={anchor} theme={theme} setTheme={setTheme} />;
  }
}

function Ready({ base, keys, anchor, theme, setTheme }: { base: Base; keys: IdentityKeys; anchor: AnchorState; theme: ThemePref; setTheme: (t: ThemePref) => void }) {
  const route = useRoute();
  const ctx = useMemo<AppCtx>(
    () => ({
      session: base.session,
      me: base.me,
      db: base.db,
      keys,
      ownFp: ownFingerprint(),
      isAuditor: base.session.roles.includes(ROLES.AUDITOR),
      isAdmin: base.session.roles.includes(ROLES.ADMIN),
      isApprover: base.session.roles.includes(ROLES.APPROVER),
      anchor,
      theme,
      setTheme,
    }),
    [base, keys, anchor, theme, setTheme],
  );

  let page: ReactNode;
  switch (route.name) {
    case 'inbox':
    case 'onboarding':
    case 'recover':
    case 'callback':
      page = <InboxPage />;
      break;
    case 'sent':
      page = <SentPage />;
      break;
    case 'send':
      page = <SendPage />;
      break;
    case 'transfer':
      page = <OpenPage key={route.id} transferId={route.id} />;
      break;
    case 'requests':
      page = <RequestsPage />;
      break;
    case 'contacts':
      page = <ContactsPage />;
      break;
    case 'guardian-requests':
      page = <GuardianRequestsPage />;
      break;
    case 'drive':
      page = <DrivePage dirId={route.dirId} />;
      break;
    case 'settings':
      page = <SettingsPage section={route.section} />;
      break;
    case 'audit':
      page = ctx.isAuditor ? <AuditPage /> : <NotFound title="Auditors only" text="The audit log is available to users with the auditor role." />;
      break;
    case 'approvals':
      page = ctx.isApprover ? <ApprovalsPage /> : <NotFound title="Approvers only" text="This page is available to users with the approver role." />;
      break;
    case 'admin':
      page = ctx.isAdmin ? <AdminPage /> : <NotFound title="Administrators only" text="This page is available to users with the admin role." />;
      break;
    default:
      page = <NotFound title="Page not found" text="That address does not match any page." />;
  }

  return (
    <Ctx.Provider value={ctx}>
      <Shell>{page}</Shell>
    </Ctx.Provider>
  );
}

function NotFound({ title, text }: { title: string; text: string }) {
  return (
    <div className="card card-pad">
      <div className="empty">
        <div className="empty-icon">
          <IconAlert />
        </div>
        <h3>{title}</h3>
        <p>{text}</p>
        <Button onClick={() => navigate('/')}>Back to inbox</Button>
      </div>
    </div>
  );
}

/** What shows while Seyf starts: the frame of the app, static, with the step for screen readers. No animation. */
function BootSkeleton({ msg }: { msg: string }) {
  return (
    <div className="boot" aria-busy="true">
      <p className="sr-only" role="status">
        {msg}
      </p>
      <div className="boot-side" aria-hidden="true">
        <Logo />
        <i />
        <i />
        <i />
        <i />
      </div>
      <div className="boot-main" aria-hidden="true">
        <i className="boot-title" />
        <i className="boot-block" />
      </div>
    </div>
  );
}

export function Splash({ title, msg, busy, icon, tone, children }: { title: string; msg: string; busy?: boolean; icon?: ReactNode; tone?: 'danger'; children?: ReactNode }) {
  return (
    <div className="splash">
      <div className="splash-inner" role={tone === 'danger' ? 'alert' : 'status'}>
        <Logo className="splash-logo" />
        {icon ? <div className={`empty-icon ${tone ?? ''}`}>{icon}</div> : null}
        <h1>{title}</h1>
        <p>{msg}</p>
        {busy ? <span className="spinner lg" aria-hidden="true" /> : null}
        {children ? <div className="row splash-actions">{children}</div> : null}
      </div>
    </div>
  );
}

function KeyMismatch({ detail, onRecover }: { detail: string; onRecover: () => void }) {
  return (
    <div className="gate">
      <div className="gate-head">
        <Logo />
      </div>
      <div className="card">
        <div className="card-body stack">
          <Banner tone="danger" title="Your keys do not match. Seyf is locked on this device">
            {detail}
          </Banner>
          <p>The server holds a different public key for you than this device pinned. Sending and opening are blocked.</p>
          <More label="What to do">
            <p className="muted small">If your keys were reset and you set up new ones elsewhere, restore with the new recovery code. Otherwise, contact your security team.</p>
          </More>
        </div>
        <div className="card-foot row">
          <Button variant="primary" onClick={onRecover}>
            Restore with recovery code
          </Button>
          <span className="spacer" />
          <Button variant="ghost" onClick={() => void signOut()}>
            Sign out
          </Button>
        </div>
      </div>
    </div>
  );
}
