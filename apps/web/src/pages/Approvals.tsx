import { useCallback, useEffect, useState } from 'react';
import { REJECT_REASONS, type ApprovalItem, type RejectReason } from '@seyf/contracts';
import { IconAlert, IconCheck, IconRefresh, IconX } from '../components/Icons';
import { Badge, Banner, Button, Dialog, Empty, LabelChip, Loading, PageHead } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { formatBytes, formatDateTime, shortId } from '../lib/format';
import { OVERRIDE_INFO, REJECT_INFO, RULE_INFO, VERDICT_INFO } from '../lib/labels';

export function ApprovalsPage() {
  const [items, setItems] = useState<ApprovalItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<ApprovalItem | null>(null);
  const [reason, setReason] = useState<RejectReason | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setItems(await api.approvals());
    } catch (e) {
      setError(e instanceof ApiError ? `The requests could not be loaded (${e.code}).` : 'The requests could not be loaded.');
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const failed = (e: unknown) =>
    setError(e instanceof ApiError && e.status === 404 ? 'That request was already decided or has expired.' : 'The decision could not be saved.');

  const approve = async (t: ApprovalItem) => {
    setBusy(t.transferId);
    setNotice(null);
    try {
      await api.approve(t.transferId);
      setNotice(`Transfer ${shortId(t.transferId)} from ${t.senderEmail} is approved. The recipients can open it now.`);
    } catch (e) {
      failed(e);
    } finally {
      setBusy(null);
      await load();
    }
  };

  const confirmReject = async () => {
    if (!rejecting || !reason) return;
    setBusy(rejecting.transferId);
    setNotice(null);
    try {
      await api.reject(rejecting.transferId, { reason });
      setNotice(`Transfer ${shortId(rejecting.transferId)} from ${rejecting.senderEmail} is rejected and closed.`);
    } catch (e) {
      failed(e);
    } finally {
      setBusy(null);
      setRejecting(null);
      setReason(null);
      await load();
    }
  };

  return (
    <>
      <PageHead
        title="Approvals"
        sub="Strictly confidential transfers wait here for a second person. You see who, what label and how big, never the file."
        actions={
          <Button variant="ghost" size="sm" onClick={() => void load()}>
            <IconRefresh /> Refresh
          </Button>
        }
      />
      {error ? <Banner tone="danger" title={error} /> : null}
      {notice ? <Banner tone="ok" title={notice} /> : null}

      {items === null ? (
        <Loading />
      ) : items.length === 0 ? (
        <Empty icon={<IconCheck />} title="Nothing waiting for approval" />
      ) : (
        <div className="stack">
          {items.map((t) => (
            <section className="card" key={t.transferId}>
              <div className="card-head">
                <div>
                  <h3>
                    {t.senderDisplayName} <span className="muted small">{t.senderEmail}</span>
                  </h3>
                  <div className="row small muted">
                    <LabelChip label={t.label} />
                    <span>{formatBytes(t.ctLen)}</span>
                    <span>sent {formatDateTime(t.createdAt)}</span>
                    <span>expires {formatDateTime(t.expiresAt)}</span>
                    <span className="mono">{shortId(t.transferId)}</span>
                  </div>
                </div>
                <div className="row">
                  <Button size="sm" variant="primary" busy={busy === t.transferId} disabled={busy !== null} onClick={() => void approve(t)}>
                    <IconCheck /> Approve
                  </Button>
                  <Button size="sm" variant="danger" disabled={busy !== null} onClick={() => setRejecting(t)}>
                    <IconX /> Reject
                  </Button>
                </div>
              </div>
              <dl className="kv card-pad">
                <dt>Recipients</dt>
                <dd>
                  {t.recipients.map((r) => (
                    <div key={r.userId}>
                      {r.displayName} <span className="muted">{r.email}</span>
                    </div>
                  ))}
                </dd>
                <dt>Opens</dt>
                <dd>up to {t.maxOpens} per recipient</dd>
                <dt>Policy check</dt>
                <dd>
                  <Badge tone={VERDICT_INFO[t.verdict].tone}>{VERDICT_INFO[t.verdict].title}</Badge>
                  {t.verdictRules.length > 0 ? <span className="muted small"> {t.verdictRules.map((r) => RULE_INFO[r].name).join(', ')}</span> : null}
                </dd>
                <dt>Sender's reason</dt>
                <dd>{t.overrideReason ? OVERRIDE_INFO[t.overrideReason] : <span className="muted">none given</span>}</dd>
              </dl>
            </section>
          ))}
        </div>
      )}

      <Dialog
        open={rejecting !== null}
        onClose={() => (busy ? undefined : (setRejecting(null), setReason(null)))}
        title="Reject this transfer?"
        tone="danger"
        icon={<IconAlert />}
        footer={
          <>
            <Button variant="ghost" onClick={() => (setRejecting(null), setReason(null))} disabled={busy !== null}>
              Cancel
            </Button>
            <Button variant="danger" busy={busy !== null} disabled={!reason} onClick={() => void confirmReject()}>
              Reject
            </Button>
          </>
        }
      >
        {rejecting ? (
          <>
            <p>
              The transfer from {rejecting.senderEmail} closes for good and its keys are erased. The sender sees your reason.
            </p>
            <div className="choices cols-1" role="radiogroup" aria-label="Reason">
              {REJECT_REASONS.map((r) => (
                <label className="choice" key={r}>
                  <input type="radio" name="reject-reason" value={r} checked={reason === r} onChange={() => setReason(r)} />
                  <span className="choice-title">{REJECT_INFO[r]}</span>
                </label>
              ))}
            </div>
          </>
        ) : null}
      </Dialog>
    </>
  );
}
