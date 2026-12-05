import { useCallback, useEffect, useState } from 'react';
import type { SentItem, SentRecipient } from '@seyf/contracts';
import { IconBan, IconClock, IconFile, IconLink, IconOutbox, IconRefresh, IconSend } from '../components/Icons';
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
        eyebrow="Sent"
        title="Files you sent"
        sub="Track who opened what, and revoke access for anyone who has not used it yet."
        actions={
          <>
            <Button variant="ghost" size="sm" onClick={load}>
              <IconRefresh /> Refresh
            </Button>
            <Button variant="primary" size="sm" onClick={() => navigate('/send')}>
              <IconSend /> New transfer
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
          <Empty icon={<IconOutbox />} title="You have not sent anything yet" action={<Button variant="primary" onClick={() => navigate('/send')}>Send a file</Button>}>
            Files are encrypted in your browser for each recipient before they leave this device.
          </Empty>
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
                    <div className="file-icon">
                      <IconFile />
                    </div>
                    <div>
                      <div className="strong break">{note ? note.name : `Transfer ${shortId(t.transferId)}`}</div>
                      <div className="row wrap muted small mt-4">
                        <LabelChip label={t.label} />
                        {note ? <span>{formatBytes(note.size)}</span> : null}
                        <span>{formatDateTime(t.createdAt)}</span>
                        <span className="row">
                          <IconClock width={13} height={13} /> <Countdown until={t.expiresAt} now={now} />
                        </span>
                      </div>
                    </div>
                  </div>
                  <div className="row">
                    {!t.completed ? <Badge tone="warn">Upload incomplete</Badge> : null}
                    <Badge tone={v.tone === 'ok' ? 'ok' : v.tone === 'warn' ? 'warn' : 'neutral'}>{v.title}</Badge>
                    <CopyButton text={`${ENV.APP_ORIGIN}/t/${t.transferId}`} label="Copy link" />
                  </div>
                </div>
                <div className="card-body">
                  {t.recipients.map((r) => {
                    const st = recipientState(r, expired);
                    const canRevoke = !r.revokedAt && r.opensUsed < r.maxOpens && !expired;
                    return (
                      <div className="recip" key={r.userId}>
                        <div className="ellipsis">
                          <span className="strong">{r.displayName || r.email}</span> <span className="muted">· {r.email}</span>
                          <div className="muted tiny">
                            {r.opensUsed} of {r.maxOpens} opens used
                            {r.lastOpenAt ? ` · last opened ${formatDateTime(r.lastOpenAt)}` : ''}
                            {r.revokedAt ? ` · revoked ${formatDateTime(r.revokedAt)}` : ''}
                          </div>
                        </div>
                        <Badge tone={st.tone}>{st.text}</Badge>
                        {canRevoke ? (
                          <Button size="sm" variant="danger" onClick={() => setRevoke({ item: t, r })}>
                            <IconBan /> Revoke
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
          <p className="muted tiny">
            <IconLink width={12} height={12} /> File names are shown only on this device; the server never receives them. Statuses are
            reported by the server.
          </p>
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
        <p>The server will stop releasing the key for this transfer to this person and delete their sealed key.</p>
        <p className="small">
          Revoking stops <b>future</b> opens only. If they already opened the file, they have a decrypted copy, and revoking cannot take it
          back.
        </p>
        {revokeError ? <Banner tone="danger" title={revokeError} /> : null}
      </Dialog>
    </>
  );
}
