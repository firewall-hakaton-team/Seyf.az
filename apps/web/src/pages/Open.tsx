import { useEffect, useRef, useState } from 'react';
import {
  CLIENT_EVENT_REASONS,
  LABEL_RULES,
  type ClientEventReason,
  type Label,
  type OpenTransferResponse,
  type TransferLanding,
} from '@seyf/contracts';
import { fromB64, openRequestUpload, openTransfer, SeyfCryptoError, signReceipt, toB64, type FileMeta, type Manifest } from '@seyf/crypto';
import { IconAlert, IconCheck, IconClock, IconDownload, IconEye, IconFileLock, IconLock, IconRefresh, IconShieldCheck, IconX } from '../components/Icons';
import { TrustBadge } from '../components/Trust';
import { VerifyDialog, type VerifyTarget } from '../components/VerifyDialog';
import { ServerEye, b64Preview, bytesPreview, contentPreview, sha256Fingerprint, type EyeRow } from '../components/ServerEye';
import { SandboxCard } from '../components/SandboxCard';
import { ViewerFrame } from '../components/ViewerFrame';
import { Badge, Banner, Button, Countdown, Dialog, Fingerprint, LabelChip, Loading, PageHead, useNow, More } from '../components/ui';
import { api, ApiError, downloadObject } from '../lib/api';
import { downloadLimit } from '../lib/download';
import { toArrayBuffer, zero } from '../lib/bytes';
import { useApp } from '../lib/context';
import type { ContactPin } from '../lib/db';
import { formatBytes, formatDateTime, formatUtc, shortId } from '../lib/format';
import { DOC_KIND_LABEL, declaredKind, previewKind, type DocKind } from '../lib/doctype';
import { sanitizeFileName } from '../lib/filename';
import { navigate } from '../lib/router';
import { acceptKeyChange, checkContact, TrustError, type CheckedContact, type TrustState } from '../lib/trust';
import type { ViewerChannel } from '../lib/viewer';
import { onWipe } from '../lib/wipe';
import { executableKind } from '../lib/executable';
import type { SandboxVerdict } from '@seyf/contracts';

type StepState = 'pending' | 'running' | 'ok' | 'fail' | 'skipped';
type PreId = 'release' | 'sender' | 'download';

