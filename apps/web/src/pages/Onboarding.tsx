import { useEffect, useMemo, useRef, useState } from 'react';
import {
  fingerprint,
  formatFingerprint,
  generateIdentity,
  generateRecoveryCode,
  toB64,
  wrapBackup,
  type IdentityKeys,
} from '@seyf/crypto';
import type { Base } from '../App';
import { BrandMark, IconArrowLeft, IconDevice, IconKey, IconLock, IconShieldCheck } from '../components/Icons';
import { Banner, Button, CopyButton, Fingerprint } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { signOut } from '../lib/auth';
import { zero } from '../lib/bytes';
import { onWipe } from '../lib/wipe';

type Step = 'intro' | 'code' | 'confirm' | 'done';

interface Pending {
  keys: IdentityKeys;
  keyRecord: Uint8Array;
  krSig: Uint8Array;
  code: Uint8Array;
  display: string;
}

/** Normalise a typed group the way parseRecoveryCode does: case, I/L→1, O→0. */
function norm(s: string): string {
  return s.toUpperCase().replace(/[\s-]/g, '').replace(/[IL]/g, '1').replace(/O/g, '0');
}

function pickThree(n: number): number[] {
  const idx = Array.from({ length: n }, (_, i) => i);
  const r = new Uint32Array(n);
  crypto.getRandomValues(r);
  for (let i = n - 1; i > 0; i--) {
    const j = (r[i] ?? 0) % (i + 1);
    [idx[i], idx[j]] = [idx[j] as number, idx[i] as number];
  }
  return idx.slice(0, 3).sort((a, b) => a - b);
}

