import { useCallback, useEffect, useRef, useState } from 'react';
import {
  LABEL_RULES,
  LABELS,
  OVERRIDE_REASONS,
  SIZES,
  type CreateTransferRequest,
  type Label,
  type OverrideReason,
  type PolicyRule,
  type PublicKeyRecord,
  type Verdict,
} from '@seyf/contracts';
import { encryptTransfer, randomUuidV4, toB64 } from '@seyf/crypto';
import {
  IconAlert,
  IconFile,
  IconFingerprint,
  IconLock,
  IconScan,
  IconSearch,
  IconSend,
  IconShieldCheck,
  IconUpload,
  IconX,
  IconCheck,
  IconInfo,
} from '../components/Icons';
import { TrustBadge } from '../components/Trust';
import { ViewerFrame } from '../components/ViewerFrame';
import { Badge, Banner, Button, CopyButton, Dialog, Fingerprint, LabelChip, PageHead, initials } from '../components/ui';
import { api, ApiError, uploadWithRetry } from '../lib/api';
import { toArrayBuffer } from '../lib/bytes';
import { useApp } from '../lib/context';
import { ENV } from '../lib/env';
import { formatBytes, formatHours, isoSeconds } from '../lib/format';
import { extensionOf, sanitizeFileName } from '../lib/filename';
import { LABEL_INFO, OVERRIDE_INFO, RULE_INFO, expiryChoices, labelImplications } from '../lib/labels';
import { navigate } from '../lib/router';
import { acceptKeyChange, checkContact, TrustError, type CheckedContact } from '../lib/trust';
import type { ViewerChannel } from '../lib/viewer';
import { onWipe } from '../lib/wipe';

const MAX_FILE = 100 * 1024 * 1024;

type Scan =
  | { s: 'idle' }
  | { s: 'running' }
  | { s: 'done'; verdict: Verdict; rules: PolicyRule[]; counts: Partial<Record<PolicyRule, number>>; note?: string };

type Stage = 'encrypt' | 'register' | 'upload' | 'complete';
const STAGES: { id: Stage; title: string; sub: string }[] = [
  { id: 'encrypt', title: 'Encrypt in this browser', sub: 'Fresh file key, chunked XChaCha20-Poly1305, signed manifest, one sealed key per recipient' },
  { id: 'register', title: 'Register the transfer', sub: 'Server stores the signed manifest and sealed keys; it cannot open them' },
  { id: 'upload', title: 'Upload ciphertext', sub: 'Straight to the object store with a short-lived, size-bound URL' },
  { id: 'complete', title: 'Confirm upload', sub: 'Server checks the stored size against the signed length' },
];

interface Sent {
  transferId: string;
  name: string;
  recipients: CheckedContact[];
}

function defaults(label: Label): { expiry: number; opens: number } {
  const r = LABEL_RULES[label];
  return { expiry: Math.min(168, r.maxExpiryHours), opens: Math.min(3, r.maxOpensMax) };
}

const nextPaint = () => new Promise<void>((r) => requestAnimationFrame(() => setTimeout(r, 0)));

