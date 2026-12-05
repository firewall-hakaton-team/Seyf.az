import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { AuditEvent, AuditListResponse, AuditVerifyResponse, Label, OverrideReason, Verdict, WatermarkLookupResponse } from '@seyf/contracts';
import { IconRefresh } from '../components/Icons';
import { Banner, Button, Loading, PageHead } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { formatBytes, formatDateTime, shortId } from '../lib/format';
import { LABEL_INFO, OVERRIDE_INFO, VERDICT_INFO } from '../lib/labels';

const PAGE = 50;

type People = AuditListResponse['people'];

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const num = (v: unknown) => (typeof v === 'number' ? v : 0);
const has = (v: unknown) => typeof v === 'number' && v > 0;
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
const humanize = (v: string) => v.toLowerCase().replace(/_/g, ' ');

function Tx({ id }: { id: unknown }) {
  return <code title={str(id)}>{shortId(str(id))}</code>;
}

/** One audit event as a sentence. Ids stay visible but short; names come from the directory. */
function describe(e: AuditEvent, who: (id: unknown) => string): { text: ReactNode; tone?: 'danger' | 'warn' } {
  const d = e.detail;
  switch (e.action) {
    case 'KEY_REGISTERED':
      return { text: 'Set up encryption keys' };
    case 'KEY_CHANGED':
      return { text: 'Replaced encryption keys', tone: 'warn' };
    case 'KEY_RESET':
      return { text: <>Reset the keys of {who(d.userId)}</>, tone: 'warn' };
    case 'RECOVERY_USED':
      return { text: 'Restored keys with the recovery code' };
    case 'TRANSFER_CREATED':
      return {
        text: (
          <>
            Started transfer <Tx id={d.transferId} />: {LABEL_INFO[d.label as Label]?.title ?? str(d.label)},{' '}
            {has(d.recipients) ? `${plural(num(d.recipients), 'recipient')}, ` : ''}
            {(VERDICT_INFO[d.verdict as Verdict]?.title ?? str(d.verdict)).toLowerCase()}
          </>
        ),
      };
    case 'TRANSFER_COMPLETED':
      return { text: <>Uploaded transfer <Tx id={d.transferId} />{has(d.ctLen) ? ` (${formatBytes(num(d.ctLen))} encrypted)` : ''}</> };
    case 'POLICY_OVERRIDE':
      return {
        text: (
          <>
            Sent a flagged file in <Tx id={d.transferId} />: “{OVERRIDE_INFO[d.reason as OverrideReason] ?? str(d.reason)}”
          </>
        ),
        tone: 'warn',
      };
    case 'UNVERIFIED_RECIPIENT_OVERRIDE':
      return { text: <>Sent <Tx id={d.transferId} /> to an unverified contact</>, tone: 'warn' };
    case 'OPEN_GRANTED':
      return { text: <>Opened transfer <Tx id={d.transferId} />{has(d.openSeq) ? ` (open ${num(d.openSeq)})` : ''}</> };
    case 'OPEN_DENIED':
      return { text: <>Was refused opening <Tx id={d.transferId} /> ({humanize(str(d.reason))})</>, tone: 'danger' };
    case 'DOWNLOAD_URL_ISSUED':
      return { text: <>Fetched transfer <Tx id={d.transferId} /> again after an interrupted download</> };
    case 'RECIPIENT_REVOKED':
      return { text: <>Revoked {who(d.recipientId ?? d.userId)} from transfer <Tx id={d.transferId} /></>, tone: 'warn' };
    case 'TRANSFER_DELETED':
      return { text: <>Deleted transfer <Tx id={d.transferId} /> ({humanize(str(d.reason))})</> };
    case 'DECRYPT_FAILED':
      return { text: <>Could not decrypt transfer <Tx id={d.transferId} /> ({humanize(str(d.reason))}), reported by their browser</>, tone: 'danger' };
    case 'AUDIT_VERIFIED':
      if (d.boot) return { text: 'Audit log started' };
      return d.ok === false
        ? { text: `Checked the chain: broken at #${num(d.brokenAt)}`, tone: 'danger' }
        : { text: `Checked the chain: ${plural(num(d.checked), 'event')} intact` };
    case 'WATERMARK_LOOKUP':
      return { text: <>Looked up watermark <code>{str(d.code)}</code>{d.found ? <> (transfer <Tx id={d.transferId} />)</> : ' (no match)'}</> };
  }
}