const PRE: { id: PreId; title: string; sub: string }[] = [
  { id: 'release', title: 'Server releases your sealed key', sub: 'Uses one of your opens. This is the only thing the server decides' },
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

interface OpenedFile {
  meta: FileMeta;
  name: string;
  /** what the isolated viewer shows (bytes and declared type agree), or null: download only */
  preview: DocKind | null;
  /** what the sender said the file is */
  declared: DocKind | null;
}

interface Result {
  manifest: Manifest;
  files: OpenedFile[];
  watermark: boolean;
  /** null for an upload through a file request: no directory identity, see `external` */
  sender: CheckedContact | null;
  external: { email: string } | null;
  /** for the Server's eye panel (#21): what the server sent, and a look at what only this browser derived */
  eye: { server: EyeRow[]; local: EyeRow[] };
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
  const [selected, setSelected] = useState(0);
  const [contacts, setContacts] = useState<Map<string, ContactPin>>(new Map());
  const [receipt, setReceipt] = useState<'idle' | 'sending' | 'sent' | 'failed'>('idle');

  const opened = useRef<OpenTransferResponse | null>(null);
  const openedAt = useRef<number>(0);
  const sender = useRef<CheckedContact | null>(null);
  const plaintext = useRef<Uint8Array[]>([]);

  const [channel, setChannel] = useState<ViewerChannel | null>(null);
  const [render, setRender] = useState<{ s: 'idle' | 'running' | 'done' | 'error'; pages?: number; msg?: string }>({ s: 'idle' });

  // Drop plaintext and the released key material on session wipe and when leaving the page.
  useEffect(() => {
    const drop = () => {
      zero(...plaintext.current);
      plaintext.current = [];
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
          text: 'Expired, revoked, used up, or not for you. The server gives one answer for all. No open was used.',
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
    if (landing.external) {
      // No directory key: the upload is bound to this member's request link by a tag only they can check (step 1).
      setP('sender', 'ok');
      await fromDownload(opened.current?.downloadUrl ?? '');
      return;
    }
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
          title: 'Sender’s key changed. Opening is blocked',
          text: 'It differs from the key pinned on this device. Nothing was decrypted. Reported to the audit log.',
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
    const ext = landing?.external ?? null;
    if (!o || (!s && !ext)) return;
    setRunning(true);
    setFailure(null);
    setP('download', 'running');
    setDlPct(0);
    let object: Uint8Array;
    try {
      object = await downloadObject(url, downloadLimit(fromB64(o.manifest)), setDlPct);
      setP('download', 'ok');
    } catch {
      setP('download', 'fail');
      setRunning(false);
      setFailure({
        title: 'The download was interrupted',
        text: 'You can fetch it again for 10 minutes without using another open. Stay on this page.',
        retryDownload: true,
      });
      return;
    }

    // The nine-step check. One call; it either returns verified plaintext or throws with the step.
    try {
      const common = {
        requestedTransferId: transferId,
        self: keys,
        manifestBytes: fromB64(o.manifest),
        manifestSig: fromB64(o.manifestSig),
        object,
        metaCt: fromB64(o.metaCt),
        sealedKey: fromB64(o.sealedKey),
        now: new Date(),
      };
      const out = ext
        ? openRequestUpload({ ...common, requestId: ext.requestId, senderEdPk: fromB64(ext.senderEdPk), senderTag: fromB64(ext.senderTag) })
        : openTransfer({ ...common, pinnedSenderId: s!.userId, pinnedSenderEdPk: s!.edPk });
      setNine(Array(9).fill('ok'));
      plaintext.current = out.files.map((f) => f.file);
      const files = out.files.map((f) => {
        const name = sanitizeFileName(f.meta.name);
        return { meta: f.meta, name, preview: previewKind(f.file, f.meta.type, name), declared: declaredKind(f.meta.type, name) };
      });
      const labelRule = (LABEL_RULES as Record<string, { watermark: boolean } | undefined>)[out.manifest.label];
      const self = landing?.self;
      const local: EyeRow[] = [];
      for (const [i, f] of files.entries()) {
        const n = files.length > 1 ? ` ${i + 1}` : '';
        const bytes = out.files[i]!.file;
        local.push(
          { label: `File name${n}`, value: f.name, why: i === 0 ? 'Decrypted from the encrypted name above.' : undefined },
          { label: `Type and size${n}`, value: `${f.meta.type || 'unknown'} · ${formatBytes(f.meta.size)}` },
          { label: `Content${n}`, value: contentPreview(bytes), why: i === 0 ? 'Decrypted here; never sent anywhere.' : undefined },
          {
            label: `Content fingerprint${n}`,
            value: await sha256Fingerprint(bytes),
            mono: true,
            why: i === 0 ? 'SHA-256 of the plaintext, computed here. The server has no way to compute it.' : undefined,
          },
        );
      }
      local.push({ label: 'Your private keys', value: 'In this browser, wrapped by your device key', why: 'Never uploaded except as the backup that only your recovery code opens.' });
      const eye = {
        server: [
          { label: 'Transfer id', value: transferId, mono: true, why: 'A random number; it names nothing.' },
          {
            label: 'Sender and recipients',
            value: [out.manifest.sender.id, ...out.manifest.recipients.map((r) => r.id)].join(', '),
            mono: true,
            why: ext ? 'Ids only. The sender id is the request id: a one-time key, no account.' : 'Ids only. Needed to deliver and to enforce who may open.',
          },
          ...(ext ? [{ label: 'Uploader e-mail', value: ext.email, why: 'The address that passed the e-mail code. The server knows it; it cannot read the file.' }] : []),
          { label: 'Label, expiry, opens', value: `${out.manifest.label} · until ${formatDateTime(out.manifest.expires_at)} · ${self ? `${self.opensUsed} of ${self.maxOpens} used` : '—'}`, why: 'Policy the server enforces. Visible by design.' },
          { label: 'Ciphertext size', value: `${formatBytes(out.manifest.ct_len)}${files.length > 1 ? ` in ${files.length} parts` : ''}`, why: 'Size leaks roughly how big the files are; nothing about what they say.' },
          { label: 'Stored object', value: bytesPreview(object.subarray(0, 32)), mono: true, why: 'XChaCha20-Poly1305 ciphertext. Without the file key it is noise.' },
          { label: files.length > 1 ? 'Encrypted names and types' : 'Encrypted name and type', value: b64Preview(o.metaCt), mono: true, why: 'Encrypted with a key derived from the file key.' },
          { label: 'Your sealed file key', value: b64Preview(o.sealedKey), mono: true, why: 'Sealed to your X25519 key; only your private key opens it, and the server never has it.' },
          { label: 'Signed manifest', value: b64Preview(o.manifest), mono: true, why: 'Signed by the sender; the server cannot change it without the check failing.' },
          { label: 'Watermark code', value: o.watermarkCode, mono: true, why: 'Issued for this open so a leaked page can be traced.' },
        ],
        local,
      };
      setSelected(0);
      setResult({ manifest: out.manifest, files, watermark: o.watermarkRequired || !!labelRule?.watermark, sender: s, external: ext ? { email: ext.email } : null, eye });
      if (o.receiptRequested) void sendReceipt();
      void db.listContacts().then((l) => setContacts(new Map(l.map((c) => [c.userId, c]))));
    } catch (e) {
      const step = e instanceof SeyfCryptoError && e.step ? e.step : null;
      const code = e instanceof SeyfCryptoError ? e.code : 'BAD_OBJECT';
      setNine(Array.from({ length: 9 }, (_, i) => (step === null ? 'skipped' : i + 1 < step ? 'ok' : i + 1 === step ? 'fail' : 'skipped')));
      const reason: ClientEventReason = REASON_SET.has(code) ? (code as ClientEventReason) : 'BAD_OBJECT';
      report(reason);
      setFailure({
        title: step ? `Verification failed at step ${step}: ${NINE[step - 1]?.title ?? ''}` : 'Verification failed',
        text: `Nothing was decrypted (${code}). Reported to the audit log. Do not trust this transfer.`,
      });
    } finally {
      setRunning(false);
    }
  };

  const sendReceipt = async () => {
    const o = opened.current;
    if (!o) return;
    setReceipt('sending');
    try {
      const { receipt: body, sig } = signReceipt(keys, transferId, fromB64(o.manifest), new Date(openedAt.current));
      await api.submitReceipt(transferId, { receipt: toB64(body), sig: toB64(sig) });
      setReceipt('sent');
    } catch (e) {
      setReceipt(e instanceof ApiError && e.status === 409 ? 'sent' : 'failed');
    }
  };

  const retryDownload = async () => {
    if (Date.now() - openedAt.current > 10 * 60_000) {
      setFailure({ title: 'The 10-minute window has passed', text: 'Opening again uses another open, if any are left.' });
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

  /* ---------- rendering (PDF, DOCX, XLSX) ---------- */
  const shown = result?.files[selected];
  useEffect(() => {
    const bytes = plaintext.current[selected];
    if (!result || !shown?.preview || !channel || render.s !== 'idle' || !bytes) return;
    setRender({ s: 'running' });
    const data = toArrayBuffer(bytes);
    channel
      .request({
        kind: 'render',
        data,
        watermark: { enabled: result.watermark, text: `${me.email} · ${formatUtc(new Date())}`, code: opened.current?.watermarkCode ?? '' },
      })
      .then(
        (r) => setRender(r.kind === 'rendered' ? { s: 'done', pages: r.pages } : { s: 'error', msg: `The viewer could not render this ${DOC_KIND_LABEL[shown.preview ?? 'pdf']} file.` }),
        () => setRender({ s: 'error', msg: 'The viewer did not respond.' }),
      );
  }, [result, shown, selected, channel, render.s, me.email]);

  const select = (i: number) => {
    if (i === selected) return;
    setChannel(null);
    setRender({ s: 'idle' });
    setSelected(i);
  };

  const download = (i: number) => {
    const b = plaintext.current[i];
    const f = result?.files[i];
    if (!b || !f) return;
    // Never navigate to a blob: URL (it would run in our origin). Force a download with a neutral type.
    const url = URL.createObjectURL(new Blob([b as Uint8Array<ArrayBuffer>], { type: 'application/octet-stream' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = f.name;
    a.rel = 'noopener';
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
  };

  /* ---------- render ---------- */
  if (landingError === 'not-found') {
    return (
      <>
        <PageHead title="Not available" />
        <Banner tone="info" title="This transfer does not exist or is not for you." />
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
        meta={`transfer ${shortId(transferId)}`}
        title={result ? (result.files.length > 1 ? `${result.files.length} files` : result.files[0]!.name) : landing.role === 'owner' ? 'Your transfer' : 'Encrypted file'}
      />

      {result ? (
        <>
          <ResultView
            result={result}
            selected={selected}
            onSelect={select}
            contacts={contacts}
            selfId={me.userId}
            onDownload={download}
            render={render}
            setChannel={setChannel}
            transferId={transferId}
            getBytes={() => plaintext.current[selected]}
          />
          {receipt === 'sent' ? (
            <div className="mt-16">
              <Banner tone="ok" title="Signed receipt sent">
                Your browser signed a proof of opening with your key. The sender can verify it.
              </Banner>
            </div>
          ) : null}
          {receipt === 'failed' ? (
            <div className="mt-16">
              <Banner tone="warn" title="The signed receipt could not be sent">
                <Button size="sm" onClick={() => void sendReceipt()}>
                  Send it again
                </Button>
              </Banner>
            </div>
          ) : null}
        </>
      ) : (
        <div className="grid-side">
          <div className="stack-lg">
            <section className="card">
              <div className="card-head">
                <div>
                  {landing.external ? (
                    <>
                      <div className="strong">From {landing.external.email}</div>
                      <div className="muted small">External, through your file request · e-mail checked by code, not an identity</div>
                    </>
                  ) : (
                    <>
                      <div className="strong">From {landing.senderDisplayName || landing.senderEmail}</div>
                      <div className="muted small">{landing.senderEmail} · verified on open</div>
                    </>
                  )}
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
                  <span className="muted small">Only recipients can open it.</span>
                  <span className="spacer" />
                  <Button size="sm" onClick={() => navigate('/sent')}>
                    View in Sent
                  </Button>
                </div>
              ) : null}
            </section>

            {landing.role === 'recipient' ? (
              <section className="card card-pad stack">
                <div className="section-title">Verification</div>
                <ol className="steps">
                  {PRE.map((s) => (
                    <Step
                      key={s.id}
                      state={pre[s.id]}
                      title={s.id === 'sender' && landing.external ? 'External sender: no directory key' : s.title}
                      sub={
                        s.id === 'download' && pre.download === 'running'
                          ? `${Math.round(dlPct * 100)}%`
                          : s.id === 'sender' && landing.external
                            ? 'A one-time key bound to your request link signs it; the link tag is checked at step 1'
                            : s.sub
                      }
                    />
                  ))}
                  {NINE.map((s, i) => (
                    <Step key={i} no={i + 1} state={nine[i] ?? 'pending'} title={s.title} sub={s.sub} />
                  ))}
                </ol>
                {pre.download === 'running' ? <progress className="bar" max={1} value={dlPct} /> : null}
                <p className="muted tiny">Plaintext exists only if all nine checks pass.</p>
              </section>
            ) : null}
          </div>

          {landing.role === 'recipient' ? (
            <aside className="card sticky-side action-side">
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
                      <p className="small">
                        Uses 1 of your {left} {left === 1 ? 'open' : 'opens'}.
                      </p>
                      {self.receiptRequested ? (
                        <p className="small">The sender asked for a signed receipt. After the checks pass, your browser signs one with your key.</p>
                      ) : null}
                      <Button variant="primary" size="lg" block onClick={() => void start()} busy={running}>
                        Open securely
                      </Button>
                      <More label="What happens">
                        <p className="muted small">The server releases your key once. The file is checked and decrypted here. If the download breaks, you can retry for 10 minutes.</p>
                      </More>
                    </>
                  ) : landing.approval === 'pending' ? (
                    <Banner tone="warn" title="Waiting for approval">
                      A second person at the sender’s organisation must approve this strictly confidential file before you can open it. You get an e-mail when it is approved.
                    </Banner>
                  ) : (
                    <Banner tone="info" title={self?.revoked ? 'Access was revoked by the sender' : left === 0 ? 'You have used all opens' : 'This transfer can no longer be opened'}>
                      {self?.revoked ? null : 'Ask the sender to send it again.'}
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
      <span title={sub}>{title}</span>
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
        <div className="muted tiny">Pinned</div>
        <Fingerprint value={c.previous?.fpText ?? 'none'} />
      </div>
      <div>
        <div className="muted tiny">New</div>
        <Fingerprint value={c.fpText} changed />
      </div>
      <label className="check">
        <input type="checkbox" checked={compared} onChange={(e) => setCompared(e.target.checked)} />
        <span>I checked the new fingerprint with {c.displayName || c.email} directly</span>
      </label>
      <label className="check">
        <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} />
        <span>I understand an unexpected key may be an impostor</span>
      </label>
      <Button variant="danger" disabled={!understood} onClick={() => onAccept(compared)}>
        Accept the new key and continue
      </Button>
    </div>
  );
}

function ResultView({
  result,
  selected,
  onSelect,
  contacts,
  selfId,
  onDownload,
  render,
  setChannel,
  transferId,
  getBytes,
}: {
  result: Result;
  selected: number;
  onSelect: (i: number) => void;
  contacts: Map<string, ContactPin>;
  selfId: string;
  onDownload: (i: number) => void;
  render: { s: string; pages?: number; msg?: string };
  setChannel: (c: ViewerChannel | null) => void;
  transferId: string;
  getBytes: () => Uint8Array | undefined;
}) {
  const m = result.manifest;
  const s = result.sender;
  const [senderTrust, setSenderTrust] = useState<TrustState>(s?.trust ?? 'pinned');
  const [verifying, setVerifying] = useState<VerifyTarget | null>(null);
  const others = m.recipients.filter((r) => r.id !== selfId);
  const label = m.label as Label;
  const file = result.files[selected]!;
  const many = result.files.length > 1;
  // Files this browser cannot show are not downloaded blind: programs only after the sandbox has checked them
  // (never when it says malicious); other unpreviewed files after the check or an explicit "download unchecked".
  const program = file.preview ? null : executableKind(file.name, getBytes());
  const [verdicts, setVerdicts] = useState<Record<string, SandboxVerdict>>({});
  const [unchecked, setUnchecked] = useState<Record<string, boolean>>({});
  const [confirming, setConfirming] = useState(false);
  const verdict = verdicts[file.name];
  const gated = !file.preview;
  const canDownload = !gated || (verdict ? verdict !== 'malicious' : !program && unchecked[file.name] === true);
  const askDownload = () => (gated && verdict !== 'clean' ? setConfirming(true) : onDownload(selected));
  return (
    <div className="stack-lg">
      <Banner tone="accent" title="Verified and decrypted in this browser" icon={<IconShieldCheck />}>
        All nine checks passed. Details below come from the sender’s signature.
      </Banner>
      <div className="grid-side">
        <section className="card">
          <div className="card-head">
            <h3>Signed details</h3>
            <LabelChip label={label} />
          </div>
          <div className="card-body">
            <dl className="kv">
              <dt>Sender</dt>
              <dd>
                {s ? (
                  <>
                    <div className="row wrap">
                      <span className="strong">{s.displayName || s.email}</span>
                      <span className="muted">{s.email}</span>
                      <TrustBadge trust={senderTrust} onVerify={() => setVerifying(s)} />
                    </div>
                    <div className="mt-8">
                      <Fingerprint value={s.fpText} />
                    </div>
                  </>
                ) : (
                  <div className="row wrap">
                    <span className="strong">{result.external?.email}</span>
                    <Badge tone="warn">External</Badge>
                    <span className="muted small">Came through your file request link. The e-mail was checked with a code; it is not a verified identity.</span>
                  </div>
                )}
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
              <dt>{many ? 'Files' : 'File'}</dt>
              <dd className="break">
                {many ? (
                  <ul className="file-list">
                    {result.files.map((f, i) => (
                      <li key={i}>
                        <button type="button" className={`file-choice ${i === selected ? 'active' : ''}`} aria-pressed={i === selected} onClick={() => onSelect(i)}>
                          <span className="ellipsis">{f.name}</span> <span className="muted">· {formatBytes(f.meta.size)}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <>
                    {file.name} <span className="muted">· {formatBytes(file.meta.size)}</span>
                  </>
                )}
              </dd>
            </dl>
          </div>
        </section>
        <aside className="card card-pad stack sticky-side">
          {many ? <div className="strong small break">{file.name}</div> : null}
          {file.preview ? (
            <>
              <div className="strong small">Isolated viewer</div>
              <p className="small muted">
                Rendered in a sandbox with no network.
                {result.watermark ? ' Pages carry your e-mail, the time and a trace code.' : ''}
              </p>
              {result.watermark ? (
                <p className="tiny muted">Download is off for this label.</p>
              ) : (
                <Button onClick={() => onDownload(selected)}>
                  <IconDownload /> Download
                </Button>
              )}
            </>
          ) : (
            <>
              {program ? (
                <Banner tone="danger" title={`${program}: this file can run code`} icon={<IconAlert />}>
                  Seyf does not show or run programs. Download is off until the sandbox has checked it.
                </Banner>
              ) : (
                <p className="small muted">This type is not previewed, so nothing has checked it yet. Run the sandbox check first.</p>
              )}
              {verdict === 'malicious' ? (
                <p className="small">The sandbox found it malicious. Download is off; tell your security team.</p>
              ) : canDownload ? (
                <Button variant={verdict === 'clean' ? 'primary' : 'secondary'} onClick={askDownload}>
                  <IconDownload /> Download {file.name}
                </Button>
              ) : program ? null : (
                <Button variant="ghost" onClick={() => setConfirming(true)}>
                  Download without checking…
                </Button>
              )}
            </>
          )}
          <p className="tiny muted">Leaving this page clears the file from memory.</p>
        </aside>
      </div>
      {file.preview ? (
        <section className="stack">
          {render.s === 'running' || render.s === 'idle' ? (
            <div className="row small muted">
              <span className="spinner" aria-hidden="true" /> Rendering…
            </div>
          ) : null}
          {render.s === 'error' ? <Banner tone="danger" title={render.msg ?? 'The viewer failed.'} /> : null}
          {render.s === 'done' ? (
            <div className="row small muted">
              <IconCheck width={14} height={14} /> {render.pages} page{render.pages === 1 ? '' : 's'}
              {result.watermark ? ' · watermarked' : ''}
            </div>
          ) : null}
          <ViewerFrame key={selected} visible title="Document viewer (isolated)" onChannel={setChannel} />
        </section>
      ) : null}
      {!file.preview && file.declared ? (
        <Banner tone="warn" title={`Marked as ${DOC_KIND_LABEL[file.declared]}, but it is not one`} icon={<IconAlert />}>
          Not previewed. Download only if you expected it.
        </Banner>
      ) : null}
      <SandboxCard
        transferId={transferId}
        name={file.name}
        getBytes={getBytes}
        required={gated && !verdict}
        onVerdict={(v) => setVerdicts((m) => ({ ...m, [file.name]: v }))}
      />
      <Dialog
        open={confirming}
        onClose={() => setConfirming(false)}
        tone="danger"
        icon={<IconAlert />}
        title={verdict === 'suspicious' ? 'Download a suspicious file?' : 'Download without checking?'}
        footer={
          <>
            <Button onClick={() => setConfirming(false)}>Cancel</Button>
            <Button
              variant="danger"
              onClick={() => {
                setConfirming(false);
                setUnchecked((m) => ({ ...m, [file.name]: true }));
                onDownload(selected);
              }}
            >
              Download anyway
            </Button>
          </>
        }
      >
        <p className="small">
          {verdict === 'suspicious'
            ? 'The sandbox flagged this file. Open it only if you expected exactly this file from this sender.'
            : 'Nothing has checked this file. It may contain anything the sender put in it. Open it only if you expected exactly this file from this sender.'}
        </p>
      </Dialog>
      <More label="Server's eye: what the server holds for this transfer">
        <ServerEye server={result.eye.server} local={result.eye.local} />
      </More>
      <VerifyDialog target={verifying} onClose={() => setVerifying(null)} onVerified={() => setSenderTrust('verified')} />
    </div>
  );
}
