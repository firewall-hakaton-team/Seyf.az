import { useCallback, useEffect, useState } from 'react';
import type { AdminLiveTransfer, AdminOverviewResponse } from '@seyf/contracts';
import { IconAlert, IconBan, IconRefresh } from '../components/Icons';
import { Badge, Banner, Button, Dialog, LabelChip, Loading, PageHead } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { formatBytes, formatDateTime, shortId } from '../lib/format';

export function AdminPage() {
  const [data, setData] = useState<AdminOverviewResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [target, setTarget] = useState<AdminLiveTransfer | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setData(await api.adminOverview());
    } catch (e) {
      setError(e instanceof ApiError ? `The overview could not be loaded (${e.code}).` : 'The overview could not be loaded.');
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const confirmDelete = async () => {
    if (!target) return;
    setDeleting(true);
    try {
      await api.adminDeleteTransfer(target.transferId);
      setNotice(`Transfer ${shortId(target.transferId)} was deleted. Its keys are gone and the deletion is in the audit log.`);
      setTarget(null);
      await load();
    } catch (e) {
      setError(e instanceof ApiError && e.status === 404 ? 'That transfer was already deleted.' : 'The transfer could not be deleted.');
      setTarget(null);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <>
      <PageHead
        eyebrow="Administration"
        title="Storage and transfers"
        sub="Metadata the server already holds: sizes, owners, counts. File names, contents and keys never reach the server."
        actions={
          <Button variant="ghost" size="sm" onClick={() => void load()}>
            <IconRefresh /> Refresh
          </Button>
        }
      />
      {error ? <Banner tone="danger" title={error} /> : null}
      {notice ? <Banner tone="ok" title={notice} /> : null}

      {data === null ? (
        <Loading />
      ) : (
        <>
          <div className="stats">
            <div className="card stat">
              <b>{data.totals.users}</b>
              <span>Users ({data.totals.enrolledUsers} with keys)</span>
            </div>
            <div className="card stat">
              <b>{data.totals.liveTransfers}</b>
              <span>Live transfers</span>
            </div>
            <div className="card stat">
              <b>{formatBytes(data.totals.usedBytes)}</b>
              <span>Ciphertext stored</span>
            </div>
            <div className="card stat">
              <b>{formatBytes(data.quotaBytes)}</b>
              <span>Quota per user</span>
            </div>
          </div>

          <section className="card">
            <div className="card-head">
              <h3>Usage by user</h3>
              <span className="muted small">Reserved when an upload starts, freed when a transfer is deleted.</span>
            </div>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>User</th>
                    <th>Keys</th>
                    <th>Live transfers</th>
                    <th>Used</th>
                    <th>Of quota</th>
                  </tr>
                </thead>
                <tbody>
                  {data.users.map((u) => {
                    const frac = data.quotaBytes > 0 ? u.usedBytes / data.quotaBytes : 0;
                    return (
                      <tr key={u.userId}>
                        <td>
                          <div>{u.displayName}</div>
                          <div className="muted tiny">{u.email}</div>
                        </td>
                        <td>{u.enrolled ? <Badge tone="ok">enrolled</Badge> : <Badge>none</Badge>}</td>
                        <td className="num">{u.liveTransfers}</td>
                        <td className="num nowrap">{formatBytes(u.usedBytes)}</td>
                        <td className="nowrap">
                          <progress className="bar" max={1} value={Math.min(frac, 1)} aria-label={`${Math.round(frac * 100)}% of quota`} />{' '}
                          <span className={frac >= 0.9 ? 'small' : 'muted small'}>{Math.round(frac * 100)}%</span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          <section className="card mt-24">
            <div className="card-head">
              <h3>Live transfers</h3>
              <span className="muted small">Newest first. Deleting one removes every recipient&rsquo;s key at once.</span>
            </div>
            {data.transfers.length === 0 ? (
              <p className="muted card-pad">No live transfers.</p>
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Transfer</th>
                      <th>Sender</th>
                      <th>Label</th>
                      <th>Size</th>
                      <th>Recipients</th>
                      <th>Opens</th>
                      <th>Created</th>
                      <th>Expires</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {data.transfers.map((t) => (
                      <tr key={t.transferId}>
                        <td className="num" title={t.transferId}>
                          {shortId(t.transferId)} {t.completed ? null : <Badge tone="warn">uploading</Badge>}
                        </td>
                        <td>{t.ownerEmail}</td>
                        <td>
                          <LabelChip label={t.label} />
                        </td>
                        <td className="num nowrap">{formatBytes(t.ctLen)}</td>
                        <td className="num">{t.recipients}</td>
                        <td className="num">{t.opensUsed}</td>
                        <td className="nowrap muted">{formatDateTime(t.createdAt)}</td>
                        <td className="nowrap muted">{formatDateTime(t.expiresAt)}</td>
                        <td>
                          <Button size="sm" variant="danger" onClick={() => setTarget(t)}>
                            <IconBan /> Delete
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}

      <Dialog
        open={target !== null}
        onClose={() => (deleting ? undefined : setTarget(null))}
        title="Delete this transfer now?"
        tone="danger"
        icon={<IconAlert />}
        footer={
          <>
            <Button variant="ghost" onClick={() => setTarget(null)} disabled={deleting}>
              Cancel
            </Button>
            <Button variant="danger" busy={deleting} onClick={() => void confirmDelete()}>
              Delete
            </Button>
          </>
        }
      >
        {target ? (
          <p>
            Transfer <span className="mono">{shortId(target.transferId)}</span> from {target.ownerEmail} will stop opening for all{' '}
            {target.recipients} recipient{target.recipients === 1 ? '' : 's'}. Their sealed keys are erased and the ciphertext is removed.
            This is recorded in the audit log and cannot be undone.
          </p>
        ) : null}
      </Dialog>
    </>
  );
}
