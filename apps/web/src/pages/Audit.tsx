import { useCallback, useEffect, useState } from 'react';
import type { AuditEvent, AuditVerifyResponse, WatermarkLookupResponse } from '@seyf/contracts';
import { IconChain, IconRefresh, IconSearch, IconShieldCheck } from '../components/Icons';
import { Badge, Banner, Button, Loading, PageHead, type Tone } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { formatDateTime, shortId } from '../lib/format';

const PAGE = 50;

function actionTone(a: AuditEvent['action']): Tone {
  if (a === 'DECRYPT_FAILED' || a === 'OPEN_DENIED' || a === 'KEY_RESET' || a === 'KEY_CHANGED') return 'danger';
  if (a === 'POLICY_OVERRIDE' || a === 'UNVERIFIED_RECIPIENT_OVERRIDE' || a === 'RECIPIENT_REVOKED' || a === 'WATERMARK_LOOKUP') return 'warn';
  if (a === 'OPEN_GRANTED' || a === 'TRANSFER_COMPLETED' || a === 'AUDIT_VERIFIED') return 'accent';
  return 'neutral';
}

export function AuditPage() {
  const [events, setEvents] = useState<AuditEvent[] | null>(null);
  const [head, setHead] = useState<{ seq: number; hash: string } | null>(null);
  const [more, setMore] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [verify, setVerify] = useState<AuditVerifyResponse | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [code, setCode] = useState('');
  const [wm, setWm] = useState<WatermarkLookupResponse | 'none' | null>(null);
  const [wmBusy, setWmBusy] = useState(false);
  const [wmError, setWmError] = useState<string | null>(null);

  const load = useCallback(async (before?: number) => {
    setError(null);
    try {
      const r = await api.auditList(before, PAGE);
      setHead(r.head);
      setEvents((prev) => (before === undefined ? r.events : [...(prev ?? []), ...r.events]));
      setMore(r.events.length === PAGE);
    } catch (e) {
      setError(e instanceof ApiError ? `The audit log could not be loaded (${e.code}).` : 'The audit log could not be loaded.');
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const runVerify = async () => {
    setVerifying(true);
    setVerify(null);
    try {
      setVerify(await api.auditVerify());
    } catch (e) {
      setError(e instanceof ApiError ? `Verification could not run (${e.code}).` : 'Verification could not run.');
    } finally {
      setVerifying(false);
    }
  };

  const lookup = async () => {
    const c = code.trim().toUpperCase();
    if (!c) return;
    setWmBusy(true);
    setWm(null);
    setWmError(null);
    try {
      setWm(await api.watermark(c));
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) setWm('none');
      else if (e instanceof ApiError && e.status === 429) setWmError('Too many lookups. Lookups are rate-limited and logged.');
      else setWmError('The lookup failed.');
    } finally {
      setWmBusy(false);
    }
  };

  const oldest = events && events.length ? Math.min(...events.map((e) => e.seq)) : undefined;

  return (
    <>
      <PageHead
        eyebrow="Audit"
        title="Audit log"
        sub="A hash chain over every recorded event. Entries hold ids and enums only — no names, file names or content."
        actions={
          <Button variant="ghost" size="sm" onClick={() => void load()}>
            <IconRefresh /> Refresh
          </Button>
        }
      />
      {error ? <Banner tone="danger" title={error} /> : null}

      <div className="grid-2">
        <section className="card card-pad stack">
          <div className="section-title">
            <IconChain width={18} height={18} className="muted" /> Chain integrity
          </div>
          <p className="muted small">
            Recomputes every hash from the first event to the head. It detects edited or reordered rows; it cannot detect events that were
            never written, and the server controls the timestamps.
          </p>
          {verify ? (
            verify.ok ? (
              <Banner tone="ok" title={`Chain verified — ${verify.checked} events`}>
                Head #{verify.head?.seq ?? '—'} · <code>{verify.head?.hash.slice(0, 16) ?? ''}…</code>
              </Banner>
            ) : (
              <Banner tone="danger" title={`Chain broken at event #${verify.brokenAt ?? '?'}`}>
                Reason: {verify.reason ?? 'unknown'} · {verify.checked} events checked before the break.
              </Banner>
            )
          ) : null}
          <div className="row">
            <Button variant="primary" onClick={() => void runVerify()} busy={verifying}>
              <IconShieldCheck /> Verify chain
            </Button>
            {head ? (
              <span className="muted small">
                Current head #{head.seq} · <code>{head.hash.slice(0, 12)}…</code>
              </span>
            ) : null}
          </div>
        </section>

        <section className="card card-pad stack">
          <div className="section-title">
            <IconSearch width={18} height={18} className="muted" /> Watermark lookup
          </div>
          <p className="muted small">Trace a leaked page to the open it came from. Every lookup is rate-limited and itself recorded in this log.</p>
          <div className="row">
            <input
              className="input mono"
              placeholder="Code from the page footer"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void lookup()}
              autoComplete="off"
              spellCheck={false}
              aria-label="Watermark code"
            />
            <Button onClick={() => void lookup()} busy={wmBusy} disabled={!code.trim()}>
              Look up
            </Button>
          </div>
          {wmError ? <Banner tone="danger" title={wmError} /> : null}
          {wm === 'none' ? <Banner tone="info" title="No open was issued with this code." /> : null}
          {wm && wm !== 'none' ? (
            <div className="panel">
              <dl className="kv">
                <dt>Recipient</dt>
                <dd>{wm.recipientEmail}</dd>
                <dt>Recipient id</dt>
                <dd className="mono tiny">{wm.recipientId}</dd>
                <dt>Transfer</dt>
                <dd className="mono tiny">{wm.transferId}</dd>
                <dt>Opened</dt>
                <dd>{formatDateTime(wm.issuedAt)}</dd>
              </dl>
            </div>
          ) : null}
        </section>
      </div>

      <section className="card mt-24">
        <div className="card-head">
          <h3>Events</h3>
          <span className="muted small">Newest first. DECRYPT_FAILED is reported by the recipient’s browser (client-reported).</span>
        </div>
        {events === null ? (
          <Loading />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Time (server)</th>
                  <th>Actor</th>
                  <th>Action</th>
                  <th>Detail</th>
                  <th>Hash</th>
                </tr>
              </thead>
              <tbody>
                {events.map((e) => (
                  <tr key={e.seq}>
                    <td className="num">{e.seq}</td>
                    <td className="nowrap muted">{formatDateTime(e.ts)}</td>
                    <td className="num" title={e.actor ?? 'system'}>
                      {e.actor ? shortId(e.actor) : 'system'}
                    </td>
                    <td>
                      <Badge tone={actionTone(e.action)}>{e.action}</Badge>
                    </td>
                    <td>
                      <div className="detail-chips">
                        {Object.entries(e.detail).map(([k, v]) => (
                          <span key={k}>
                            {k}={typeof v === 'string' && /^[0-9a-f-]{36}$/.test(v) ? shortId(v) : String(v)}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className="num muted" title={e.hash}>
                      {e.hash.slice(0, 10)}…
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {events && more ? (
          <div className="card-foot row">
            <span className="spacer" />
            <Button size="sm" onClick={() => void load(oldest)}>
              Load older
            </Button>
          </div>
        ) : null}
      </section>
    </>
  );
}
