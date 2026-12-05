import { useState } from 'react';
import { fromB64, parseRecoveryCode, SeyfCryptoError, unwrapBackup, verifyKeyRecord, type IdentityKeys } from '@seyf/crypto';
import type { Base } from '../App';
import { CheckField, type FieldState } from '../components/feedback';
import { BrandMark } from '../components/Icons';
import { Banner, Button, Fingerprint } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { signOut } from '../lib/auth';
import { zero } from '../lib/bytes';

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
      const now = new Date().toISOString();
      await base.db.saveKeysAndPin(
        {
          userId: keys.userId,
          edPk: keys.edPk,
          edSk: keys.edSk,
          xPk: keys.xPk,
          xSk: keys.xSk,
          storedAt: now,
        },
        {
          userId: keys.userId,
          edPk: keys.edPk,
          xPk: keys.xPk,
          pinnedAt: now,
          source: 'recovered',
        },
      );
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
    </div>
  );
}
