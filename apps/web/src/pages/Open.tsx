import { useEffect, useRef, useState } from 'react';
import {
  CLIENT_EVENT_REASONS,
  LABEL_RULES,
  SIZES,
  type ClientEventReason,
  type Label,
  type OpenTransferResponse,
  type TransferLanding,
} from '@seyf/contracts';
import { fromB64, openTransfer, SeyfCryptoError, type FileMeta, type Manifest } from '@seyf/crypto';
import { IconAlert, IconCheck, IconClock, IconDownload, IconEye, IconFileLock, IconLock, IconRefresh, IconShieldCheck, IconX } from '../components/Icons';
import { TrustBadge } from '../components/Trust';
import { VerifyDialog, type VerifyTarget } from '../components/VerifyDialog';
import { ViewerFrame } from '../components/ViewerFrame';
import { Badge, Banner, Button, Countdown, Fingerprint, LabelChip, Loading, PageHead, useNow } from '../components/ui';
import { api, ApiError, downloadObject } from '../lib/api';
import { toArrayBuffer, zero } from '../lib/bytes';
import { useApp } from '../lib/context';
import type { ContactPin } from '../lib/db';
import { formatBytes, formatDateTime, formatUtc, shortId } from '../lib/format';
import { extensionOf, sanitizeFileName } from '../lib/filename';
import { navigate } from '../lib/router';
import { acceptKeyChange, checkContact, TrustError, type CheckedContact, type TrustState } from '../lib/trust';
import type { ViewerChannel } from '../lib/viewer';
import { onWipe } from '../lib/wipe';

type StepState = 'pending' | 'running' | 'ok' | 'fail' | 'skipped';
type PreId = 'release' | 'sender' | 'download';

const PRE: { id: PreId; title: string; sub: string }[] = [
  { id: 'release', title: 'Server releases your sealed key', sub: 'Uses one of your opens — the only thing the server decides' },
  { id: 'sender', title: 'Sender’s key checked against your pin', sub: 'Signature on the directory record, then compared with the key this device pinned' },
  { id: 'download', title: 'Encrypted file downloaded', sub: 'Straight from the object store; still ciphertext' },
];

const NINE: { title: string; sub: string }[] = [
  { title: 'Manifest signed by the pinned sender key', sub: 'Forged or injected transfers stop here' },
  { title: 'Format is seyf-v1', sub: 'No downgrade to another format' },
  { title: 'Transfer id matches this link', sub: 'No swapping in another transfer' },
  { title: 'You are a named recipient, with your own key', sub: 'Detects a substituted recipient key' },
  { title: 'Not expired by this device’s clock', sub: 'Advisory; the server enforces expiry' },
  { title: 'Ciphertext length and hashes match', sub: 'Tampered, truncated or swapped objects stop here' },
  { title: 'Sealed key opens and is bound to this transfer and to you', sub: 'Swapped sealed keys stop here' },
  { title: 'Key commitment matches', sub: 'The sender cannot show different recipients different files' },
  { title: 'Name and every chunk decrypt, final chunk present', sub: 'Only now is any plaintext handed to the page' },
];

const REASON_SET = new Set<string>(CLIENT_EVENT_REASONS);

interface Result {
  manifest: Manifest;
  meta: FileMeta;
  name: string;
  isPdf: boolean;
  watermark: boolean;
  sender: CheckedContact;
}