export function SendPage() {
  const { db, keys, me } = useApp();

  /* file */
  const [file, setFile] = useState<{ name: string; type: string; size: number } | null>(null);
  const bytes = useRef<Uint8Array | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  /* policy check */
  const [channel, setChannel] = useState<ViewerChannel | null>(null);
  const [viewerBroken, setViewerBroken] = useState<string | null>(null);
  const [scan, setScan] = useState<Scan>({ s: 'idle' });
  const scanSeq = useRef(0);

  /* recipients */
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<PublicKeyRecord[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [recipients, setRecipients] = useState<CheckedContact[]>([]);
  const [review, setReview] = useState<CheckedContact | null>(null);
  const [compared, setCompared] = useState(false);
  const [understood, setUnderstood] = useState(false);

  /* classification */
  const [label, setLabel] = useState<Label>('internal');
  const [expiry, setExpiry] = useState(defaults('internal').expiry);
  const [opens, setOpens] = useState(defaults('internal').opens);
  const [override, setOverride] = useState<OverrideReason | null>(null);

  /* sending */
  const [stage, setStage] = useState<Stage | null>(null);
  const [uploadPct, setUploadPct] = useState(0);
  const [sendError, setSendError] = useState<string | null>(null);
  const [sent, setSent] = useState<Sent | null>(null);

  // Plaintext is dropped on session wipe and when leaving the page.
  useEffect(() => {
    const drop = () => {
      bytes.current?.fill(0);
      bytes.current = null;
    };
    const un = onWipe(drop);
    return () => {
      un();
      drop();
    };
  }, []);

  /* ---------- file ---------- */
  const pick = async (f: File | undefined) => {
    setFileError(null);
    setSent(null);
    if (!f) return;
    if (f.size > MAX_FILE) {
      setFileError(`This file is ${formatBytes(f.size)}. The limit is ${formatBytes(MAX_FILE)} per transfer.`);
      return;
    }
    const buf = new Uint8Array(await f.arrayBuffer());
    bytes.current?.fill(0);
    bytes.current = buf;
    setFile({ name: f.name, type: f.type || 'application/octet-stream', size: f.size });
    setScan({ s: 'idle' });
    setOverride(null);
  };

  const runScan = useCallback(async () => {
    const b = bytes.current;
    if (!b || !file) return;
    const seq = ++scanSeq.current;
    if (!channel) return;
    setScan({ s: 'running' });
    try {
      // A copy goes to the frame (transferred, so the frame owns it); we keep ours for encryption.
      const res = await channel.request({ kind: 'scan', data: toArrayBuffer(b), fileName: file.name, mimeType: file.type });
      if (seq !== scanSeq.current) return;
      if (res.kind === 'scanned') setScan({ s: 'done', verdict: res.verdict, rules: res.rules, counts: res.counts });
      else setScan({ s: 'done', verdict: 'not-scanned', rules: [], counts: {}, note: 'The check could not read this file.' });
    } catch {
      if (seq === scanSeq.current) setScan({ s: 'done', verdict: 'not-scanned', rules: [], counts: {}, note: 'The check did not finish.' });
    }
  }, [channel, file]);

  useEffect(() => {
    if (file && channel && scan.s === 'idle') void runScan();
  }, [file, channel, scan.s, runScan]);

  useEffect(() => {
    if (viewerBroken && file && scan.s !== 'done') setScan({ s: 'done', verdict: 'not-scanned', rules: [], counts: {}, note: viewerBroken });
  }, [viewerBroken, file, scan.s]);

  /* ---------- recipients ---------- */
  useEffect(() => {
    const q = query.trim();
    if (q.length < 3) {
      setResults(null);
      setSearchError(null);
      return;
    }
    setSearching(true);
    const t = window.setTimeout(() => {
      api.searchUsers(q).then(
        (r) => {
          setResults(r);
          setSearchError(null);
          setSearching(false);
        },
        (e) => {
          setSearching(false);
          setSearchError(e instanceof ApiError && e.status === 429 ? 'Too many searches — wait a moment.' : 'Search failed.');
        },
      );
    }, 300);
    return () => window.clearTimeout(t);
  }, [query]);

  const add = async (rec: PublicKeyRecord) => {
    setSearchError(null);
    if (recipients.length >= SIZES.MAX_RECIPIENTS) return setSearchError(`At most ${SIZES.MAX_RECIPIENTS} recipients per transfer.`);
    try {
      const c = await checkContact(db, rec, rec.userId);
      if (c.trust === 'changed') {
        await db.log({ kind: 'key-change-blocked', userId: c.userId, email: c.email, oldFp: c.previous?.fpText ?? null, newFp: c.fpText });
      }
      setRecipients((list) => (list.some((x) => x.userId === c.userId) ? list : [...list, c]));
      setQuery('');
      setResults(null);
      if (c.trust === 'changed') openReview(c);
    } catch (e) {
      setSearchError(e instanceof TrustError ? `${rec.email}: ${e.message} This person cannot be added.` : 'This person could not be added.');
    }
  };

  const openReview = (c: CheckedContact) => {
    setCompared(false);
    setUnderstood(false);
    setReview(c);
  };

  const accept = async () => {
    if (!review) return;
    const next = await acceptKeyChange(db, review, compared);
    setRecipients((list) => list.map((x) => (x.userId === next.userId ? next : x)));
    setReview(null);
  };

  /* ---------- classification ---------- */
  const chooseLabel = (l: Label) => {
    setLabel(l);
    const r = LABEL_RULES[l];
    const d = defaults(l);
    setExpiry((h) => (h <= r.maxExpiryHours ? h : d.expiry));
    setOpens((n) => Math.min(Math.max(1, n), r.maxOpensMax));
  };

  const rule = LABEL_RULES[label];
  const flagged = scan.s === 'done' && scan.verdict === 'flagged';
  const needsOverride = flagged && !rule.acceptsFlagged;
  const blocked = recipients.some((r) => r.trust === 'changed');
  const firstContacts = recipients.filter((r) => r.trust === 'first-contact').length;
  const scanSettled = scan.s === 'done';
  // Only PDFs open in the watermarking viewer; any other file is downloaded by the recipient as it is.
  const isPdfFile = !!file && (file.type === 'application/pdf' || extensionOf(file.name) === 'pdf');
  const watermarkMissing = rule.watermark && !!file && !isPdfFile;
  const canSend = !!file && recipients.length > 0 && !blocked && scanSettled && (!needsOverride || override !== null) && stage === null;

  /* ---------- send ---------- */
  const send = async () => {
    const b = bytes.current;
    if (!canSend || !b || !file || scan.s !== 'done') return;
    setSendError(null);
    setUploadPct(0);
    const transferId = randomUuidV4();
    let current: Stage = 'encrypt';
    try {
      setStage('encrypt');
      await nextPaint();
      const t0 = Date.now();
      const createdAt = isoSeconds(new Date(t0));
      const expiresAt = isoSeconds(new Date(t0 + expiry * 3_600_000));
      // Trust gate: only verified, pinned or first-contact keys reach the sealing step; a changed key
      // must have been accepted explicitly above (canSend is false while any recipient is 'changed').
      const out = encryptTransfer({
        transferId,
        sender: keys,
        createdAt,
        expiresAt,
        maxOpens: opens,
        label,
        recipients: recipients.map((r) => ({ userId: r.userId, edPk: r.edPk, xPk: r.xPk })),
        file: b,
        meta: { name: file.name, type: file.type, size: b.length },
      });

      current = 'register';
      setStage('register');
      const body: CreateTransferRequest = {
        transferId,
        manifest: toB64(out.manifestBytes),
        manifestSig: toB64(out.manifestSig),
        metaCt: toB64(out.metaCt),
        ctLen: out.ctLen,
        label,
        expiresAt,
        maxOpens: opens,
        verdict: scan.verdict,
        verdictRules: scan.rules,
        recipients: out.sealedKeys.map((s) => ({ userId: s.userId, sealedKey: toB64(s.sealedKey) })),
      };
      if (needsOverride && override) body.override = { reason: override };
      const created = await api.createTransfer(body);

      current = 'upload';
      setStage('upload');
      await uploadWithRetry(transferId, created.upload, out.object, setUploadPct);

      current = 'complete';
      setStage('complete');
      await api.completeTransfer(transferId);

      const safeName = sanitizeFileName(file.name);
      await db.putSent({ transferId, name: safeName, size: b.length });
      bytes.current?.fill(0);
      bytes.current = null;
      setSent({ transferId, name: safeName, recipients });
      setStage(null);
    } catch (e) {
      const where = STAGES.find((s) => s.id === current)?.title ?? current;
      const why = e instanceof ApiError ? `${e.code}${e.message && e.message !== e.code ? ` — ${e.message}` : ''}` : e instanceof Error ? e.message : 'unknown error';
      setSendError(`${where} failed: ${why}. Nothing was shared with anyone.`);
      setStage(null);
    }
  };

  const reset = () => {
    setSent(null);
    setFile(null);
    setRecipients([]);
    setScan({ s: 'idle' });
    setOverride(null);
    chooseLabel('internal');
  };

  /* ---------- render ---------- */
  if (sent) return <SentCard sent={sent} onAnother={reset} />;

  return (
    <>
      <PageHead eyebrow="New transfer" title="Send a file securely" sub="The file is encrypted in this browser for each recipient. The server stores ciphertext it cannot read." />

      <div className="grid-side">
        <div className="stack-lg">
          {/* 1. File */}
          <section className="card card-pad stack">
            <div className="section-title">
              <span className={`num ${file ? 'done' : ''}`}>1</span> File
            </div>
            {file ? (
              <div className="file-pill">
                <div className="file-icon accent">
                  <IconFile />
                </div>
                <div className="spacer ellipsis">
                  <div className="strong ellipsis">{sanitizeFileName(file.name)}</div>
                  <div className="muted small">
                    {formatBytes(file.size)} · {file.type}
                  </div>
                </div>
                <Button size="sm" variant="ghost" onClick={() => input.current?.click()} disabled={stage !== null}>
                  Replace
                </Button>
              </div>
            ) : (
              <div
                className={`dropzone ${over ? 'over' : ''}`}
                role="button"
                tabIndex={0}
                onClick={() => input.current?.click()}
                onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && input.current?.click()}
                onDragOver={(e) => {
                  e.preventDefault();
                  setOver(true);
                }}
                onDragLeave={() => setOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setOver(false);
                  if (e.dataTransfer.files.length > 1) setFileError('One file per transfer.');
                  else void pick(e.dataTransfer.files[0]);
                }}
              >
                <div className="dz-icon">
                  <IconUpload />
                </div>
                <div className="strong">Drop a file here, or click to choose</div>
                <div className="muted small">One file, up to {formatBytes(MAX_FILE)}. It stays in this browser until it is encrypted.</div>
              </div>
            )}
            <input
              ref={input}
              type="file"
              className="sr-only"
              tabIndex={-1}
              aria-label="Choose a file"
              onChange={(e) => {
                void pick(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
            {fileError ? <Banner tone="danger" title={fileError} /> : null}
          </section>

          {/* 2. Recipients */}
          <section className="card card-pad stack">
            <div className="section-title">
              <span className={`num ${recipients.length && !blocked ? 'done' : ''}`}>2</span> Recipients
            </div>
            <div>
              <div className="input-icon">
                <IconSearch />
                <input
                  className="input"
                  placeholder="Search colleagues by name or e-mail (3+ characters)"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  autoComplete="off"
                  aria-label="Search recipients"
                />
              </div>
              {results ? (
                <div className="results" role="listbox">
                  {results.length === 0 ? (
                    <div className="result muted small">No enrolled user matches. People appear here once they have set up Seyf.</div>
                  ) : (
                    results.map((r) => {
                      const self = r.userId === me.userId;
                      const chosen = recipients.some((x) => x.userId === r.userId);
                      return (
                        <button type="button" className="result" key={r.userId} disabled={self || chosen} onClick={() => void add(r)}>
                          <span className="avatar" aria-hidden="true">
                            {initials(r.displayName || r.email)}
                          </span>
                          <span className="spacer ellipsis">
                            <span className="strong">{r.displayName || r.email}</span> <span className="muted small">{r.email}</span>
                          </span>
                          <span className="muted tiny">{self ? 'That’s you' : chosen ? 'Added' : 'Add'}</span>
                        </button>
                      );
                    })
                  )}
                </div>
              ) : searching ? (
                <p className="muted small mt-8">Searching…</p>
              ) : null}
              {searchError ? (
                <div className="mt-8">
                  <Banner tone="danger" title={searchError} />
                </div>
              ) : null}
            </div>

            {recipients.length ? (
              <div className="stack">
                {recipients.map((r) => (
                  <div key={r.userId} className={`recipient-card ${r.trust === 'changed' ? 'changed' : ''}`}>
                    <div className="row">
                      <span className="avatar" aria-hidden="true">
                        {initials(r.displayName || r.email)}
                      </span>
                      <div className="spacer ellipsis">
                        <div className="strong ellipsis">{r.displayName || r.email}</div>
                        <div className="muted small ellipsis">{r.email}</div>
                      </div>
                      <TrustBadge trust={r.trust} />
                      <button type="button" className="icon-btn" aria-label={`Remove ${r.email}`} onClick={() => setRecipients((l) => l.filter((x) => x.userId !== r.userId))}>
                        <IconX />
                      </button>
                    </div>
                    <div className="row wrap">
                      <IconFingerprint width={15} height={15} className="muted" />
                      <Fingerprint value={r.fpText} changed={r.trust === 'changed'} />
                    </div>
                    {r.trust === 'changed' ? (
                      <div className="row wrap">
                        <span className="small">This person’s key is different from the one you pinned. Sending is blocked.</span>
                        <span className="spacer" />
                        <Button size="sm" variant="danger" onClick={() => openReview(r)}>
                          Review key change
                        </Button>
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : null}
          </section>

          {/* 3. Classification */}
          <section className="card card-pad stack">
            <div className="section-title">
              <span className="num done">3</span> Classification
            </div>
            <div className="choices" role="radiogroup" aria-label="Sensitivity label">
              {LABELS.map((l) => (
                <label className="choice" key={l}>
                  <input type="radio" name="label" value={l} checked={label === l} onChange={() => chooseLabel(l)} />
                  <span className="choice-title">
                    <LabelChip label={l} />
                  </span>
                  <span className="choice-sub">{LABEL_INFO[l].blurb}</span>
                  <ul>
                    {labelImplications(l).map((t) => (
                      <li key={t}>{t}</li>
                    ))}
                  </ul>
                </label>
              ))}
            </div>
            <div className="grid-2">
              <div className="field">
                <span className="field-label">Expires after</span>
                <div className="segmented" role="group" aria-label="Expiry">
                  {expiryChoices(label).map((h) => (
                    <button type="button" key={h} aria-pressed={expiry === h} onClick={() => setExpiry(h)}>
                      {formatHours(h)}
                    </button>
                  ))}
                </div>
                <span className="field-hint">At most {formatHours(rule.maxExpiryHours)} for this label.</span>
              </div>
              <div className="field">
                <span className="field-label">Opens per recipient</span>
                <div className="stepper">
                  <button type="button" aria-label="Fewer opens" disabled={opens <= 1} onClick={() => setOpens((n) => Math.max(1, n - 1))}>
                    −
                  </button>
                  <output aria-live="polite">{opens}</output>
                  <button type="button" aria-label="More opens" disabled={opens >= rule.maxOpensMax} onClick={() => setOpens((n) => Math.min(rule.maxOpensMax, n + 1))}>
                    +
                  </button>
                </div>
                <span className="field-hint">At most {rule.maxOpensMax} for this label. Each open is one key release by the server.</span>
              </div>
            </div>
          </section>

          {/* 4. Policy check */}
          <section className="card card-pad stack">
            <div className="section-title">
              <span className={`num ${scanSettled ? 'done' : ''}`}>4</span> Policy check
            </div>
            <PolicyResult scan={scan} fileName={file ? sanitizeFileName(file.name) : null} />
            {watermarkMissing ? (
              <Banner tone="warn" title="No watermark for this file type">
                “{LABEL_INFO[label].title}” watermarks files on view, but only PDFs open in the watermarked viewer. Recipients will download
                this file as it is, without a watermark. Export it to PDF first to keep the watermark.
              </Banner>
            ) : null}
            {needsOverride ? (
              <div className="stack">
                <Banner tone="warn" title={`“${LABEL_INFO[label].title}” does not accept flagged files`}>
                  Raise the label to Confidential (watermarked, shorter expiry), or state why this file may be sent as it is. The reason is
                  recorded in the audit log.
                </Banner>
                <div className="row">
                  <Button size="sm" variant="secondary" onClick={() => chooseLabel('confidential')}>
                    Raise to Confidential
                  </Button>
                </div>
                <div className="choices cols-1" role="radiogroup" aria-label="Override reason">
                  {OVERRIDE_REASONS.map((r) => (
                    <label className="choice" key={r}>
                      <input type="radio" name="override" value={r} checked={override === r} onChange={() => setOverride(r)} />
                      <span className="choice-title">{OVERRIDE_INFO[r]}</span>
                    </label>
                  ))}
                </div>
              </div>
            ) : null}
            <ViewerFrame visible={false} title="Policy check (isolated)" onChannel={setChannel} onBroken={setViewerBroken} />
          </section>
        </div>

        {/* Summary */}
        <aside className="card sticky-side">
          <div className="card-head">
            <h3>Summary</h3>
            <LabelChip label={label} />
          </div>
          <div className="card-body stack">
            <dl className="kv">
              <dt>File</dt>
              <dd>{file ? sanitizeFileName(file.name) : <span className="muted">—</span>}</dd>
              <dt>Recipients</dt>
              <dd>{recipients.length || <span className="muted">—</span>}</dd>
              <dt>Expires</dt>
              <dd>after {formatHours(expiry)}</dd>
              <dt>Opens</dt>
              <dd>{opens} per recipient</dd>
              <dt>Watermark</dt>
              <dd>{!rule.watermark ? 'No' : !file ? 'PDFs only' : isPdfFile ? 'Yes (PDF viewer)' : <span className="warn-text">No — not a PDF</span>}</dd>
              <dt>Content check</dt>
              <dd>
                {!file ? (
                  <span className="muted">—</span>
                ) : !scanSettled ? (
                  'Checking…'
                ) : scan.s === 'done' && scan.verdict === 'clean' ? (
                  'No sensitive data found'
                ) : scan.s === 'done' && scan.verdict === 'flagged' ? (
                  <span className="warn-text">Sensitive data found</span>
                ) : (
                  <span className="warn-text">Not checked</span>
                )}
              </dd>
            </dl>
            {firstContacts > 0 ? (
              <Banner tone="warn" title={`${firstContacts} first contact${firstContacts > 1 ? 's' : ''} — not verified`}>
                Their keys were pinned now, from the directory. Compare fingerprints in person or on a call to be sure the server did not
                substitute a key.
              </Banner>
            ) : null}
            {blocked ? <Banner tone="danger" title="A recipient’s key changed. Review it before sending." /> : null}

            {stage ? (
              <ol className="steps" aria-live="polite">
                {STAGES.map((s) => {
                  const idx = STAGES.findIndex((x) => x.id === stage);
                  const me2 = STAGES.findIndex((x) => x.id === s.id);
                  const cls = me2 < idx ? 'ok' : me2 === idx ? 'running' : '';
                  return (
                    <li className={`step ${cls}`} key={s.id}>
                      <span className="ind">{cls === 'ok' ? <IconCheck /> : null}</span>
                      <span>
                        {s.title}
                        <span className="step-sub">{s.id === 'upload' && stage === 'upload' ? `${Math.round(uploadPct * 100)}%` : s.sub}</span>
                      </span>
                      <span />
                    </li>
                  );
                })}
              </ol>
            ) : null}
            {stage === 'upload' ? <progress className="bar" max={1} value={uploadPct} /> : stage ? <div className="bar-indeterminate" /> : null}
            {sendError ? <Banner tone="danger" title={sendError} /> : null}

            <Button variant="primary" size="lg" block disabled={!canSend} busy={stage !== null} onClick={() => void send()}>
              <IconLock /> Encrypt and send
            </Button>
            {!canSend && stage === null ? <p className="muted tiny">{whyDisabled(!!file, recipients.length, blocked, scan, needsOverride && !override)}</p> : null}
          </div>
          <div className="card-foot stack small">
            <div className="strong">What the server learns</div>
            <div className="muted">
              Who sent to whom and when, the exact size, the label, the policy verdict and rule ids, and when each recipient opens it. It
              does not learn the file’s name, type or content.
            </div>
          </div>
        </aside>
      </div>

      <Dialog
        open={review !== null}
        onClose={() => setReview(null)}
        tone="danger"
        icon={<IconAlert />}
        title={`${review?.displayName || review?.email || ''}’s key has changed`}
        footer={
          <>
            <Button
              variant="ghost"
              onClick={() => {
                if (review) setRecipients((l) => l.filter((x) => x.userId !== review.userId));
                setReview(null);
              }}
            >
              Remove recipient
            </Button>
            <Button variant="danger" disabled={!understood} onClick={() => void accept()}>
              Accept the new key
            </Button>
          </>
        }
      >
        {review ? (
          <>
            <p>
              The directory now returns a different key for this person than the one this device pinned. That happens after an administrator
              reset — or when someone with server access is trying to read files sent to them.
            </p>
            <div className="panel stack small">
              <div>
                <div className="muted tiny">Pinned fingerprint (first seen {review.previous ? new Date(review.previous.firstSeen).toLocaleDateString() : '—'})</div>
                <Fingerprint value={review.previous?.fpText ?? '—'} />
              </div>
              <div>
                <div className="muted tiny">New fingerprint from the directory</div>
                <Fingerprint value={review.fpText} changed />
              </div>
            </div>
            <label className="check">
              <input type="checkbox" checked={compared} onChange={(e) => setCompared(e.target.checked)} />
              <span>I compared the new fingerprint with {review.displayName || review.email} in person or on a call I trust.</span>
            </label>
            <label className="check">
              <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} />
              <span>I understand that accepting an unexpected key change could hand this file to someone else.</span>
            </label>
            <p className="tiny muted">Your decision is recorded in this device’s key log (Contacts &amp; keys).</p>
          </>
        ) : null}
      </Dialog>
    </>
  );
}

function whyDisabled(hasFile: boolean, n: number, blocked: boolean, scan: Scan, needReason: boolean): string {
  if (!hasFile) return 'Choose a file to continue.';
  if (n === 0) return 'Add at least one recipient.';
  if (blocked) return 'Review the changed key first.';
  if (scan.s !== 'done') return 'Waiting for the policy check…';
  if (needReason) return 'Choose a reason or raise the label.';
  return '';
}

function PolicyResult({ scan, fileName }: { scan: Scan; fileName: string | null }) {
  if (fileName === null) {
    return (
      <div className="verdict">
        <div className="v-icon">
          <IconScan />
        </div>
        <div className="small muted">
          After you choose a file, its text is checked for personal and financial identifiers inside an isolated, sandboxed frame that
          cannot reach the network. Only rule names come back.
        </div>
      </div>
    );
  }
  if (scan.s !== 'done') {
    return (
      <div className="verdict">
        <div className="v-icon">
          <span className="spinner" aria-hidden="true" />
        </div>
        <div>
          <div className="strong">Checking in the isolated frame…</div>
          <div className="muted small">The file is read inside a sandbox with no network access.</div>
        </div>
      </div>
    );
  }
  if (scan.verdict === 'clean') {
    return (
      <div className="verdict ok">
        <div className="v-icon">
          <IconShieldCheck />
        </div>
        <div>
          <div className="strong">No sensitive data found</div>
          <div className="muted small">Checked for FİN, VÖEN, AZ IBAN, card and phone numbers, and secrecy markings. The check is advisory.</div>
        </div>
      </div>
    );
  }
  if (scan.verdict === 'flagged') {
    return (
      <div className="verdict warn">
        <div className="v-icon">
          <IconAlert />
        </div>
        <div className="spacer">
          <div className="strong">Sensitive data found</div>
          <ul className="rule-list">
            {scan.rules.map((r) => (
              <li key={r}>
                <Badge tone="warn">{scan.counts[r] ?? 1}×</Badge>
                <span>{RULE_INFO[r].name}</span>
                <code>{r}</code>
              </li>
            ))}
          </ul>
          <div className="muted tiny mt-8">The matched text never leaves this browser. Only the rule ids are sent to the server.</div>
        </div>
      </div>
    );
  }
  return (
    <div className="verdict">
      <div className="v-icon">
        <IconInfo />
      </div>
      <div>
        <div className="strong">Not scanned</div>
        <div className="muted small">
          {scan.note ??
            `${extensionOf(fileName) ? `.${extensionOf(fileName)} files are` : 'This file type is'} not checked for personal or financial data. Only PDFs with a text layer and plain-text formats (.txt, .csv, .json, .md) can be checked. This file was not read, so it is not reported as clean.`}
        </div>
      </div>
    </div>
  );
}

function SentCard({ sent, onAnother }: { sent: Sent; onAnother: () => void }) {
  const link = `${ENV.APP_ORIGIN}/t/${sent.transferId}`;
  return (
    <>
      <PageHead eyebrow="New transfer" title="Sent" />
      <div className="card">
        <div className="card-body stack-lg">
          <div className="hero-ok">
            <div className="seal">
              <IconShieldCheck />
            </div>
            <div className="stack">
              <h2>
                Encrypted for {sent.recipients.length} recipient{sent.recipients.length > 1 ? 's' : ''}
              </h2>
              <p className="muted">
                <span className="strong">{sent.name}</span> left this browser only as ciphertext. Recipients find it in their inbox; you can
                also send them the link — it is not a secret, and it opens nothing on its own.
              </p>
              <div className="link-box">
                <span>{link}</span>
                <CopyButton text={link} label="Copy link" />
              </div>
              <div className="muted small">
                Transfer id <code>{sent.transferId}</code>
              </div>
            </div>
          </div>
          <div>
            <div className="strong small">Sealed to these keys</div>
            {sent.recipients.map((r) => (
              <div className="recip" key={r.userId}>
                <div className="ellipsis">
                  <span className="strong">{r.displayName || r.email}</span> <span className="muted">· {r.email}</span>
                  <div className="mt-4">
                    <Fingerprint value={r.fpText} />
                  </div>
                </div>
                <TrustBadge trust={r.trust} />
                <span />
              </div>
            ))}
          </div>
        </div>
        <div className="card-foot row">
          <Button variant="ghost" onClick={() => navigate('/sent')}>
            View in Sent
          </Button>
          <span className="spacer" />
          <Button variant="primary" onClick={onAnother}>
            <IconSend /> Send another file
          </Button>
        </div>
      </div>
    </>
  );
}
