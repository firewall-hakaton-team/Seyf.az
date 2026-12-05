import { useEffect, useRef, useState } from 'react';
import {
  fromB64,
  parseRecoveryCode,
  randomUuidV4,
  recoverWithGuardians,
  recoveryRequestCode,
  recoveryRequestKeys,
  SeyfCryptoError,
  toB64,
  unwrapBackup,
  verifyKeyRecord,
  type IdentityKeys,
} from '@seyf/crypto';
import type { RecoveryRequestStatus } from '@seyf/contracts';
import type { Base } from '../App';
import { CheckField, type FieldState } from '../components/feedback';
import { BrandMark } from '../components/Icons';
import { Banner, Button, Fingerprint } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { signOut } from '../lib/auth';
import { zero } from '../lib/bytes';

async function saveKeys(base: Base, keys: IdentityKeys): Promise<void> {
  const now = new Date().toISOString();
  await base.db.saveKeysAndPin(
    { userId: keys.userId, edPk: keys.edPk, edSk: keys.edSk, xPk: keys.xPk, xSk: keys.xSk, storedAt: now },
    { userId: keys.userId, edPk: keys.edPk, xPk: keys.xPk, pinnedAt: now, source: 'recovered' },
  );
}

export function RecoverPage({ base, why, onDone }: { base: Base; why: 'no-local-keys' | 'mismatch'; onDone: (k: IdentityKeys) => void }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ title: string; text: string } | null>(null);
  const [refused, setRefused] = useState(0); // the field shakes again on each refused try
  // Shape only (26 Crockford characters once normalised); the code itself is decoded on submit.
  const norm = code.toUpperCase().replace(/[\s-]/g, '').replace(/[IL]/g, '1').replace(/O/g, '0');
  const complete = /^[0-9A-HJKMNP-TV-Z]{26}$/.test(norm);
  const field: FieldState = refused && !complete ? 'error' : complete && !error ? 'ok' : refused && error ? 'error' : 'idle';

  const restore = async () => {
    setBusy(true);
    setError(null);
    let raw: Uint8Array | null = null;
    try {
      try {
        raw = parseRecoveryCode(code);
      } catch {
        setRefused((n) => n + 1);
        return;
      }
      const server = await api.myKeys();
      const record = verifyKeyRecord(fromB64(server.keyRecord), fromB64(server.krSig), base.me.userId);
      // unwrapBackup decrypts, re-derives both public keys and requires them to equal the record.
      const keys = unwrapBackup(fromB64(server.backup), raw, record);
      await saveKeys(base, keys);
      setCode('');
      onDone(keys);
    } catch (e) {
      if (e instanceof SeyfCryptoError && e.code === 'BAD_BACKUP') {
        setRefused((n) => n + 1);
        setError({
          title: 'Wrong code or damaged backup',
          text: 'The backup did not open with this code. No new keys were created. Check the code and try again.',
        });
      } else if (
        e instanceof SeyfCryptoError &&
        (e.code === 'OWN_KEY_MISMATCH' || e.code === 'BAD_SIGNATURE' || e.code === 'BAD_KEY_RECORD' || e.code === 'USER_ID_MISMATCH')
      ) {
        setError({
          title: 'The server’s key record does not match the backup',
          text: 'Restoring was stopped. Your backup and the public key the server holds for you disagree. Contact your security team.',
        });
      } else if (e instanceof ApiError && e.status === 404) {
        setError({
          title: 'No backup on the server',
          text: 'The server has no keys for your account. Sign out and in again to set up new keys.',
        });
      } else {
        setError({
          title: 'Could not restore your keys',
          text: 'Something went wrong. No keys were changed.',
        });
      }
    } finally {
      zero(raw);
      setBusy(false);
    }
  };

  return (
    <div className="gate">
      <div className="gate-head">
        <BrandMark className="brand-mark" />
        <div>
          <div className="brand-name">Restore your keys</div>
          <div className="muted small">{base.me.email}</div>
        </div>
        <span className="spacer" />
        <Button variant="ghost" size="sm" onClick={() => void signOut()}>
          Sign out
        </Button>
      </div>

      <form
        className="card"
        onSubmit={(e) => {
          e.preventDefault();
          void restore();
        }}
      >
        <div className="card-body stack">
          <h2>{why === 'mismatch' ? 'Replace this device’s keys' : 'Your keys are not in this browser'}</h2>
          <p className="muted">
            {why === 'mismatch'
              ? 'Enter the recovery code for your current keys.'
              : 'Keys stay in the browser that created them. A private window or cleared site data loses them. Enter your recovery code to bring them back.'}
          </p>
          <label className="field">
            <span className="field-label">Recovery code</span>
            <CheckField
              state={field}
              attempt={refused}
              hint={
                field === 'error' && !complete
                  ? 'Not a full code yet: it has 26 characters, in groups of four'
                  : field === 'error'
                    ? 'This code did not open your backup'
                    : field === 'ok'
                    ? 'A complete code. It is checked against your backup here, in this browser.'
                    : 'Dashes and spaces are optional'
              }
            >
              <input
                className="input mono"
                value={code}
                onChange={(e) => {
                  setCode(e.target.value);
                  setError(null);
                }}
                placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XX"
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="characters"
                spellCheck={false}
                aria-invalid={field === 'error' || undefined}
              />
            </CheckField>
          </label>
          {error ? (
            <Banner tone="danger" title={error.title}>
              {error.text}
            </Banner>
          ) : null}
        </div>
        <div className="card-foot row">
          <span className="spacer" />
          <button type="submit" className="btn btn-primary" disabled={busy || code.trim().length < 20}>
            {busy ? <span className="spinner" aria-hidden="true" /> : null}
            Restore keys
          </button>
        </div>
      </form>

      {why === 'no-local-keys' ? <GuardianRecovery base={base} onDone={onDone} /> : null}
    </div>
  );
}

