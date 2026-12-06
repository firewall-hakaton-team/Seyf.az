import { RefreshButton, SkeletonRows } from '../components/feedback';
import { useCallback, useEffect, useState } from 'react';
import type { SentGuest, SentItem, SentRecipient } from '@seyf/contracts';
import { IconBan, IconOutbox } from '../components/Icons';
import { ServerEye } from '../components/ServerEye';
import { Badge, Banner, Button, CopyButton, Countdown, Dialog, Empty, LabelChip, More, PageHead, useNow, type Tone } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { useApp } from '../lib/context';
import type { SentNote } from '../lib/db';
import { ENV } from '../lib/env';
import { formatBytes, formatDateTime, shortId } from '../lib/format';
import { REJECT_INFO, VERDICT_INFO } from '../lib/labels';
import { checkReceipts, type ReceiptCheck } from '../lib/receipts';
import { navigate } from '../lib/router';

function recipientState(r: SentRecipient, expired: boolean): { text: string; tone: Tone } {
  if (r.revokedAt) return { text: 'Revoked', tone: 'danger' };
  if (r.opensUsed >= r.maxOpens) return { text: 'Used', tone: 'neutral' };
  if (expired) return { text: 'Expired', tone: 'neutral' };
  if (r.opensUsed > 0) return { text: `Opened ${r.opensUsed}×`, tone: 'accent' };
  return { text: 'Not opened', tone: 'info' };
}

function guestState(g: SentGuest, expired: boolean): { text: string; tone: Tone } {
  if (g.revokedAt) return { text: 'Revoked', tone: 'danger' };
  if (g.lockedAt) return { text: 'Locked', tone: 'danger' };
  if (g.opensUsed >= g.maxOpens) return { text: 'Used', tone: 'neutral' };
  if (expired) return { text: 'Expired', tone: 'neutral' };
  if (g.opensUsed > 0) return { text: `Opened ${g.opensUsed}×`, tone: 'accent' };
  return { text: 'Not opened', tone: 'info' };
}

type RevokeTarget = { item: SentItem; kind: 'member'; r: SentRecipient } | { item: SentItem; kind: 'guest'; g: SentGuest };

function ReceiptBadge({ r, check }: { r: SentRecipient; check: ReceiptCheck | undefined }) {
  if (!r.receiptSigned) return r.opensUsed > 0 ? <Badge tone="neutral">No receipt yet</Badge> : null;
  if (!check) return <Badge tone="neutral">Checking receipt</Badge>;
  if (check.state === 'verified') {
    return (
      <span title={`Opened ${formatDateTime(check.openedAt.toISOString())}, signed with the recipient’s key`}>
        <Badge tone="ok">Receipt verified</Badge>
      </span>
    );
  }
  if (check.state === 'key-changed') return <Badge tone="warn">Receipt: recipient key changed</Badge>;
  return (
    <span title={check.reason}>
      <Badge tone="danger">Receipt invalid</Badge>
    </span>
  );
}

