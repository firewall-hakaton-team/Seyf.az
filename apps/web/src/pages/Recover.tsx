import { useState } from 'react';
import {
  fingerprint,
  formatFingerprint,
  fromB64,
  parseRecoveryCode,
  SeyfCryptoError,
  unwrapBackup,
  verifyKeyRecord,
  type IdentityKeys,
} from '@seyf/crypto';
import type { Base } from '../App';
import { BrandMark, IconKey, IconShieldCheck } from '../components/Icons';
import { Banner, Button, Fingerprint } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { signOut } from '../lib/auth';
import { zero } from '../lib/bytes';

export function RecoverPage({ base, why, onDone }: { base: Base; why: 'no-local-keys' | 'mismatch'; onDone: (k: IdentityKeys) => void }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ title: string; text: string } | null>(null);
  const [done, setDone] = useState<{ keys: IdentityKeys; fp: string } | null>(null);

  const restore = async () => {
    setBusy(true);
    setError(null);
    let raw: Uint8Array | null = null;
    try {
      try {
        raw = parseRecoveryCode(code);
      } catch {
        setError({ title: 'That is not a recovery code', text: 'A recovery code has 26 characters in groups of four, like 7V3T-5NCK-…. Check for a missing group.' });
        return;
      }
      const server = await api.myKeys();
      const record = verifyKeyRecord(fromB64(server.keyRecord), fromB64(server.krSig), base.me.userId);
      // unwrapBackup decrypts, re-derives both public keys and requires them to equal the record.
      const keys = unwrapBackup(fromB64(server.backup), raw, record);
      const now = new Date().toISOString();
      await base.db.saveKeysAndPin(
        { userId: keys.userId, edPk: keys.edPk, edSk: keys.edSk, xPk: keys.xPk, xSk: keys.xSk, storedAt: now },
        { userId: keys.userId, edPk: keys.edPk, xPk: keys.xPk, pinnedAt: now, source: 'recovered' },
      );
      setCode('');
      setDone({ keys, fp: formatFingerprint(fingerprint(keys.userId, keys.edPk, keys.xPk)) });
    } catch (e) {
      if (e instanceof SeyfCryptoError && e.code === 'BAD_BACKUP') {
        setError({ title: 'Wrong code or damaged backup', text: 'The backup did not open with this code. No new keys were created. Check the code and try again.' });
      } else if (e instanceof SeyfCryptoError && (e.code === 'OWN_KEY_MISMATCH' || e.code === 'BAD_SIGNATURE' || e.code === 'BAD_KEY_RECORD' || e.code === 'USER_ID_MISMATCH')) {
        setError({ title: 'The server’s key record does not match the backup', text: 'Restoring was stopped. Your backup and the public key the server holds for you disagree. Contact your security team.' });
      } else if (e instanceof ApiError && e.status === 404) {
        setError({ title: 'No backup on the server', text: 'The server has no keys for your account. Sign out and in again to set up new keys.' });
      } else {
        setError({ title: 'Could not restore your keys', text: 'Something went wrong. No keys were changed.' });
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

      {done ? (
        <div className="card">
          <div className="card-body">
            <div className="hero-ok">
              <div className="seal">
                <IconShieldCheck />
              </div>
              <div className="stack">
                <h2>Keys restored on this device</h2>
                <p className="muted">Your keys were checked against the public record and pinned on this device. Your fingerprint:</p>
                <Fingerprint value={done.fp} size="lg" />
              </div>
            </div>
          </div>
          <div className="card-foot row">
            <span className="spacer" />
            <Button variant="primary" onClick={() => onDone(done.keys)}>
              Open Seyf
            </Button>
          </div>
        </div>
      ) : (
        <form
          className="card"
          onSubmit={(e) => {
            e.preventDefault();
            void restore();
          }}
        >
          <div className="card-body stack">
            <h2>{why === 'mismatch' ? 'Replace this device’s keys' : 'This device has no keys yet'}</h2>
            <p className="muted">
              {why === 'mismatch'
                ? 'Enter the recovery code for your current keys. The backup is decrypted here, and its keys must match the record the server holds for you; only then is this device’s pin replaced.'
                : 'Your account has keys, but this browser does not hold them. Enter the recovery code you saved when you set up Seyf. The encrypted backup is downloaded and opened here; the code never leaves this page.'}
            </p>
            <label className="field">
              <span className="field-label">Recovery code</span>
              <input
                className="input mono"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XX"
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="characters"
                spellCheck={false}
                aria-describedby="rc-hint"
              />
              <span className="field-hint" id="rc-hint">
                Dashes and spaces are optional. Letters I and L are read as 1, O as 0.
              </span>
            </label>
            {error ? (
              <Banner tone="danger" title={error.title}>
                {error.text}
              </Banner>
            ) : null}
            <p className="muted small">Restored private keys are stored unencrypted in this browser’s storage on this device.</p>
          </div>
          <div className="card-foot row">
            <span className="spacer" />
            <button type="submit" className="btn btn-primary" disabled={busy || code.trim().length < 20}>
              {busy ? <span className="spinner" aria-hidden="true" /> : <IconKey />}
              Restore keys
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