export function AuditPage() {
  const [events, setEvents] = useState<AuditEvent[] | null>(null);
  const [people, setPeople] = useState<People>({});
  const [raw, setRaw] = useState(false);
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
      setPeople((prev) => ({ ...(before === undefined ? {} : prev), ...(r.people ?? {}) }));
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
  const who = (id: unknown) => {
    const p = typeof id === 'string' ? people[id] : undefined;
    return p ? p.displayName || p.email : typeof id === 'string' ? `user ${shortId(id)}` : 'unknown';
  };

  return (
    <>
      <PageHead
        title="Audit log"
        sub="Hash-chained events. IDs only, no names or content."
        actions={
          <Button variant="ghost" size="sm" onClick={() => void load()}>
            <IconRefresh /> Refresh
          </Button>
        }
      />
      {error ? <Banner tone="danger" title={error} /> : null}

      <div className="grid-2">
        <section className="card card-pad stack">
          <div className="section-title">Chain integrity</div>
          <p className="muted small">Recomputes every hash. Detects edited or reordered rows.</p>
          {verify ? (
            verify.ok ? (
              <Banner tone="ok" title={`Chain verified: ${verify.checked} events`}>
                Head #{verify.head?.seq ?? '?'} · <code>{verify.head?.hash.slice(0, 16) ?? ''}…</code>
              </Banner>
            ) : (
              <Banner tone="danger" title={`Chain broken at event #${verify.brokenAt ?? '?'}`}>
                Reason: {verify.reason ?? 'unknown'} · {verify.checked} events checked before the break.
              </Banner>
            )
          ) : null}
          <div className="row">
            <Button variant="primary" onClick={() => void runVerify()} busy={verifying}>
              Verify chain
            </Button>
            {head ? (
              <span className="muted small">
                Head #{head.seq} · <code>{head.hash.slice(0, 12)}…</code>
              </span>
            ) : null}
          </div>
        </section>

        <section className="card card-pad stack">
          <div className="section-title">Watermark lookup</div>
          <p className="muted small">Trace a leaked page to its open. Lookups are logged.</p>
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
          <button type="button" className="text-btn" onClick={() => setRaw((v) => !v)}>
            {raw ? 'Hide raw entries' : 'Show raw entries'}
          </button>
        </div>
        {events === null ? (
          <Loading />
        ) : (
          <div className="table-wrap">
            <table className="table audit-table">
              <thead>
                <tr>
                  <th>When</th>
                  <th>Who</th>
                  <th>What happened</th>
                  {raw ? (
                    <>
                      <th>Event</th>
                      <th>Hash</th>
                    </>
                  ) : null}
                </tr>
              </thead>
              <tbody>
                {events.map((e) => {
                  const d = describe(e, who);
                  return (
                    <tr key={e.seq}>
                      <td className="nowrap muted">{formatDateTime(e.ts)}</td>
                      <td className="nowrap">{e.actor ? who(e.actor) : <span className="muted">System</span>}</td>
                      <td className={d.tone ? `tone-${d.tone}` : undefined}>{d.text}</td>
                      {raw ? (
                        <>
                          <td className="num nowrap">
                            #{e.seq} {e.action}
                          </td>
                          <td className="num muted" title={e.hash}>
                            {e.hash.slice(0, 10)}…
                          </td>
                        </>
                      ) : null}
                    </tr>
                  );
                })}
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