export function SentPage() {
  const { db, me, keys } = useApp();
  const [items, setItems] = useState<SentItem[] | null>(null);
  const [checks, setChecks] = useState<Map<string, ReceiptCheck>>(new Map());
  const [notes, setNotes] = useState<Map<string, SentNote>>(new Map());
  const [error, setError] = useState<string | null>(null);
  const [revoke, setRevoke] = useState<RevokeTarget | null>(null);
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

  useEffect(() => {
    if (!items) return;
    let live = true;
    for (const t of items) {
      if (!t.receiptRequested || !t.recipients.some((r) => r.receiptSigned)) continue;
      checkReceipts(t.transferId, keys.edPk).then(
        (m) => {
          if (!live) return;
          setChecks((prev) => {
            const next = new Map(prev);
            for (const [userId, c] of m) next.set(`${t.transferId}:${userId}`, c);
            return next;
          });
        },
        () => undefined,
      );
    }
    return () => {
      live = false;
    };
  }, [items, keys]);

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
      if (revoke.kind === 'member') await api.revoke(revoke.item.transferId, revoke.r.userId);
      else await api.revokeGuest(revoke.item.transferId, revoke.g.linkId);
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
            <RefreshButton onClick={load} />
            <Button variant="primary" size="sm" onClick={() => navigate('/send')}>
              New transfer
            </Button>
          </>
        }
      />
      {error ? <Banner tone="danger" title={error} /> : null}
      {items === null && !error ? (
        <div className="card">
          <SkeletonRows rows={3} />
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
                        {t.deleted ? null : <Countdown until={t.expiresAt} now={now} />}
                      </div>
                    </div>
                  </div>
                  <div className="row">
                    {t.approval?.state === 'rejected' ? (
                      <Badge tone="danger">Rejected: {t.approval.reason ? REJECT_INFO[t.approval.reason] : 'no reason'}</Badge>
                    ) : t.deleted ? (
                      <Badge tone="danger">Deleted</Badge>
                    ) : !t.completed ? (
                      <Badge tone="warn">Upload incomplete</Badge>
                    ) : t.approval?.state === 'pending' ? (
                      <Badge tone="warn">Waiting for approval</Badge>
                    ) : t.approval?.state === 'approved' ? (
                      <Badge tone="ok">Approved</Badge>
                    ) : null}
                    <Badge tone={v.tone === 'ok' ? 'ok' : v.tone === 'warn' ? 'warn' : 'neutral'}>{v.title}</Badge>
                    {t.canary ? (
                      t.canary.triggers > 0 ? (
                        <span title={t.canary.lastTriggerAt ? `Last: ${formatDateTime(t.canary.lastTriggerAt)}` : undefined}>
                          <Badge tone="danger">Opened outside Seyf{t.canary.lastTriggerAt ? ` · ${formatDateTime(t.canary.lastTriggerAt)}` : ''}</Badge>
                        </span>
                      ) : (
                        <Badge tone="neutral">Leak canary armed</Badge>
                      )
                    ) : null}
                    {t.deleted ? null : (
                      <>
                        {t.recipients.some((r) => r.userId !== me.userId) ? <CopyButton text={`${ENV.APP_ORIGIN}/t/${t.transferId}`} label="Copy link" /> : null}
                        <Button size="sm" variant="danger" onClick={() => setRemoving(t)}>
                          Delete
                        </Button>
                      </>
                    )}
                  </div>
                </div>
                <div className="card-body">
                  {/* A guest-only transfer names the sender as its only member recipient; not shown. */}
                  {t.recipients.filter((r) => !(t.guests?.length && r.userId === me.userId)).map((r) => {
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
                        <div className="row">
                          <Badge tone={st.tone}>{st.text}</Badge>
                          {t.receiptRequested ? <ReceiptBadge r={r} check={checks.get(`${t.transferId}:${r.userId}`)} /> : null}
                        </div>
                        {canRevoke ? (
                          <Button size="sm" variant="danger" onClick={() => setRevoke({ item: t, kind: 'member', r })}>
                            Revoke
                          </Button>
                        ) : (
                          <span />
                        )}
                      </div>
                    );
                  })}
                  {(t.guests ?? []).map((g) => {
                    const st = guestState(g, expired);
                    const canRevoke = !t.deleted && !g.revokedAt && !g.lockedAt && g.opensUsed < g.maxOpens && !expired;
                    return (
                      <div className="recip" key={g.linkId}>
                        <div className="ellipsis">
                          <span className="strong">{g.email}</span> <span className="muted">· guest link</span>
                          <div className="muted tiny">
                            {g.opensUsed}/{g.maxOpens} opens
                            {g.lastOpenAt ? ` · last ${formatDateTime(g.lastOpenAt)}` : ''}
                            {g.lockedAt ? ` · locked ${formatDateTime(g.lockedAt)}` : ''}
                            {g.revokedAt ? ` · revoked ${formatDateTime(g.revokedAt)}` : ''}
                          </div>
                        </div>
                        <Badge tone={st.tone}>{st.text}</Badge>
                        {canRevoke ? (
                          <Button size="sm" variant="danger" onClick={() => setRevoke({ item: t, kind: 'guest', g })}>
                            Revoke
                          </Button>
                        ) : (
                          <span />
                        )}
                      </div>
                    );
                  })}
                  <More label="Server's eye">
                    <ServerEye
                      server={[
                        { label: 'Transfer id', value: t.transferId, mono: true, why: 'A random number; it names nothing.' },
                        { label: 'Label and expiry', value: `${t.label} · until ${formatDateTime(t.expiresAt)}`, why: 'Policy the server enforces. Visible by design.' },
                        {
                          label: 'Recipients',
                          value: t.recipients.map((r) => `${r.userId} (${r.opensUsed}/${r.maxOpens})`).join(', ') || '—',
                          mono: true,
                          why: 'Ids and open counters, needed to release one sealed key per open.',
                        },
                        ...(t.guests?.length
                          ? [{ label: 'Guest links', value: t.guests.map((g) => `${g.linkId} (${g.opensUsed}/${g.maxOpens})`).join(', '), mono: true, why: 'The server keeps a wrapped key and a verifier; the link secret and code never reach it.' }]
                          : []),
                        { label: 'Policy verdict', value: v.title, why: 'Reported by your browser; the file itself was never scanned on the server.' },
                        { label: 'Upload', value: t.completed ? 'complete' : 'incomplete', why: 'The object store holds ciphertext only.' },
                      ]}
                      local={[
                        { label: 'File name', value: note ? note.name : 'not on this device', why: 'Kept in this browser’s local store; the server has it only encrypted.' },
                        { label: 'Size', value: note ? formatBytes(note.size) : '—' },
                        { label: 'Content and file key', value: 'Not kept after sending', why: 'The file key was sealed to each recipient and wiped here.' },
                      ]}
                    />
                  </More>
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
        title={`Revoke access for ${revoke ? (revoke.kind === 'member' ? revoke.r.displayName || revoke.r.email : revoke.g.email) : ''}?`}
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
        <p>
          They will not be able to open it. A copy they already opened stays with them.
          {revoke?.kind === 'guest' ? ' The guest’s wrapped key is erased from the server.' : ''}
        </p>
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
