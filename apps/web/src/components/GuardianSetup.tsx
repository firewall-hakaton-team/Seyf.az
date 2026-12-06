/** Contacts: pick five guardians for 3-of-5 key recovery (docs/crypto-spec.md section 15). */
import { useCallback, useEffect, useState } from 'react';
import { SIZES, type GuardianSetup as Setup } from '@seyf/contracts';
import { randomUuidV4, setupGuardians, toB64, type RecipientPublic } from '@seyf/crypto';
import { api, ApiError } from '../lib/api';
import { useApp } from '../lib/context';
import type { ContactPin } from '../lib/db';
import { formatDateTime } from '../lib/format';
import { checkContact } from '../lib/trust';
import { Badge, Banner, Button } from './ui';

export function GuardianSetupCard({ contacts }: { contacts: ContactPin[] | null }) {
  const { db, keys } = useApp();
  const [setup, setSetup] = useState<Setup | null | undefined>(undefined);
  const [editing, setEditing] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api.guardians().then(setSetup, (e) => setSetup(e instanceof ApiError && e.status === 404 ? null : undefined));
  }, []);
  useEffect(load, [load]);

  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : p.length < SIZES.GUARDIANS ? [...p, id] : p));

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      // Re-check every key against the pin: a changed key is never used.
      const guardians: RecipientPublic[] = [];
      for (const id of picked) {
        const c = await checkContact(db, await api.userKey(id), id);
        if (c.trust !== 'pinned' && c.trust !== 'verified') throw new Error(`${c.displayName || c.email}: key changed since you pinned it. Check it in Contacts first.`);
        guardians.push({ userId: c.userId, edPk: c.edPk, xPk: c.xPk });
      }
      const setupId = randomUuidV4();
      const out = setupGuardians({ self: keys, setupId, guardians });
      await api.setGuardians({
        setupId,
        guardianBackup: toB64(out.guardianBackup),
        shares: out.shares.map((s) => ({ guardianId: s.guardianId, sealedShare: toB64(s.sealedShare) })),
      });
      setEditing(false);
      setPicked([]);
      load();
    } catch (e) {
      setError(e instanceof ApiError ? `The server refused the setup (${e.code}).` : e instanceof Error ? e.message : 'Setup failed.');
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    try {
      await api.removeGuardians();
      load();
    } finally {
      setBusy(false);
    }
  };

  const pool = (contacts ?? []).filter((c) => c.userId !== keys.userId);

  return (
    <section className="card">
      <div className="card-head">
        <h3>Recovery guardians</h3>
        <span className="muted small">Any {SIZES.GUARDIAN_THRESHOLD} of {SIZES.GUARDIANS} can help you restore your keys on a new device</span>
      </div>
      <div className="card-body stack">
        {setup === undefined ? <p className="muted small">Loading…</p> : null}
        {setup && !editing ? (
          <>
            <ul className="guardian-list">
              {setup.guardians.map((g) => (
                <li key={g.userId}>
                  <span className="strong">{g.displayName || g.email}</span> <span className="muted tiny">{g.email}</span>
                </li>
              ))}
            </ul>
            <p className="muted small">Set up {formatDateTime(setup.createdAt)}.</p>
          </>
        ) : null}
        {setup === null && !editing ? <p className="muted small">No guardians yet. Your recovery code still works without them.</p> : null}

        {editing ? (
          <>
            <p className="muted small">
              Choose {SIZES.GUARDIANS} colleagues whose keys you have pinned or verified. Three of them together could restore your keys, so pick people who
              would not collude.
            </p>
            {pool.length < SIZES.GUARDIANS ? (
              <Banner tone="warn" title={`You need at least ${SIZES.GUARDIANS} pinned contacts`}>
                Send a file to a colleague or look them up to pin their key.
              </Banner>
            ) : null}
            <div className="guardian-pick" role="group" aria-label="Guardians">
              {pool.map((c) => (
                <label key={c.userId} className="check">
                  <input
                    type="checkbox"
                    checked={picked.includes(c.userId)}
                    disabled={!picked.includes(c.userId) && picked.length >= SIZES.GUARDIANS}
                    onChange={() => toggle(c.userId)}
                  />
                  <span>{c.displayName || c.email}</span>
                  <span className="muted tiny">{c.email}</span>
                  {c.verified ? <Badge tone="ok">Verified</Badge> : <Badge tone="neutral">Pinned</Badge>}
                </label>
              ))}
            </div>
          </>
        ) : null}
        {error ? <Banner tone="danger" title={error} /> : null}
      </div>
      <div className="card-foot row">
        <span className="spacer" />
        {editing ? (
          <>
            <Button variant="ghost" onClick={() => setEditing(false)}>
              Cancel
            </Button>
            <Button variant="primary" busy={busy} disabled={picked.length !== SIZES.GUARDIANS} onClick={() => void save()}>
              Save guardians ({picked.length}/{SIZES.GUARDIANS})
            </Button>
          </>
        ) : (
          <>
            {setup ? (
              <Button variant="ghost" busy={busy} onClick={() => void remove()}>
                Remove guardians
              </Button>
            ) : null}
            <Button
              variant={setup ? 'secondary' : 'primary'}
              onClick={() => {
                setPicked(setup ? setup.guardians.map((g) => g.userId).filter((id) => pool.some((c) => c.userId === id)) : []);
                setEditing(true);
              }}
            >
              {setup ? 'Change guardians' : 'Choose guardians'}
            </Button>
          </>
        )}
      </div>
    </section>
  );
}
