import { useCallback, useEffect, useState } from 'react';
import type { SentItem, SentRecipient } from '@seyf/contracts';
import { IconBan, IconOutbox, IconRefresh } from '../components/Icons';
import { Badge, Banner, Button, CopyButton, Countdown, Dialog, Empty, LabelChip, Loading, PageHead, useNow, type Tone } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { useApp } from '../lib/context';
import type { SentNote } from '../lib/db';
import { ENV } from '../lib/env';
import { formatBytes, formatDateTime, shortId } from '../lib/format';
import { VERDICT_INFO } from '../lib/labels';
import { navigate } from '../lib/router';

function recipientState(r: SentRecipient, expired: boolean): { text: string; tone: Tone } {
  if (r.revokedAt) return { text: 'Revoked', tone: 'danger' };
  if (r.opensUsed >= r.maxOpens) return { text: 'Used', tone: 'neutral' };
  if (expired) return { text: 'Expired', tone: 'neutral' };
  if (r.opensUsed > 0) return { text: `Opened ${r.opensUsed}×`, tone: 'accent' };
  return { text: 'Not opened', tone: 'info' };
}

export function SentPage() {
  const { db } = useApp();
  const [items, setItems] = useState<SentItem[] | null>(null);
  const [notes, setNotes] = useState<Map<string, SentNote>>(new Map());
  const [error, setError] = useState<string | null>(null);
  const [revoke, setRevoke] = useState<{ item: SentItem; r: SentRecipient } | null>(null);
  const [revoking, setRevoking] = useState(false);
  const [revokeError, setRevokeError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<SentItem | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const now = useNow();

  const load = useCallback(() => {
    setError(null);
    void db.sentNotes().then(setNotes);
    api.sent().then(
      (r) => setItems([...r].sort((a, b) => b.createdAt.localeCompare(a.createdAt))),
      (e) => setError(e instanceof ApiError ? `Sent transfers could not be loaded (${e.code}).` : 'Sent transfers could not be loaded.'),
    );
  }, [db]);
  useEffect(load, [load]);

  const doDelete = async () => {
    if (!removing) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await api.deleteTransfer(removing.transferId);
      setRemoving(null);
      load();
    } catch (e) {
      setDeleteError(e instanceof ApiError ? `Deleting failed (${e.code}).` : 'Deleting failed.');
    } finally {
      setDeleting(false);
    }
  };

  const doRevoke = async () => {
    if (!revoke) return;
    setRevoking(true);
    setRevokeError(null);
    try {
      await api.revoke(revoke.item.transferId, revoke.r.userId);
      setRevoke(null);
      load();
    } catch (e) {
      setRevokeError(e instanceof ApiError ? `Revoking failed (${e.code}).` : 'Revoking failed.');
    } finally {
      setRevoking(false);
    }
  };

  return (
    <>
      <PageHead
        title="Sent"
        sub="Who opened what. Revoke anyone who has not opened yet."
        actions={
          <>
            <Button variant="ghost" size="sm" onClick={load}>
              <IconRefresh /> Refresh
            </Button>
            <Button variant="primary" size="sm" onClick={() => navigate('/send')}>
              New transfer
            </Button>
          </>
        }
      />
      {error ? <Banner tone="danger" title={error} /> : null}
      {items === null && !error ? (
        <div className="card">
          <Loading />
        </div>
      ) : items && items.length === 0 ? (
        <div className="card">
          <Empty icon={<IconOutbox />} title="Nothing sent yet" action={<Button variant="primary" onClick={() => navigate('/send')}>Send a file</Button>} />
        </div>
      ) : (
        <div className="stack">
          {items?.map((t) => {
            const note = notes.get(t.transferId);
            const expired = new Date(t.expiresAt).getTime() <= now;
            const v = VERDICT_INFO[t.verdict];
            return (
              <section className="card" key={t.transferId}>
                <div className="card-head">
                  <div className="row">
                    <div>
                      <div className="strong break">{note ? note.name : `Transfer ${shortId(t.transferId)}`}</div>
                      <div className="row wrap muted small mt-4">
                        <LabelChip label={t.label} />
                        {note ? <span>{formatBytes(note.size)}</span> : null}
                        <span>{formatDateTime(t.createdAt)}</span>
                        <Countdown until={t.expiresAt} now={now} />
                      </div>
                    </div>
                  </div>
                  <div className="row">
                    {t.deleted ? <Badge tone="danger">Deleted</Badge> : !t.completed ? <Badge tone="warn">Upload incomplete</Badge> : null}
                    <Badge tone={v.tone === 'ok' ? 'ok' : v.tone === 'warn' ? 'warn' : 'neutral'}>{v.title}</Badge>
                    {t.deleted ? null : (
                      <>
                        <CopyButton text={`${ENV.APP_ORIGIN}/t/${t.transferId}`} label="Copy link" />
                        <Button size="sm" variant="danger" onClick={() => setRemoving(t)}>
                          Delete
                        </Button>
                      </>
                    )}
                  </div>
                </div>
                <div className="card-body">
                  {t.recipients.map((r) => {
                    const st = recipientState(r, expired);
                    const canRevoke = !t.deleted && !r.revokedAt && r.opensUsed < r.maxOpens && !expired;
                    return (
                      <div className="recip" key={r.userId}>
                        <div className="ellipsis">
                          <span className="strong">{r.displayName || r.email}</span> <span className="muted">· {r.email}</span>
                          <div className="muted tiny">
                            {r.opensUsed}/{r.maxOpens} opens
                            {r.lastOpenAt ? ` · last ${formatDateTime(r.lastOpenAt)}` : ''}
                            {r.revokedAt ? ` · revoked ${formatDateTime(r.revokedAt)}` : ''}
                          </div>
                        </div>
                        <Badge tone={st.tone}>{st.text}</Badge>
                        {canRevoke ? (
                          <Button size="sm" variant="danger" onClick={() => setRevoke({ item: t, r })}>
                            Revoke
                          </Button>
                        ) : (
                          <span />
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>
      )}

      <Dialog
        open={revoke !== null}
        onClose={() => !revoking && setRevoke(null)}
        tone="danger"
        icon={<IconBan />}
        title={`Revoke access for ${revoke?.r.displayName || revoke?.r.email || ''}?`}
        footer={
          <>
            <Button variant="ghost" onClick={() => setRevoke(null)} disabled={revoking}>
              Cancel
            </Button>
            <Button variant="danger" busy={revoking} onClick={() => void doRevoke()}>
              Revoke access
            </Button>
          </>
        }
      >
        <p>They will not be able to open it. A copy they already opened stays with them.</p>
        {revokeError ? <Banner tone="danger" title={revokeError} /> : null}
      </Dialog>

      <Dialog
        open={removing !== null}
        onClose={() => !deleting && setRemoving(null)}
        tone="danger"
        icon={<IconBan />}
        title="Delete this transfer for everyone?"
        footer={
          <>
            <Button variant="ghost" onClick={() => setRemoving(null)} disabled={deleting}>
              Cancel
            </Button>
            <Button variant="danger" busy={deleting} onClick={() => void doDelete()}>
              Delete transfer
            </Button>
          </>
        }
      >
        <p>Every recipient loses access and the encrypted file is removed. Copies already opened stay with their owners.</p>
        {deleteError ? <Banner tone="danger" title={deleteError} /> : null}
      </Dialog>
    </>
  );
}
