import { useEffect, useId, useState } from 'react';
import { useApp } from '../lib/context';
import { compareFingerprint } from '../lib/fpcompare';
import { setVerified } from '../lib/trust';
import { IconShieldCheck } from './Icons';
import { Banner, Button, Dialog, Fingerprint } from './ui';

export interface VerifyTarget {
  userId: string;
  email: string;
  displayName: string;
  /** the fingerprint pinned on this device for this person */
  fpText: string;
}

/**
 * Guided fingerprint comparison. Each side reads their own fingerprint to the other; here the user
 * types what they hear and every group is checked against the pinned key. "Mark verified" is
 * enabled only on a full match. Nothing leaves the browser.
 */
export function VerifyDialog({ target, onClose, onVerified }: { target: VerifyTarget | null; onClose: () => void; onVerified?: (userId: string) => void }) {
  const { db, ownFp } = useApp();
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputId = useId();

  useEffect(() => {
    setTyped('');
    setError(null);
    setBusy(false);
  }, [target?.userId]);

  const name = target ? target.displayName || target.email : '';
  const cmp = target ? compareFingerprint(target.fpText, typed) : null;

  const confirm = async () => {
    if (!target || cmp?.result !== 'match') return;
    setBusy(true);
    try {
      const pin = await db.getContact(target.userId);
      if (!pin || pin.fpText !== target.fpText) {
        setError('The key pinned on this device changed while this dialog was open. Close it and start again.');
        return;
      }
      await setVerified(db, pin, true);
      onVerified?.(target.userId);
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={target !== null}
      onClose={onClose}
      icon={<IconShieldCheck />}
      tone={cmp?.result === 'mismatch' ? 'danger' : 'accent'}
      title={`Verify ${name}`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={cmp?.result !== 'match' || busy} onClick={() => void confirm()}>
            Mark verified
          </Button>
        </>
      }
    >
      <p>
        Talk to {name} in person or on a call where you recognise their voice. Do not use e-mail or chat: whoever controls those could also
        control the key.
      </p>
      <div className="verify-grid">
        <div className="panel stack">
          <div className="strong small">1. Read yours to them</div>
          <Fingerprint value={ownFp} size="lg" label="Your fingerprint" />
        </div>
        <div className="panel stack">
          <label className="strong small" htmlFor={inputId}>
            2. Type theirs as they read it
          </label>
          <input
            id={inputId}
            className="input mono"
            value={typed}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="characters"
            spellCheck={false}
            placeholder="Groups from their Contacts & keys page"
            onChange={(e) => {
              setTyped(e.target.value);
              setError(null);
            }}
          />
          {cmp ? (
            <span className="fp lg verify-groups" role="status" aria-live="polite">
              {cmp.groups.map((g, i) => (
                <span key={i} className={g.state} aria-label={`Group ${i + 1}: ${g.state}`}>
                  {g.typed.padEnd(g.expected.length, '·')}
                </span>
              ))}
            </span>
          ) : null}
        </div>
      </div>
      {cmp?.result === 'match' ? (
        <Banner tone="ok" title="Every group matches the key pinned on this device." />
      ) : cmp?.result === 'mismatch' ? (
        <Banner tone="danger" title="This does not match the key pinned on this device.">
          Check the group marked in red with them. If it still differs, do not send them anything: the server may have handed you a different
          key.
        </Banner>
      ) : null}
      {error ? <Banner tone="danger" title={error} /> : null}
    </Dialog>
  );
}