const POLL_MS = 4000;

/** docs/crypto-spec.md section 15: a one-time request key, a code to read to guardians, restore after 3 approvals. */
function GuardianRecovery({ base, onDone }: { base: Base; onDone: (k: IdentityKeys) => void }) {
  const pair = useRef<{ pk: Uint8Array; sk: Uint8Array } | null>(null);
  const [req, setReq] = useState<RecoveryRequestStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);

  // The private half lives only in this page's memory: wipe it when the page goes away.
  useEffect(() => () => zero(pair.current?.sk ?? null), []);

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      if (stale) {
        const old = await api.myRecovery().catch(() => null);
        if (old) await api.cancelRecovery(old.requestId);
        setStale(false);
      }
      const k = recoveryRequestKeys();
      const requestId = randomUuidV4();
      const r = await api.createRecovery({ requestId, requestPk: toB64(k.pk) });
      zero(pair.current?.sk ?? null);
      pair.current = k;
      setReq(r);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) setError('You have no guardians. Use your recovery code instead.');
      else if (e instanceof ApiError && e.status === 409) {
        setStale(true);
        setError('A request is already open, from another tab or device. Its key is not in this page, so start a new one.');
      } else setError('The request could not be sent.');
    } finally {
      setBusy(false);
    }
  };

  const cancel = async () => {
    if (!req) return;
    await api.cancelRecovery(req.requestId).catch(() => undefined);
    zero(pair.current?.sk ?? null);
    pair.current = null;
    setReq(null);
  };

  const restore = async (r: RecoveryRequestStatus) => {
    const k = pair.current;
    if (!k) return;
    const rel = await api.recoveryShares(r.requestId);
    const server = await api.myKeys();
    const record = verifyKeyRecord(fromB64(server.keyRecord), fromB64(server.krSig), base.me.userId);
    const keys = recoverWithGuardians({
      requestId: r.requestId,
      requestPk: k.pk,
      requestSk: k.sk,
      setupId: rel.setupId,
      record,
      guardianBackup: fromB64(rel.guardianBackup),
      releasedShares: rel.releasedShares.map(fromB64),
    });
    await saveKeys(base, keys);
    zero(k.sk);
    pair.current = null;
    onDone(keys);
  };

  // Poll until three guardians approved, then restore.
  useEffect(() => {
    if (!req) return;
    let alive = true;
    let restoring = false;
    const tick = async () => {
      if (restoring) return;
      try {
        const r = await api.myRecovery();
        if (!alive) return;
        setReq(r);
        if (r.released) {
          restoring = true;
          await restore(r);
        }
      } catch (e) {
        if (!alive) return;
        alive = false;
        if (e instanceof SeyfCryptoError) setError('The released shares did not rebuild your keys. Ask your guardians again or use your recovery code.');
        else if (e instanceof ApiError && (e.status === 404 || e.status === 410)) setError('The request was cancelled or has expired.');
        else setError('Could not restore your keys. No keys were changed.');
        setReq(null);
      }
    };
    const t = window.setInterval(() => void tick(), POLL_MS);
    return () => {
      alive = false;
      window.clearInterval(t);
    };
  }, [req?.requestId]);

  const code = req ? recoveryRequestCode(req.requestId, fromB64(req.requestPk)) : null;

  return (
    <section className="card guardian-recover">
      <div className="card-body stack">
        <h2>No recovery code? Ask your guardians</h2>
        {req && code ? (
          <>
            <p className="muted">Call three of your guardians and read them this code. Each one types it in Seyf and approves.</p>
            <div className="recovery-request-code mono" aria-label="Request code">
              {code}
            </div>
            <p className="strong" aria-live="polite">
              {req.approvals} of {req.threshold} guardians approved
            </p>
            <p className="muted small">Keep this page open: the key that receives the shares lives only here. Expires {new Date(req.expiresAt).toLocaleString()}.</p>
          </>
        ) : (
          <p className="muted">If you set up guardians, any three of them can help you restore your keys on this device.</p>
        )}
        {error ? <Banner tone="danger" title={error} /> : null}
      </div>
      <div className="card-foot row">
        <span className="spacer" />
        {req ? (
          <Button variant="ghost" onClick={() => void cancel()}>
            Cancel request
          </Button>
        ) : (
          <Button busy={busy} onClick={() => void start()}>
            {stale ? 'Start a new request' : 'Ask my guardians'}
          </Button>
        )}
      </div>
    </section>
  );
}
