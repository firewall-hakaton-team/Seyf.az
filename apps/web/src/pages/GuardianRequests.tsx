/** Guardian side of 3-of-5 recovery: compare the code with the person, then approve or refuse. */
import { useCallback, useEffect, useState } from 'react';
import type { PendingRecoveryItem } from '@seyf/contracts';
import { approveRecovery, fromB64, recoveryRequestCode, toB64 } from '@seyf/crypto';
import { IconCheck, IconKey, IconRefresh, IconX } from '../components/Icons';
import { Banner, Button, Empty, Loading, PageHead } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { useApp } from '../lib/context';
import { formatDateTime } from '../lib/format';

const norm = (s: string) => s.toUpperCase().replace(/[^0-9A-Z]/g, '');

export function GuardianRequestsPage() {
  const { keys } = useApp();
  const [items, setItems] = useState<PendingRecoveryItem[] | null>(null);
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setItems(await api.pendingRecoveries());
    } catch (e) {
      setError(e instanceof ApiError ? `The requests could not be loaded (${e.code}).` : 'The requests could not be loaded.');
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const decide = async (it: PendingRecoveryItem, approve: boolean) => {
    setBusy(it.requestId);
    setError(null);
    setNotice(null);
    try {
      if (approve) {
        const released = approveRecovery({
          self: keys,
          ownerId: it.ownerId,
          setupId: it.setupId,
          requestId: it.requestId,
          requestPk: fromB64(it.requestPk),
          sealedShare: fromB64(it.sealedShare),
        });
        await api.approveRecovery(it.requestId, { releasedShare: toB64(released) });
        setNotice(`You approved ${it.ownerEmail}'s request. Your share is sealed to their new device only.`);
      } else {
        await api.refuseRecovery(it.requestId);
        setNotice(`You refused ${it.ownerEmail}'s request.`);
      }
    } catch (e) {
      setError(e instanceof ApiError && (e.status === 409 || e.status === 410) ? 'That request was already answered, cancelled or has expired.' : 'The answer could not be saved.');
    } finally {
      setBusy(null);
      await load();
    }
  };

  return (
    <>
      <PageHead
        title="Guardian requests"
        sub="Colleagues who lost their keys ask you to help restore them."
        actions={
          <Button variant="ghost" onClick={() => void load()}>
            <IconRefresh /> Refresh
          </Button>
        }
      />
      <div className="stack-lg">
        <Banner tone="warn" title="Approve only after you compare the code">
          Call the person or meet them. They read the code from their screen, you type it here. A different code means someone else made the request: refuse it
          and tell your security team.
        </Banner>
        {notice ? <Banner tone="ok" title={notice} /> : null}
        {error ? <Banner tone="danger" title={error} /> : null}
        {items === null ? (
          <Loading />
        ) : items.length === 0 ? (
          <Empty icon={<IconKey />} title="No requests">
            Nobody has asked you for help.
          </Empty>
        ) : (
          items.map((it) => {
            const code = recoveryRequestCode(it.requestId, fromB64(it.requestPk));
            const entered = typed[it.requestId] ?? '';
            const match = norm(entered) === norm(code);
            const wrong = norm(entered).length >= 8 && !match;
            return (
              <section key={it.requestId} className="card guardian-request">
                <div className="card-head">
                  <h3>{it.ownerDisplayName || it.ownerEmail}</h3>
                  <span className="muted small">
                    {it.ownerEmail} · asked {formatDateTime(it.createdAt)} · expires {formatDateTime(it.expiresAt)}
                  </span>
                </div>
                <div className="card-body stack">
                  <label className="field">
                    <span className="field-label">Code they read out to you</span>
                    <input
                      className="input mono"
                      value={entered}
                      onChange={(e) => setTyped((t) => ({ ...t, [it.requestId]: e.target.value }))}
                      placeholder="XXXX-XXXX"
                      autoComplete="off"
                      spellCheck={false}
                      aria-invalid={wrong || undefined}
                    />
                  </label>
                  {match ? <Banner tone="ok" title="The code matches" /> : null}
                  {wrong ? <Banner tone="danger" title="The code does not match. Do not approve." /> : null}
                </div>
                <div className="card-foot row">
                  <span className="spacer" />
                  <Button variant="ghost" busy={busy === it.requestId} onClick={() => void decide(it, false)}>
                    <IconX /> Refuse
                  </Button>
                  <Button variant="primary" busy={busy === it.requestId} disabled={!match} onClick={() => void decide(it, true)}>
                    <IconCheck /> Approve
                  </Button>
                </div>
              </section>
            );
          })
        )}
      </div>
    </>
  );
}
