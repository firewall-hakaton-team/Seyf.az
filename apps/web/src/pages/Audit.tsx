import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { AuditAnchorsResponse, AuditEvent, AuditListResponse, AuditVerifyResponse, Label, OverrideReason, Verdict, WatermarkLookupResponse } from '@seyf/contracts';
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
    case 'RECEIPT_SIGNED':
      return { text: <>Signed a read receipt for transfer <Tx id={d.transferId} /></> };
    case 'APPROVAL_REQUESTED':
      return { text: <>Asked for approval to send transfer <Tx id={d.transferId} /></> };
    case 'APPROVED':
      return { text: <>Approved transfer <Tx id={d.transferId} /></> };
    case 'REJECTED':
      return { text: <>Rejected transfer <Tx id={d.transferId} /> ({humanize(str(d.reason))})</>, tone: 'danger' };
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
    case 'GUEST_OPEN_GRANTED':
      return { text: <>Guest link <code>{shortId(str(d.linkId))}</code> opened <Tx id={d.transferId} /> (open {num(d.openSeq)}, watermark <code>{str(d.watermarkCode)}</code>)</> };
    case 'GUEST_OPEN_DENIED':
      return {
        text: <>Wrong code on guest link <code>{shortId(str(d.linkId))}</code> for <Tx id={d.transferId} />{d.reason === 'LOCKED' ? ': link locked' : ` (try ${num(d.attempts)})`}</>,
        tone: d.reason === 'LOCKED' ? 'danger' : 'warn',
      };
    case 'REQUEST_LINK_CREATED':
      return { text: <>Created file request <code>{shortId(str(d.requestId))}</code> ({LABEL_INFO[d.label as Label]?.title ?? str(d.label)}, up to {num(d.maxUploads)} uploads)</> };
    case 'REQUEST_LINK_REVOKED':
      return { text: <>Closed file request <code>{shortId(str(d.requestId))}</code></>, tone: 'warn' };
    case 'REQUEST_UPLOAD':
      return {
        text: <>External upload <Tx id={d.transferId} /> through file request <code>{shortId(str(d.requestId))}</code>, {(VERDICT_INFO[d.verdict as Verdict]?.title ?? str(d.verdict)).toLowerCase()}</>,
        tone: d.verdict === 'flagged' ? 'warn' : undefined,
      };
    case 'GUEST_REVOKED':
      return { text: <>Revoked guest link <code>{shortId(str(d.linkId))}</code> on <Tx id={d.transferId} /></>, tone: 'warn' };
    case 'RECOVERY_SETUP':
      return { text: 'Chose 5 recovery guardians (any 3 can restore the keys)' };
    case 'RECOVERY_REQUESTED':
      return { text: <>Asked guardians to restore keys (request <code>{shortId(str(d.requestId))}</code>)</>, tone: 'warn' };
    case 'RECOVERY_APPROVED':
      return { text: <>Guardian approved recovery request <code>{shortId(str(d.requestId))}</code></> };
    case 'RECOVERY_REFUSED':
      return { text: <>Guardian refused recovery request <code>{shortId(str(d.requestId))}</code></>, tone: 'warn' };
    case 'RECOVERY_RELEASED':
      return { text: <>Guardian shares released for request <code>{shortId(str(d.requestId))}</code></>, tone: 'warn' };
    case 'CANARY_ARMED':
      return { text: <>Armed a leak canary in transfer <Tx id={d.transferId} /></> };
    case 'CANARY_TRIGGERED':
      return {
        text: <>Leak canary fired: a copy of transfer <Tx id={d.transferId} /> was opened outside Seyf{d.ip ? <> from <code>{str(d.ip)}</code></> : null}{d.userAgent ? <> ({str(d.userAgent)})</> : null}</>,
        tone: 'danger',
      };
    case 'SANDBOX_SUBMITTED':
      return { text: <>Sent a decrypted copy of transfer <Tx id={d.transferId} /> to the sandbox, with consent</>, tone: 'warn' };
    case 'SANDBOX_RESULT':
      return { text: <>Sandbox verdict for transfer <Tx id={d.transferId} />: <strong>{str(d.verdict)}</strong></>, tone: d.verdict === 'malicious' ? 'danger' : d.verdict === 'suspicious' ? 'warn' : undefined };
    default:
      // A server newer than this page may log actions it does not know yet: show the raw name, never crash.
      return { text: <code>{String((e as { action: unknown }).action)}</code> };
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
  const [anchors, setAnchors] = useState<AuditAnchorsResponse | null>(null);
  const [anchoring, setAnchoring] = useState(false);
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

  const loadAnchors = useCallback(async () => {
    try {
      setAnchors(await api.auditAnchors());
    } catch {
      setAnchors(null);
    }
  }, []);
  useEffect(() => {
    void loadAnchors();
  }, [loadAnchors]);

  const anchorNow = async () => {
    setAnchoring(true);
    try {
      setAnchors(await api.auditAnchorNow());
    } catch (e) {
      setError(e instanceof ApiError ? `Anchoring failed (${e.code}).` : 'Anchoring failed.');
    } finally {
      setAnchoring(false);
    }
  };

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
                <dd>
                  {wm.recipientEmail}
                  {wm.guest ? <span className="muted"> · guest link</span> : null}
                </dd>
                <dt>{wm.guest ? 'Guest link id' : 'Recipient id'}</dt>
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
          <h3>External anchors</h3>
          <Button size="sm" onClick={() => void anchorNow()} busy={anchoring}>
            Anchor now
          </Button>
        </div>
        <div className="card-body stack">
          <p className="muted small">
            Write-once copies of the chain head, kept outside the database
            {anchors?.intervalSeconds ? `, every ${Math.round(anchors.intervalSeconds / 60)} minutes` : ''}. A rebuilt log stops matching them,
            even when the chain itself verifies.
          </p>
          {anchors?.anchors.some((a) => a.status !== 'match') ? (
            <Banner tone="danger" title="The log does not match an earlier anchor">
              History was rewritten after it was anchored. Treat the audit log as untrusted and tell your security team.
            </Banner>
          ) : null}
          {anchors && anchors.anchors.length > 0 ? (
            <table className="table">
              <thead>
                <tr>
                  <th>Anchored</th>
                  <th>Entry</th>
                  <th>Hash</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {anchors.anchors.slice(0, 8).map((a) => (
                  <tr key={`${a.seq}-${a.hash}`}>
                    <td className="nowrap muted">{formatDateTime(a.at)}</td>
                    <td className="num">#{a.seq}</td>
                    <td className="num muted" title={a.hash}>
                      {a.hash.slice(0, 12)}…
                    </td>
                    <td className={a.status === 'match' ? 'anchor-ok' : 'anchor-bad'}>
                      {a.status === 'match' ? 'Matches' : a.status === 'mismatch' ? 'Rewritten' : 'Entry gone'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="muted small">{anchors ? 'No anchors yet.' : 'Anchors could not be loaded.'}</p>
          )}
        </div>
      </section>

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
                      <td className="nowrap">{e.actor ? who(e.actor) : <span className="muted">{e.action.startsWith('GUEST_OPEN') ? 'Guest' : e.action === 'REQUEST_UPLOAD' ? 'External' : 'System'}</span>}</td>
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