export function OnboardingPage({ base, deviceHasKeys, onDone, onNeedRecovery }: { base: Base; deviceHasKeys: boolean; onDone: (k: IdentityKeys) => void; onNeedRecovery: () => void }) {
  const [step, setStep] = useState<Step>('intro');
  const [stored, setStored] = useState(false);
  const [typed, setTyped] = useState<string[]>(['', '', '']);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const pending = useRef<Pending | null>(null);
  const [done, setDone] = useState<{ keys: IdentityKeys; fp: string } | null>(null);

  // The recovery code lives only in this component's memory and is zeroed when we leave.
  useEffect(() => {
    const wipe = () => {
      if (pending.current) zero(pending.current.code, pending.current.keys.edSk, pending.current.keys.xSk);
      pending.current = null;
    };
    const un = onWipe(wipe);
    return () => {
      un();
      if (pending.current) zero(pending.current.code);
    };
  }, []);

  const groups = pending.current?.display.split('-') ?? [];
  const ask = useMemo(() => (groups.length ? pickThree(groups.length) : []), [groups.length]);

  const create = () => {
    const id = generateIdentity(base.me.userId);
    const rc = generateRecoveryCode();
    pending.current = { keys: id.keys, keyRecord: id.keyRecord, krSig: id.krSig, code: rc.code, display: rc.display };
    setStep('code');
  };

  const allMatch = ask.length === 3 && ask.every((gi, i) => norm(typed[i] ?? '') === norm(groups[gi] ?? '#'));

  const register = async () => {
    const p = pending.current;
    if (!p) return;
    setBusy(true);
    setError(null);
    try {
      const backup = wrapBackup(p.keys, p.code);
      await api.registerKeys({ keyRecord: toB64(p.keyRecord), krSig: toB64(p.krSig), backup: toB64(backup) });
      const now = new Date().toISOString();
      await base.db.saveKeysAndPin(
        { userId: p.keys.userId, edPk: p.keys.edPk, edSk: p.keys.edSk, xPk: p.keys.xPk, xSk: p.keys.xSk, storedAt: now },
        { userId: p.keys.userId, edPk: p.keys.edPk, xPk: p.keys.xPk, pinnedAt: now, source: 'generated' },
      );
      zero(p.code);
      const keys = p.keys;
      pending.current = null;
      setTyped(['', '', '']);
      setDone({ keys, fp: formatFingerprint(fingerprint(keys.userId, keys.edPk, keys.xPk)) });
      setStep('done');
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        setConflict(true);
        setError('Your account already has keys registered on the server. Restore them with your recovery code instead.');
      } else {
        setError(e instanceof ApiError ? `Registration failed (${e.code}). Nothing was saved; you can try again.` : 'Registration failed. Nothing was saved; you can try again.');
      }
    } finally {
      setBusy(false);
    }
  };

  const stepNo = { intro: 0, code: 1, confirm: 2, done: 3 }[step];

  return (
    <div className="gate">
      <div className="gate-head">
        <BrandMark className="brand-mark" />
        <div>
          <div className="brand-name">Set up Seyf</div>
          <div className="muted small">{base.me.email}</div>
        </div>
        <span className="spacer" />
        <Button variant="ghost" size="sm" onClick={() => void signOut()}>
          Sign out
        </Button>
      </div>
      <div className="steps-bar" aria-hidden="true">
        {[0, 1, 2, 3].map((i) => (
          <span key={i} className={i <= stepNo ? 'on' : ''} />
        ))}
      </div>

      {step === 'intro' ? (
        <div className="card">
          <div className="card-body stack">
            <h2>Create your encryption keys</h2>
            <p className="muted">
              Seyf encrypts every file in your browser before it is uploaded. To do that you need your own key pair. It is created here, on
              this device; the server only ever receives your <b>public</b> key and an encrypted backup of the private key.
            </p>
            <div className="stack small">
              <div className="row">
                <IconKey className="muted" width={18} height={18} />
                <span>Two key pairs are generated in this browser (signing and encryption).</span>
              </div>
              <div className="row">
                <IconDevice className="muted" width={18} height={18} />
                <span>
                  Your private keys are stored <b>unencrypted in this browser’s storage on this device</b>. Anyone who can use this browser
                  profile can use them — lock your computer.
                </span>
              </div>
              <div className="row">
                <IconLock className="muted" width={18} height={18} />
                <span>A 128-bit recovery code encrypts the backup. It is shown once and never stored or sent anywhere.</span>
              </div>
            </div>
            {deviceHasKeys ? (
              <Banner tone="warn" title="This device already holds keys for your account">
                The server reports that you have no keys, which normally happens only after an administrator reset. Continue only if you
                expected that. New keys replace the ones on this device, and files sent to your old key cannot be opened with the new one.
              </Banner>
            ) : null}
          </div>
          <div className="card-foot row">
            <span className="muted small">Takes about a minute.</span>
            <span className="spacer" />
            <Button variant="primary" onClick={create}>
              Create keys
            </Button>
          </div>
        </div>
      ) : null}

      {step === 'code' && pending.current ? (
        <div className="card">
          <div className="card-body stack">
            <h2>Your recovery code</h2>
            <p className="muted">
              This code is the only way to restore your keys on a new device or after clearing this browser. Store it in a password manager
              or write it on paper. Seyf will not show it again and cannot recover it for you.
            </p>
            <div className="code-grid" aria-label="Recovery code">
              {groups.map((g, i) => (
                <div className="code-group" key={i}>
                  <b>{g}</b>
                  <small>{i + 1}</small>
                </div>
              ))}
            </div>
            <div className="row">
              <CopyButton text={pending.current.display} label="Copy code" />
              <span className="muted tiny">If you copy it, clear your clipboard after saving it.</span>
            </div>
            <label className="check">
              <input type="checkbox" checked={stored} onChange={(e) => setStored(e.target.checked)} />
              <span>I have stored the recovery code in a password manager or on paper.</span>
            </label>
          </div>
          <div className="card-foot row">
            <span className="spacer" />
            <Button variant="primary" disabled={!stored} onClick={() => setStep('confirm')}>
              Continue
            </Button>
          </div>
        </div>
      ) : null}

      {step === 'confirm' && pending.current ? (
        <div className="card">
          <div className="card-body stack">
            <h2>Confirm three groups</h2>
            <p className="muted">Type the requested groups from your saved copy, so we know the code was written down correctly.</p>
            <div className="retype">
              {ask.map((gi, i) => (
                <label className="field" key={gi}>
                  <span className="field-label">Group {gi + 1}</span>
                  <input
                    className="input mono"
                    value={typed[i]}
                    maxLength={6}
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="characters"
                    spellCheck={false}
                    onChange={(e) => setTyped((t) => t.map((v, j) => (j === i ? e.target.value : v)))}
                  />
                </label>
              ))}
            </div>
            {error ? (
              <Banner tone="danger" title="Could not register your keys">
                {error}
              </Banner>
            ) : null}
          </div>
          <div className="card-foot row">
            <Button variant="ghost" onClick={() => setStep('code')} disabled={busy}>
              <IconArrowLeft /> Show the code again
            </Button>
            <span className="spacer" />
            {conflict ? (
              <Button variant="primary" onClick={onNeedRecovery}>
                Restore instead
              </Button>
            ) : (
              <Button variant="primary" disabled={!allMatch} busy={busy} onClick={() => void register()}>
                Register my keys
              </Button>
            )}
          </div>
        </div>
      ) : null}

      {step === 'done' && done ? (
        <div className="card">
          <div className="card-body stack">
            <div className="hero-ok">
              <div className="seal">
                <IconShieldCheck />
              </div>
              <div className="stack">
                <h2>Your keys are ready</h2>
                <p className="muted">
                  This is your key fingerprint. Colleagues can compare it with what their Seyf shows for you — in person or on a call — to
                  make sure nobody substituted your key.
                </p>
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
      ) : null}
    </div>
  );
}