export function OpenPage({ transferId }: { transferId: string }) {
  const { db, keys, me } = useApp();
  const now = useNow();
  const [landing, setLanding] = useState<TransferLanding | null>(null);
  const [landingError, setLandingError] = useState<string | null>(null);

  const [pre, setPre] = useState<Record<PreId, StepState>>({ release: 'pending', sender: 'pending', download: 'pending' });
  const [nine, setNine] = useState<StepState[]>(Array(9).fill('pending'));
  const [dlPct, setDlPct] = useState(0);
  const [running, setRunning] = useState(false);
  const [failure, setFailure] = useState<{ title: string; text: string; retryDownload?: boolean; senderChange?: CheckedContact } | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [contacts, setContacts] = useState<Map<string, ContactPin>>(new Map());

  const opened = useRef<OpenTransferResponse | null>(null);
  const openedAt = useRef<number>(0);
  const sender = useRef<CheckedContact | null>(null);
  const plaintext = useRef<Uint8Array | null>(null);

  const [channel, setChannel] = useState<ViewerChannel | null>(null);
  const [render, setRender] = useState<{ s: 'idle' | 'running' | 'done' | 'error'; pages?: number; msg?: string }>({ s: 'idle' });

  // Drop plaintext and the released key material on session wipe and when leaving the page.
  useEffect(() => {
    const drop = () => {
      zero(plaintext.current);
      plaintext.current = null;
      opened.current = null;
    };
    const un = onWipe(drop);
    return () => {
      un();
      drop();
    };
  }, []);

  useEffect(() => {
    api.landing(transferId).then(setLanding, (e) =>
      setLandingError(e instanceof ApiError && e.status === 404 ? 'not-found' : e instanceof ApiError ? `The transfer could not be loaded (${e.code}).` : 'The transfer could not be loaded.'),
    );
  }, [transferId]);

  const setP = (id: PreId, s: StepState) => setPre((p) => ({ ...p, [id]: s }));

  const report = (reason: ClientEventReason) => {
    void api.reportEvent(transferId, { type: 'DECRYPT_FAILED', reason }).catch(() => undefined);
  };

  /* ---------- the open sequence ---------- */
  const start = async () => {
    if (!landing) return;
    setRunning(true);
    setFailure(null);
    setP('release', 'running');
    try {
      opened.current = await api.open(transferId);
      openedAt.current = Date.now();
      setP('release', 'ok');
      void api.landing(transferId).then(setLanding, () => undefined); // counters changed
    } catch (e) {
      setP('release', 'fail');
      setRunning(false);
      if (e instanceof ApiError && e.status === 410) {
        setFailure({
          title: 'This transfer cannot be opened',
          text: 'It may have expired, been revoked, used all its opens, or not be addressed to you. The server deliberately gives the same answer for all of these. No open was used.',
        });
      } else {
        setFailure({ title: 'The key could not be released', text: e instanceof ApiError ? `The server answered ${e.status} ${e.code}.` : 'The server could not be reached.' });
      }
      return;
    }
    await fromSender();
  };

  const fromSender = async () => {
    if (!landing) return;
    setRunning(true);
    setP('sender', 'running');
    try {
      const rec = await api.userKey(landing.senderId);
      const c = await checkContact(db, rec, landing.senderId);
      if (c.trust === 'changed') {
        await db.log({ kind: 'sender-key-changed', userId: c.userId, email: c.email, oldFp: c.previous?.fpText ?? null, newFp: c.fpText });
        report('SENDER_KEY_CHANGED');
        setP('sender', 'fail');
        setRunning(false);
        setFailure({
          title: 'The sender’s key has changed — opening is blocked',
          text: 'The directory now returns a different key for the sender than the one this device pinned. Until you accept the new key, nothing is decrypted. The event was reported to the audit log.',
          senderChange: c,
        });
        return;
      }
      sender.current = c;
      setP('sender', 'ok');
    } catch (e) {
      setP('sender', 'fail');
      setRunning(false);
      if (e instanceof TrustError) {
        report('BAD_SIGNATURE');
        setFailure({ title: 'The sender’s key record did not verify', text: `${e.message} Nothing was decrypted.` });
      } else {
        setFailure({ title: 'The sender’s key could not be fetched', text: e instanceof ApiError ? `The server answered ${e.status} ${e.code}.` : 'The server could not be reached.' });
      }
      return;
    }
    await fromDownload(opened.current?.downloadUrl ?? '');
  };

  const fromDownload = async (url: string) => {
    const o = opened.current;
    const s = sender.current;
    if (!o || !s) return;
    setRunning(true);
    setFailure(null);
    setP('download', 'running');
    setDlPct(0);
    let object: Uint8Array;
    try {
      object = await downloadObject(url, SIZES.OBJECT_MAX, setDlPct);
      setP('download', 'ok');
    } catch {
      setP('download', 'fail');
      setRunning(false);
      setFailure({
        title: 'The download was interrupted',
        text: 'Your key was already released for this open. For 10 minutes after opening you can fetch the encrypted file again without using another open — as long as you stay on this page.',
        retryDownload: true,
      });
      return;
    }

    // The nine-step check. One call; it either returns verified plaintext or throws with the step.
    try {
      const out = openTransfer({
        requestedTransferId: transferId,
        self: keys,
        pinnedSenderId: s.userId,
        pinnedSenderEdPk: s.edPk,
        manifestBytes: fromB64(o.manifest),
        manifestSig: fromB64(o.manifestSig),
        object,
        metaCt: fromB64(o.metaCt),
        sealedKey: fromB64(o.sealedKey),
        now: new Date(),
      });
      setNine(Array(9).fill('ok'));
      plaintext.current = out.file;
      const name = sanitizeFileName(out.meta.name);
      const pdfMagic = out.file.length >= 5 && out.file[0] === 0x25 && out.file[1] === 0x50 && out.file[2] === 0x44 && out.file[3] === 0x46 && out.file[4] === 0x2d;
      const isPdf = pdfMagic && (out.meta.type === 'application/pdf' || extensionOf(name) === 'pdf');
      const labelRule = (LABEL_RULES as Record<string, { watermark: boolean } | undefined>)[out.manifest.label];
      setResult({ manifest: out.manifest, meta: out.meta, name, isPdf, watermark: o.watermarkRequired || !!labelRule?.watermark, sender: s });
      void db.listContacts().then((l) => setContacts(new Map(l.map((c) => [c.userId, c]))));
    } catch (e) {
      const step = e instanceof SeyfCryptoError && e.step ? e.step : null;
      const code = e instanceof SeyfCryptoError ? e.code : 'BAD_OBJECT';
      setNine(Array.from({ length: 9 }, (_, i) => (step === null ? 'skipped' : i + 1 < step ? 'ok' : i + 1 === step ? 'fail' : 'skipped')));
      const reason: ClientEventReason = REASON_SET.has(code) ? (code as ClientEventReason) : 'BAD_OBJECT';
      report(reason);
      setFailure({
        title: step ? `Verification failed at step ${step}: ${NINE[step - 1]?.title ?? ''}` : 'Verification failed',
        text: `Nothing was decrypted or shown (${code}). This was reported to the audit log as a failed decryption. Do not trust this transfer; tell the sender and your security team.`,
      });
    } finally {
      setRunning(false);
    }
  };

  const retryDownload = async () => {
    if (Date.now() - openedAt.current > 10 * 60_000) {
      setFailure({ title: 'The 10-minute window has passed', text: 'A new download link can only be issued within 10 minutes of opening. Opening again would use another open, if any are left.' });
      return;
    }
    try {
      const { downloadUrl } = await api.downloadUrl(transferId);
      await fromDownload(downloadUrl);
    } catch (e) {
      setFailure({ title: 'A new download link was refused', text: e instanceof ApiError ? `The server answered ${e.status} ${e.code}.` : 'The server could not be reached.' });
    }
  };

  const acceptSender = async (c: CheckedContact, compared: boolean) => {
    const next = await acceptKeyChange(db, c, compared);
    sender.current = next;
    setFailure(null);
    setP('sender', 'ok');
    await fromDownload(opened.current?.downloadUrl ?? '');
  };

  /* ---------- PDF rendering ---------- */
  useEffect(() => {
    if (!result?.isPdf || !channel || render.s !== 'idle' || !plaintext.current) return;
    setRender({ s: 'running' });
    const data = toArrayBuffer(plaintext.current);
    channel
      .request({
        kind: 'render',
        data,
        watermark: { enabled: result.watermark, text: `${me.email} · ${formatUtc(new Date())}`, code: opened.current?.watermarkCode ?? '' },
      })
      .then(
        (r) => setRender(r.kind === 'rendered' ? { s: 'done', pages: r.pages } : { s: 'error', msg: 'The viewer could not render this PDF.' }),
        () => setRender({ s: 'error', msg: 'The viewer did not respond.' }),
      );
  }, [result, channel, render.s, me.email]);

  const download = () => {
    const b = plaintext.current;
    if (!b || !result) return;
    // Never navigate to a blob: URL (it would run in our origin). Force a download with a neutral type.
    const url = URL.createObjectURL(new Blob([b as Uint8Array<ArrayBuffer>], { type: 'application/octet-stream' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = result.name;
    a.rel = 'noopener';
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
  };

  /* ---------- render ---------- */
  if (landingError === 'not-found') {
    return (
      <>
        <PageHead eyebrow="Transfer" title="Not available" />
        <Banner tone="info" title="This transfer does not exist or is not addressed to you.">
          The server answers the same way in both cases, so this page cannot tell you which.
        </Banner>
      </>
    );
  }
  if (landingError) return <Banner tone="danger" title={landingError} />;
  if (!landing) return <Loading text="Loading transfer…" />;

  const self = landing.self;
  const left = self ? Math.max(0, self.maxOpens - self.opensUsed) : 0;
  const started = pre.release !== 'pending';

  return (
    <>
      <PageHead
        eyebrow={`Transfer ${shortId(transferId)}`}
        title={result ? result.name : landing.role === 'owner' ? 'A transfer you sent' : 'Encrypted file for you'}
        sub={result ? undefined : 'Nothing is downloaded or decrypted until you choose to open it.'}
      />

      {result ? (
        <ResultView result={result} contacts={contacts} selfId={me.userId} onDownload={download} render={render} setChannel={setChannel} />
      ) : (
        <div className="grid-side">
          <div className="stack-lg">
            <section className="card">
              <div className="card-head">
                <div className="row">
                  <div className="file-icon accent">
                    <IconFileLock />
                  </div>
                  <div>
                    <div className="strong">From {landing.senderDisplayName || landing.senderEmail}</div>
                    <div className="muted small">{landing.senderEmail} · directory information, not yet verified</div>
                  </div>
                </div>
                <LabelChip label={landing.label} />
              </div>
              <div className="card-body">
                <dl className="kv">
                  <dt>Sent</dt>
                  <dd>{formatDateTime(landing.createdAt)}</dd>
                  <dt>Expires</dt>
                  <dd>
                    {formatDateTime(landing.expiresAt)} · <Countdown until={landing.expiresAt} now={now} />
                  </dd>
                  {self ? (
                    <>
                      <dt>Your opens</dt>
                      <dd>
                        {left} of {self.maxOpens} left
                      </dd>
                    </>
                  ) : null}
                </dl>
              </div>
              {landing.role === 'owner' ? (
                <div className="card-foot row">
                  <span className="muted small">You sent this transfer. Only its recipients can open it.</span>
                  <span className="spacer" />
                  <Button size="sm" onClick={() => navigate('/sent')}>
                    See status in Sent
                  </Button>
                </div>
              ) : null}
            </section>

            {landing.role === 'recipient' ? (
              <section className="card card-pad stack">
                <div className="section-title">
                  <IconShieldCheck width={18} height={18} className="muted" /> Verification
                </div>
                <ol className="steps">
                  {PRE.map((s) => (
                    <Step key={s.id} state={pre[s.id]} title={s.title} sub={s.id === 'download' && pre.download === 'running' ? `${Math.round(dlPct * 100)}%` : s.sub} />
                  ))}
                  {NINE.map((s, i) => (
                    <Step key={i} no={i + 1} state={nine[i] ?? 'pending'} title={s.title} sub={s.sub} />
                  ))}
                </ol>
                {pre.download === 'running' ? <progress className="bar" max={1} value={dlPct} /> : null}
                <p className="muted tiny">Steps 1–9 run together in one verified call; plaintext exists only if all nine pass.</p>
              </section>
            ) : null}
          </div>

          {landing.role === 'recipient' ? (
            <aside className="card sticky-side">
              <div className="card-body stack">
                {failure ? (
                  <Banner tone="danger" title={failure.title}>
                    {failure.text}
                  </Banner>
                ) : null}
                {failure?.senderChange ? <SenderChange c={failure.senderChange} onAccept={(cmp) => void acceptSender(failure.senderChange as CheckedContact, cmp)} /> : null}
                {failure?.retryDownload ? (
                  <Button variant="primary" block onClick={() => void retryDownload()} busy={running}>
                    <IconRefresh /> Fetch the file again
                  </Button>
                ) : null}
                {!started ? (
                  self?.openable ? (
                    <>
                      <div className="stack small">
                        <div className="row">
                          <IconEye width={16} height={16} className="muted" />
                          <span>
                            Opening uses <b>1 of your {left}</b> remaining {left === 1 ? 'open' : 'opens'}.
                          </span>
                        </div>
                        <div className="row">
                          <IconLock width={16} height={16} className="muted" />
                          <span>The file is decrypted in this browser only after every check passes.</span>
                        </div>
                        <div className="row">
                          <IconClock width={16} height={16} className="muted" />
                          <span>
                            “One-time” means one key release by the server. If the download is interrupted, you can fetch the file again
                            for 10 minutes without using another open.
                          </span>
                        </div>
                      </div>
                      <Button variant="primary" size="lg" block onClick={() => void start()} busy={running}>
                        <IconLock /> Open securely
                      </Button>
                    </>
                  ) : (
                    <Banner tone="info" title={self?.revoked ? 'Access was revoked by the sender' : left === 0 ? 'You have used all opens' : 'This transfer can no longer be opened'}>
                      {self?.revoked ? 'The server no longer releases the key for you.' : 'Ask the sender to send it again if you still need it.'}
                    </Banner>
                  )
                ) : running ? (
                  <div className="row small">
                    <span className="spinner" aria-hidden="true" /> Working…
                  </div>
                ) : null}
              </div>
            </aside>
          ) : null}
        </div>
      )}
    </>
  );
}

function Step({ state, title, sub, no }: { state: StepState; title: string; sub: string; no?: number }) {
  return (
    <li className={`step ${state === 'pending' ? '' : state}`}>
      <span className="ind">{state === 'ok' ? <IconCheck /> : state === 'fail' ? <IconX /> : null}</span>
      <span>
        {title}
        <span className="step-sub">{sub}</span>
      </span>
      <span className="step-no">{no ? `${no}/9` : ''}</span>
    </li>
  );
}

function SenderChange({ c, onAccept }: { c: CheckedContact; onAccept: (compared: boolean) => void }) {
  const [compared, setCompared] = useState(false);
  const [understood, setUnderstood] = useState(false);
  return (
    <div className="panel stack small">
      <div>
        <div className="muted tiny">Pinned fingerprint</div>
        <Fingerprint value={c.previous?.fpText ?? '—'} />
      </div>
      <div>
        <div className="muted tiny">New fingerprint from the directory</div>
        <Fingerprint value={c.fpText} changed />
      </div>
      <label className="check">
        <input type="checkbox" checked={compared} onChange={(e) => setCompared(e.target.checked)} />
        <span>I compared the new fingerprint with {c.displayName || c.email} in person or on a call I trust.</span>
      </label>
      <label className="check">
        <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} />
        <span>I understand that a key I did not expect may belong to someone impersonating the sender.</span>
      </label>
      <Button variant="danger" disabled={!understood} onClick={() => onAccept(compared)}>
        Accept the new key and continue
      </Button>
    </div>
  );
}

function ResultView({
  result,
  contacts,
  selfId,
  onDownload,
  render,
  setChannel,
}: {
  result: Result;
  contacts: Map<string, ContactPin>;
  selfId: string;
  onDownload: () => void;
  render: { s: string; pages?: number; msg?: string };
  setChannel: (c: ViewerChannel | null) => void;
}) {
  const m = result.manifest;
  const s = result.sender;
  const [senderTrust, setSenderTrust] = useState<TrustState>(s.trust);
  const [verifying, setVerifying] = useState<VerifyTarget | null>(null);
  const others = m.recipients.filter((r) => r.id !== selfId);
  const label = m.label as Label;
  return (
    <div className="stack-lg">
      <Banner tone="accent" title="Verified and decrypted in this browser" icon={<IconShieldCheck />}>
        All nine checks passed. The details below come from the manifest the sender signed — not from the server.
      </Banner>
      <div className="grid-side">
        <section className="card">
          <div className="card-head">
            <h3>From the signed manifest</h3>
            <LabelChip label={label} />
          </div>
          <div className="card-body">
            <dl className="kv">
              <dt>Sender</dt>
              <dd>
                <div className="row wrap">
                  <span className="strong">{s.displayName || s.email}</span>
                  <span className="muted">{s.email}</span>
                  <TrustBadge trust={senderTrust} onVerify={() => setVerifying(s)} />
                </div>
                <div className="mt-8">
                  <Fingerprint value={s.fpText} />
                </div>
              </dd>
              <dt>Recipients</dt>
              <dd>
                You{others.length ? ` and ${others.length} other${others.length > 1 ? 's' : ''}` : ''}
                {others.length ? (
                  <div className="muted small mt-4">
                    {others.map((r) => contacts.get(r.id)?.email ?? `user ${shortId(r.id)}`).join(', ')}
                  </div>
                ) : null}
              </dd>
              <dt>Sent</dt>
              <dd>{formatDateTime(m.created_at)}</dd>
              <dt>Expires</dt>
              <dd>{formatDateTime(m.expires_at)}</dd>
              <dt>Opens</dt>
              <dd>up to {m.max_opens} per recipient</dd>
              <dt>File</dt>
              <dd className="break">
                {result.name} <span className="muted">· {formatBytes(result.meta.size)}</span>
              </dd>
            </dl>
          </div>
        </section>
        <aside className="card card-pad stack sticky-side">
          {result.isPdf ? (
            <>
              <div className="row">
                <Badge tone="accent" icon={<IconEye />}>
                  Viewing in the isolated viewer
                </Badge>
              </div>
              <p className="small muted">
                The PDF is rendered in a sandboxed frame on a separate origin with no network access.
                {result.watermark ? ' Each page carries a watermark with your e-mail, the time and a code the server can trace to this open.' : ''}
              </p>
              {result.watermark ? (
                <p className="tiny muted">Download is disabled for watermarked labels. Anything shown on screen can still be photographed.</p>
              ) : (
                <Button onClick={onDownload}>
                  <IconDownload /> Download
                </Button>
              )}
            </>
          ) : (
            <>
              <p className="small">
                This file type is not shown in the browser. Download it and open it with the right application. It is saved as raw bytes; check
                the name before opening it.
              </p>
              <Button variant="primary" onClick={onDownload}>
                <IconDownload /> Download {result.name}
              </Button>
            </>
          )}
          <p className="tiny muted">
            The server released your key once. Leaving this page clears the decrypted file from memory; if you saved a copy, it is yours to
            protect.
          </p>
        </aside>
      </div>
      {result.isPdf ? (
        <section className="stack">
          {render.s === 'running' || render.s === 'idle' ? (
            <div className="row small muted">
              <span className="spinner" aria-hidden="true" /> Rendering in the isolated viewer…
            </div>
          ) : null}
          {render.s === 'error' ? <Banner tone="danger" title={render.msg ?? 'The viewer failed.'} /> : null}
          {render.s === 'done' ? (
            <div className="row small muted">
              <IconCheck width={14} height={14} /> {render.pages} page{render.pages === 1 ? '' : 's'}
              {result.watermark ? ' · watermarked' : ''}
            </div>
          ) : null}
          <ViewerFrame visible title="Document viewer (isolated)" onChannel={setChannel} />
        </section>
      ) : null}
      {!result.isPdf && result.meta.type === 'application/pdf' ? (
        <Banner tone="warn" title="Declared as PDF, but the content is not a PDF" icon={<IconAlert />}>
          It was not sent to the viewer. Download it only if you expected this file.
        </Banner>
      ) : null}
      <VerifyDialog target={verifying} onClose={() => setVerifying(null)} onVerified={() => setSenderTrust('verified')} />
    </div>
  );
}
