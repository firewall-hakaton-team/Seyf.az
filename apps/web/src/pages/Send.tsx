import { useEffect, useRef, useState } from 'react';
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
  IconScan,
  IconSearch,
  IconShieldCheck,
  IconX,
  IconInfo,
} from '../components/Icons';
import { TrustBadge } from '../components/Trust';
import { VerifyDialog, type VerifyTarget } from '../components/VerifyDialog';
import { ViewerFrame } from '../components/ViewerFrame';
import { DropZone } from '../components/DropZone';
import { DrawnTick, ProgressButton } from '../components/feedback';
import { Badge, Banner, Button, CopyButton, Dialog, Fingerprint, LabelChip, PageHead, initials, More, useNow } from '../components/ui';
import { api, ApiError, uploadWithRetry } from '../lib/api';
import { armDocx, canaryUrl, CanaryError, isDocx, newCanary } from '../lib/canary';
import { toArrayBuffer } from '../lib/bytes';
import { useApp } from '../lib/context';
import { ENV } from '../lib/env';
import { formatBytes, isoSeconds } from '../lib/format';
import { adjustForLabel, defaultExpiry, latestFor, MIN_CUSTOM_MS, presetsFor, resolveExpiry, toLocalInput, type Expiry } from '../lib/expiry';
import { DOC_KIND_LABEL, declaredKind } from '../lib/doctype';
import { extensionOf, sanitizeFileName } from '../lib/filename';
import { LABEL_INFO, OVERRIDE_INFO, RULE_INFO, VERDICT_INFO } from '../lib/labels';
import { navigate } from '../lib/router';
import { acceptKeyChange, checkContact, TrustError, type CheckedContact } from '../lib/trust';
import type { ViewerChannel } from '../lib/viewer';
import { onWipe } from '../lib/wipe';

const MAX_FILE = 100 * 1024 * 1024;
const MAX_TOTAL = 240 * 1024 * 1024;

type Scan =
  | { s: 'idle' }
  | { s: 'running' }
  | { s: 'done'; verdict: Verdict; rules: PolicyRule[]; counts: Partial<Record<PolicyRule, number>>; note?: string };
type ScanDone = Extract<Scan, { s: 'done' }>;

interface PickedFile {
  id: string;
  name: string;
  type: string;
  size: number;
  scan: Scan;
}

function combineScans(list: PickedFile[]): Scan {
  if (list.length === 0) return { s: 'idle' };
  if (list.some((f) => f.scan.s !== 'done')) return { s: 'running' };
  const done = list.map((f) => f.scan as ScanDone);
  const verdict: Verdict = done.some((d) => d.verdict === 'flagged') ? 'flagged' : done.some((d) => d.verdict === 'not-scanned') ? 'not-scanned' : 'clean';
  const counts: Partial<Record<PolicyRule, number>> = {};
  for (const d of done) for (const r of d.rules) counts[r] = (counts[r] ?? 0) + (d.counts[r] ?? 1);
  const note = done.find((d) => d.note)?.note;
  return { s: 'done', verdict, rules: [...new Set(done.flatMap((d) => d.rules))], counts, ...(note ? { note } : {}) };
}

function filesTitle(list: { name: string }[]): string {
  const first = sanitizeFileName(list[0]?.name ?? '');
  return list.length > 1 ? `${first} + ${list.length - 1} more` : first;
}

type Stage = 'encrypt' | 'register' | 'upload' | 'complete';
const STAGES: { id: Stage; title: string; sub: string }[] = [
  { id: 'encrypt', title: 'Encrypt in this browser', sub: 'Fresh file key, chunked XChaCha20-Poly1305, signed manifest, one sealed key per recipient' },
  { id: 'register', title: 'Register the transfer', sub: 'Server stores the signed manifest and sealed keys; it cannot open them' },
  { id: 'upload', title: 'Upload ciphertext', sub: 'Straight to the object store with a short-lived, size-bound URL' },
  { id: 'complete', title: 'Confirm upload', sub: 'Server checks the stored size against the signed length' },
];

interface SentGuest {
  email: string;
  link: string;
  code: string;
}

interface Sent {
  transferId: string;
  name: string;
  recipients: CheckedContact[];
  /** shown once: the link secret and the code exist nowhere else (crypto-spec section 10) */
  guests: SentGuest[];
}

// Same shape the API accepts for a guest e-mail (transfers.dto.ts).
const GUEST_EMAIL = /^[^\s\u0000-\u001f\u007f@<>"',;]{1,64}@[^\s\u0000-\u001f\u007f@<>"',;]{1,255}$/;

function defaultOpens(label: Label): number {
  return Math.min(3, LABEL_RULES[label].maxOpensMax);
}

const PRESET_NAME: Record<number, string> = { 24: '1 day', 168: '7 days', 720: '30 days' };
const presetName = (h: number) => PRESET_NAME[h] ?? (h % 24 === 0 ? `${h / 24} days` : `${h} hours`);
const whenFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const when = (d: Date) => whenFmt.format(d);

/** How many names a summary row lists before "+ N more". */
const SUMMARY_NAMES = 3;

const nextPaint = () => new Promise<void>((r) => requestAnimationFrame(() => setTimeout(r, 0)));

export function SendPage() {
  const { db, keys, me } = useApp();

  /* file */
  const [files, setFiles] = useState<PickedFile[]>([]);
  const bytes = useRef(new Map<string, Uint8Array>());
  const [fileError, setFileError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  /* policy check */
  const [channel, setChannel] = useState<ViewerChannel | null>(null);
  const [viewerBroken, setViewerBroken] = useState<string | null>(null);
  const scanning = useRef(false);
  const scan = combineScans(files);

  /* recipients */
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<PublicKeyRecord[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [recipients, setRecipients] = useState<CheckedContact[]>([]);
  const [guests, setGuests] = useState<string[]>([]);
  const [guestInput, setGuestInput] = useState('');
  const [guestError, setGuestError] = useState<string | null>(null);
  const [verifying, setVerifying] = useState<VerifyTarget | null>(null);
  const markVerified = (userId: string) =>
    setRecipients((l) => l.map((x) => (x.userId === userId && x.trust !== 'changed' ? { ...x, trust: 'verified' } : x)));
  const [review, setReview] = useState<CheckedContact | null>(null);
  const [compared, setCompared] = useState(false);
  const [understood, setUnderstood] = useState(false);

  /* classification */
  const [label, setLabel] = useState<Label>('internal');
  const [expiry, setExpiry] = useState<Expiry>(defaultExpiry('internal'));
  const [opens, setOpens] = useState(defaultOpens('internal'));
  const now = useNow(30_000);
  const [override, setOverride] = useState<OverrideReason | null>(null);
  const [wantReceipt, setWantReceipt] = useState(false);
  const [wantCanary, setWantCanary] = useState(false);

  /* sending */
  const [stage, setStage] = useState<Stage | null>(null);
  const [finished, setFinished] = useState(false); // the button shows its done state before the receipt
  const [uploadPct, setUploadPct] = useState(0);
  const [sendError, setSendError] = useState<string | null>(null);
  const [sent, setSent] = useState<Sent | null>(null);

  // Plaintext is dropped on session wipe and when leaving the page.
  useEffect(() => {
    const drop = () => {
      for (const b of bytes.current.values()) b.fill(0);
      bytes.current.clear();
    };
    const un = onWipe(drop);
    return () => {
      un();
      drop();
    };
  }, []);

  /* ---------- file ---------- */
  const pick = async (list: File[]) => {
    setFileError(null);
    setSent(null);
    if (list.length === 0) return;
    if (files.length + list.length > SIZES.MAX_FILES) {
      setFileError(`At most ${SIZES.MAX_FILES} files per transfer.`);
      return;
    }
    const big = list.find((f) => f.size > MAX_FILE);
    if (big) {
      setFileError(`${sanitizeFileName(big.name)} is ${formatBytes(big.size)}. The limit is ${formatBytes(MAX_FILE)} per file.`);
      return;
    }
    const total = [...files, ...list].reduce((n, f) => n + f.size, 0);
    if (total > MAX_TOTAL) {
      setFileError(`The files add up to ${formatBytes(total)}. The limit is ${formatBytes(MAX_TOTAL)} per transfer.`);
      return;
    }
    const added: PickedFile[] = [];
    for (const f of list) {
      const id = randomUuidV4();
      bytes.current.set(id, new Uint8Array(await f.arrayBuffer()));
      added.push({ id, name: f.name, type: f.type || 'application/octet-stream', size: f.size, scan: { s: 'idle' } });
    }
    setFiles((l) => [...l, ...added]);
    setOverride(null);
  };

  const remove = (id: string) => {
    bytes.current.get(id)?.fill(0);
    bytes.current.delete(id);
    setFiles((l) => l.filter((f) => f.id !== id));
    setOverride(null);
  };

  const setFileScan = (id: string, s: Scan) => setFiles((l) => l.map((f) => (f.id === id ? { ...f, scan: s } : f)));

  useEffect(() => {
    if (!channel || scanning.current) return;
    const next = files.find((f) => f.scan.s === 'idle');
    const b = next ? bytes.current.get(next.id) : undefined;
    if (!next || !b) return;
    scanning.current = true;
    setFileScan(next.id, { s: 'running' });
    void (async () => {
      let result: Scan;
      try {
        const res = await channel.request({ kind: 'scan', data: toArrayBuffer(b), fileName: next.name, mimeType: next.type });
        result =
          res.kind === 'scanned'
            ? { s: 'done', verdict: res.verdict, rules: res.rules, counts: res.counts }
            : { s: 'done', verdict: 'not-scanned', rules: [], counts: {}, note: 'The check could not read this file.' };
      } catch {
        result = { s: 'done', verdict: 'not-scanned', rules: [], counts: {}, note: 'The check did not finish.' };
      }
      scanning.current = false;
      setFileScan(next.id, result);
    })();
  }, [files, channel]);

  useEffect(() => {
    if (viewerBroken && files.some((f) => f.scan.s !== 'done')) {
      setFiles((l) => l.map((f) => (f.scan.s === 'done' ? f : { ...f, scan: { s: 'done', verdict: 'not-scanned', rules: [], counts: {}, note: viewerBroken } })));
    }
  }, [viewerBroken, files]);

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
          setSearchError(e instanceof ApiError && e.status === 429 ? 'Too many searches. Wait a moment.' : 'Search failed.');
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

  const addGuest = () => {
    setGuestError(null);
    const email = guestInput.trim();
    if (!GUEST_EMAIL.test(email) || email.length > 320) return setGuestError('Enter one valid e-mail address.');
    if (guests.length >= SIZES.MAX_GUESTS) return setGuestError(`At most ${SIZES.MAX_GUESTS} guests per transfer.`);
    if (guests.some((g) => g.toLowerCase() === email.toLowerCase())) return setGuestError('This guest is already added.');
    if (email.toLowerCase() === me.email.toLowerCase()) return setGuestError('You cannot add yourself as a guest.');
    setGuests((l) => [...l, email]);
    setGuestInput('');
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
    setExpiry((e) => adjustForLabel(e, l));
    setOpens((n) => Math.min(Math.max(1, n), r.maxOpensMax));
  };

  const rule = LABEL_RULES[label];
  const flagged = scan.s === 'done' && scan.verdict === 'flagged';
  const notScanned = scan.s === 'done' && scan.verdict === 'not-scanned';
  // Same rule as the server (policy.checkCreateTransfer): below Confidential, a flagged or unread file needs a stated reason.
  const needsOverride = (flagged && !rule.acceptsFlagged) || (notScanned && !rule.acceptsNotScanned);
  // Nothing was detected in an unread file, so "false positive" is not offered for it.
  const reasons = notScanned ? OVERRIDE_REASONS.filter((r) => r !== 'false-positive') : OVERRIDE_REASONS;
  const blocked = recipients.some((r) => r.trust === 'changed');
  const firstContacts = recipients.filter((r) => r.trust === 'first-contact').length;
  const scanSettled = scan.s === 'done';
  // PDF, DOCX and XLSX open in the watermarking viewer; any other file is downloaded by the recipient as it is.
  const unviewable = files.filter((f) => !declaredKind(f.type, f.name));
  const singleKind = files.length === 1 ? declaredKind(files[0]!.type, files[0]!.name) : null;
  const watermarkMissing = rule.watermark && unviewable.length > 0;
  const totalSize = files.reduce((n, f) => n + f.size, 0);
  const scanSubject = files.find((f) => f.scan.s === 'done' && f.scan.verdict === 'not-scanned') ?? files[0];
  const guestsRefused = guests.length > 0 && !rule.allowsGuests;
  const canaryOk = files.length === 1 && isDocx(files[0]!.name, files[0]!.type);
  const expires = resolveExpiry(expiry, label, now, when);
  const canSend = files.length > 0 && recipients.length + guests.length > 0 && !guestsRefused && !blocked && scanSettled && (!needsOverride || override !== null) && expires.ok && stage === null;

  /* ---------- send ---------- */
  const send = async () => {
    const list = files.map((f) => ({ f, b: bytes.current.get(f.id) }));
    if (!canSend || list.some((x) => !x.b) || scan.s !== 'done') return;
    setSendError(null);
    setUploadPct(0);
    const transferId = randomUuidV4();
    let current: Stage = 'encrypt';
    try {
      setStage('encrypt');
      await nextPaint();
      const t0 = Date.now();
      const createdAt = isoSeconds(new Date(t0));
      // Re-checked at the moment of sending: a custom time can pass while the form is open.
      const exp = resolveExpiry(expiry, label, t0, when);
      if (!exp.ok) {
        setSendError(exp.error);
        setStage(null);
        return;
      }
      const expiresAt = isoSeconds(exp.at);
      // Trust gate: only verified, pinned or first-contact keys reach the sealing step; a changed key
      // must have been accepted explicitly above (canSend is false while any recipient is 'changed').
      // Leak canary (#68): only for a single DOCX. The armed copy is what gets encrypted; the token
      // never leaves this browser except inside the file, the server gets only its hash.
      const canary = canaryOk && wantCanary ? await newCanary() : null;
      const armed = canary ? await armDocx(list[0]!.b!, canaryUrl(ENV.APP_ORIGIN, canary.token)) : null;
      const plain = list.map(({ f, b }, i) => ({ f, b: i === 0 && armed ? armed : b! }));
      const out = encryptTransfer({
        transferId,
        sender: keys,
        createdAt,
        expiresAt,
        maxOpens: opens,
        label,
        // A guest-only transfer names the sender as its only member recipient (crypto-spec section 10).
        recipients: (recipients.length ? recipients : [keys]).map((r) => ({ userId: r.userId, edPk: r.edPk, xPk: r.xPk })),
        files: plain.map(({ f, b }) => ({ file: b, meta: { name: f.name, type: f.type, size: b.length } })),
        guests: guests.map(() => ({ linkId: randomUuidV4() })),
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
        requestReceipt: LABEL_RULES[label].receiptRequired || wantReceipt,
      };
      if (needsOverride && override) body.override = { reason: override };
      if (out.guestLinks.length) {
        body.guests = out.guestLinks.map((g, i) => ({
          linkId: g.linkId,
          email: guests[i] as string,
          wrappedKey: toB64(g.wrappedKey),
          verifier: toB64(g.verifier),
        }));
      }
      const guestSecrets: SentGuest[] = out.guestLinks.map((g, i) => ({
        email: guests[i] as string,
        link: `${ENV.APP_ORIGIN}/g/${g.linkId}#${g.secret}`,
        code: g.code,
      }));
      const created = await api.createTransfer(body);
      armed?.fill(0);
      if (canary) await api.armCanary(transferId, { tokenHash: canary.tokenHash });

      current = 'upload';
      setStage('upload');
      await uploadWithRetry(transferId, created.upload, out.object, setUploadPct);

      current = 'complete';
      setStage('complete');
      await api.completeTransfer(transferId);

      const safeName = filesTitle(files);
      await db.putSent({ transferId, name: safeName, size: totalSize });
      for (const b of bytes.current.values()) b.fill(0);
      bytes.current.clear();
      setStage(null);
      setFinished(true);
      await new Promise((r) => window.setTimeout(r, matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 1100));
      setFinished(false);
      setSent({ transferId, name: safeName, recipients, guests: guestSecrets });
    } catch (e) {
      const where = STAGES.find((s) => s.id === current)?.title ?? current;
      if (e instanceof CanaryError) {
        setSendError(`Could not add a leak canary to this Word file (${e.message}). Untick “Arm a leak canary” to send it without one. Nothing was shared with anyone.`);
        setStage(null);
        return;
      }
      const why = e instanceof ApiError ? `${e.code}${e.message && e.message !== e.code ? `: ${e.message}` : ''}` : e instanceof Error ? e.message : 'unknown error';
      setSendError(`${where} failed: ${why}. Nothing was shared with anyone.`);
      setStage(null);
    }
  };

  const reset = () => {
    setSent(null);
    setFiles([]);
    setRecipients([]);
    setGuests([]);
    setGuestInput('');
    setOverride(null);
    setWantCanary(false);
    chooseLabel('internal');
  };

  /* ---------- render ---------- */
  if (sent) return <SentCard sent={sent} onAnother={reset} />;

  return (
    <>
      <PageHead title="New transfer" sub="Encrypted in this browser, separately for each recipient." />

      <div className="grid-side">
        <div className="stack-lg">
          <div className="card form-card">
          <section className="form-sec">
            <div className="form-sec-label">Files</div>
            <div className="stack">
            {files.map((f) => (
              <div className="file-pill" key={f.id}>
                <div className="spacer ellipsis">
                  <div className="strong ellipsis">{sanitizeFileName(f.name)}</div>
                  <div className="muted small">
                    {formatBytes(f.size)}<span className="gap-l">{f.type}</span>
                  </div>
                </div>
                {f.scan.s === 'done' ? (
                  <Badge tone={VERDICT_INFO[f.scan.verdict].tone}>{VERDICT_INFO[f.scan.verdict].title}</Badge>
                ) : (
                  <Badge>Checking</Badge>
                )}
                <Button size="sm" variant="ghost" onClick={() => remove(f.id)} disabled={stage !== null} aria-label={`Remove ${sanitizeFileName(f.name)}`}>
                  Remove
                </Button>
              </div>
            ))}
            {files.length >= SIZES.MAX_FILES ? null : (
              <DropZone
                title={files.length ? 'Add more files' : 'Drop files or click to choose'}
                hint={`Up to ${SIZES.MAX_FILES} files, ${formatBytes(MAX_FILE)} each, ${formatBytes(MAX_TOTAL)} in all`}
                onOpen={() => input.current?.click()}
                onFiles={(fs) => void pick(fs)}
              />
            )}
            <input
              ref={input}
              type="file"
              multiple
              className="sr-only"
              tabIndex={-1}
              aria-label="Choose files"
              onChange={(e) => {
                void pick([...(e.target.files ?? [])]);
                e.target.value = '';
              }}
            />
            {fileError ? <Banner tone="danger" title={fileError} /> : null}
            </div>
          </section>

          <section className="form-sec">
            <div className="form-sec-label">Recipients</div>
            <div className="stack">
            <div>
              <div className="input-icon">
                <IconSearch />
                <input
                  className="input"
                  placeholder="Search by name or e-mail"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  autoComplete="off"
                  aria-label="Search recipients"
                />
              </div>
              {results ? (
                <div className="results" role="listbox">
                  {results.length === 0 ? (
                    <div className="result muted small">No one found. People appear once they set up Seyf.</div>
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
                      <TrustBadge trust={r.trust} onVerify={() => setVerifying(r)} />
                      <button type="button" className="icon-btn" aria-label={`Remove ${r.email}`} onClick={() => setRecipients((l) => l.filter((x) => x.userId !== r.userId))}>
                        <IconX />
                      </button>
                    </div>
                    <Fingerprint value={r.fpText} changed={r.trust === 'changed'} />
                    {r.trust === 'changed' ? (
                      <div className="row wrap">
                        <span className="small">Key changed. Sending is blocked.</span>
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
            </div>
          </section>

          <section className="form-sec">
            <div className="form-sec-label">Guests</div>
            <div className="stack">
              <p className="muted small">People without a Seyf account. Each gets a link and a separate code that you pass on yourself.</p>
              {rule.allowsGuests ? (
                <form
                  className="row"
                  noValidate
                  onSubmit={(e) => {
                    e.preventDefault();
                    addGuest();
                  }}
                >
                  <input
                    className="input spacer"
                    type="email"
                    placeholder="guest@example.com"
                    value={guestInput}
                    onChange={(e) => setGuestInput(e.target.value)}
                    autoComplete="off"
                    aria-label="Guest e-mail"
                  />
                  <Button type="submit" disabled={!guestInput.trim()}>
                    Add guest
                  </Button>
                </form>
              ) : (
                <Banner tone={guests.length ? 'danger' : 'info'} title={`${LABEL_INFO[label].title} does not allow guest links`}>
                  {guests.length ? 'Remove the guests or choose a lower label.' : null}
                </Banner>
              )}
              {guestError ? <Banner tone="danger" title={guestError} /> : null}
              {guests.map((g) => (
                <div className="recipient-card" key={g.toLowerCase()}>
                  <div className="row">
                    <span className="avatar" aria-hidden="true">
                      {initials(g)}
                    </span>
                    <div className="spacer ellipsis">
                      <div className="strong ellipsis">{g}</div>
                      <div className="muted small">Guest link, no account</div>
                    </div>
                    <button type="button" className="icon-btn" aria-label={`Remove ${g}`} onClick={() => setGuests((l) => l.filter((x) => x !== g))}>
                      <IconX />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>

          <section className="form-sec">
            <div className="form-sec-label">Classification</div>
            <div className="stack">
            <div className="choices" role="radiogroup" aria-label="Sensitivity label">
              {LABELS.map((l) => (
                <label className="choice" key={l}>
                  <input type="radio" name="label" value={l} checked={label === l} onChange={() => chooseLabel(l)} />
                  <span className="choice-title">
                    <LabelChip label={l} />
                  </span>
                  <span className="choice-sub">{LABEL_INFO[l].blurb}</span>
                </label>
              ))}
            </div>
            <fieldset className="field expiry" data-shot="expiry">
                <legend className="field-label">Expires after</legend>
                <div className="segmented" role="radiogroup" aria-label="Expires after">
                  {presetsFor(label).map((h) => (
                    <label key={h} className="seg">
                      <input type="radio" name="expiry" checked={expiry.kind === 'preset' && expiry.hours === h} onChange={() => setExpiry({ kind: 'preset', hours: h })} />
                      <span>{presetName(h)}</span>
                    </label>
                  ))}
                  <label className="seg">
                    <input
                      type="radio"
                      name="expiry"
                      aria-label="Custom"
                      checked={expiry.kind === 'custom'}
                      onChange={() => setExpiry({ kind: 'custom', local: toLocalInput(new Date(Math.min(now + 3 * 86_400_000, latestFor(label, now).getTime()))) })}
                    />
                    <span>Custom</span>
                  </label>
                </div>
                {expiry.kind === 'custom' ? (
                  <input
                    className="input"
                    type="datetime-local"
                    aria-label="Expiry date and time"
                    value={expiry.local}
                    min={toLocalInput(new Date(now + MIN_CUSTOM_MS))}
                    max={toLocalInput(latestFor(label, now))}
                    onChange={(e) => setExpiry({ kind: 'custom', local: e.target.value })}
                    aria-invalid={!expires.ok || undefined}
                    aria-describedby="expiry-note"
                  />
                ) : null}
                <span id="expiry-note" className={expires.ok ? 'field-hint' : 'field-error'} role={expires.ok ? undefined : 'alert'}>
                  {expires.ok ? `Expires ${when(expires.at)}. ${LABEL_INFO[label].title} allows up to ${presetName(rule.maxExpiryHours)}.` : expires.error}
                </span>
              </fieldset>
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
                <span className="field-hint">Up to {rule.maxOpensMax} for this label</span>
              </div>
            <label className="check">
              <input
                type="checkbox"
                checked={rule.receiptRequired || wantReceipt}
                disabled={rule.receiptRequired}
                onChange={(e) => setWantReceipt(e.target.checked)}
              />
              <span>
                Request a signed receipt
                <span className="field-hint">
                  {rule.receiptRequired
                    ? ' Always on for this label. Each recipient’s browser signs a proof of opening with their own key.'
                    : ' Each recipient’s browser signs a proof of opening with their own key.'}
                </span>
              </span>
            </label>
            {canaryOk ? (
              <label className="check">
                <input type="checkbox" checked={wantCanary} onChange={(e) => setWantCanary(e.target.checked)} />
                <span>
                  Arm a leak canary
                  <span className="field-hint">
                    {' '}Adds an invisible link to this Word file before it is encrypted. Seyf’s viewer never follows it, but if a copy is opened in Word outside Seyf, you get an alert in your audit log. Only a hash of the link reaches the server.
                  </span>
                </span>
              </label>
            ) : null}
            {rule.requiresApproval ? (
              <p className="field-hint">A second person with the approver role must approve this transfer before the recipients can open it.</p>
            ) : null}
            </div>
          </section>

          <section className="form-sec">
            <div className="form-sec-label">Policy check</div>
            <div className="stack">
            <PolicyResult scan={scan} fileName={scanSubject ? sanitizeFileName(scanSubject.name) : null} />
            {watermarkMissing ? (
              <Banner tone="warn" title="No watermark for this file type">
                {LABEL_INFO[label].title} watermarks PDF, DOCX and XLSX files only. Recipients get {unviewable.length === 1 ? sanitizeFileName(unviewable[0]!.name) : `${unviewable.length} of the files`} as it is. Export to PDF to keep the watermark.
              </Banner>
            ) : null}
            {needsOverride ? (
              <div className="stack">
                <Banner
                  tone="warn"
                  title={
                    notScanned
                      ? `${LABEL_INFO[label].title} does not allow unchecked files`
                      : `${LABEL_INFO[label].title} does not allow flagged files`
                  }
                >
                  Raise the label, or give a reason. The reason goes to the audit log.
                </Banner>
                <div className="row">
                  <Button size="sm" variant="secondary" onClick={() => chooseLabel('confidential')}>
                    Raise to Confidential
                  </Button>
                </div>
                <div className="choices cols-1" role="radiogroup" aria-label="Override reason">
                  {reasons.map((r) => (
                    <label className="choice" key={r}>
                      <input type="radio" name="override" value={r} checked={override === r} onChange={() => setOverride(r)} />
                      <span className="choice-title">{OVERRIDE_INFO[r]}</span>
                    </label>
                  ))}
                </div>
              </div>
            ) : null}
            <ViewerFrame visible={false} title="Policy check (isolated)" onChannel={setChannel} onBroken={setViewerBroken} />
            </div>
          </section>
          </div>
        </div>

        {/* Summary */}
        <aside className="card sticky-side summary on-enamel" aria-labelledby="summary-title" data-shot="summary">
          <div className="card-head">
            <h2 id="summary-title">Summary</h2>
          </div>
          <div className="card-body stack">
            <dl className="sum">
              <div>
                <dt>Files</dt>
                <dd>
                  {files.length === 0 ? (
                    <span className="muted">None yet</span>
                  ) : (
                    <>
                      <ul className="sum-list">
                        {files.slice(0, SUMMARY_NAMES).map((f) => (
                          <li key={f.id} className="ellipsis" title={sanitizeFileName(f.name)}>
                            {sanitizeFileName(f.name)}
                          </li>
                        ))}
                      </ul>
                      <span className="muted small">
                        {files.length > SUMMARY_NAMES ? `+ ${files.length - SUMMARY_NAMES} more · ` : ''}
                        {files.length} {files.length === 1 ? 'file' : 'files'}, {formatBytes(totalSize)}
                      </span>
                    </>
                  )}
                </dd>
              </div>
              <div>
                <dt>To</dt>
                <dd>
                  {recipients.length + guests.length === 0 ? (
                    <span className="muted">No one yet</span>
                  ) : (
                    <>
                      <ul className="sum-list">
                        {[...recipients.map((r) => ({ k: r.userId, t: r.displayName || r.email, g: false })), ...guests.map((g) => ({ k: g, t: g, g: true }))]
                          .slice(0, SUMMARY_NAMES)
                          .map((x) => (
                            <li key={x.k} className="ellipsis" title={x.t}>
                              {x.t}
                              {x.g ? <span className="muted"> (guest)</span> : null}
                            </li>
                          ))}
                      </ul>
                      {recipients.length + guests.length > SUMMARY_NAMES ? <span className="muted small">+ {recipients.length + guests.length - SUMMARY_NAMES} more</span> : null}
                    </>
                  )}
                </dd>
              </div>
              <div>
                <dt>Label</dt>
                <dd>
                  <LabelChip label={label} />
                </dd>
              </div>
              <div>
                <dt>Expires</dt>
                <dd>{expires.ok ? when(expires.at) : <span className="danger-text">Fix the date</span>}</dd>
              </div>
              <div>
                <dt>Opens</dt>
                <dd>{opens} per recipient</dd>
              </div>
              <div>
                <dt>Watermark</dt>
                <dd>
                  {!rule.watermark ? (
                    'No'
                  ) : files.length === 0 ? (
                    'PDF, DOCX, XLSX'
                  ) : singleKind ? (
                    `Yes (${DOC_KIND_LABEL[singleKind]} viewer)`
                  ) : unviewable.length === 0 ? (
                    'Yes'
                  ) : (
                    <span className="warn-text">{files.length === 1 ? 'No, type not supported' : `Not for ${unviewable.length} of ${files.length} files`}</span>
                  )}
                </dd>
              </div>
              <div>
                <dt>Content check</dt>
                <dd>
                  {files.length === 0 ? (
                    <span className="muted">Not yet</span>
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
              </div>
            </dl>
            {firstContacts > 0 ? (
              <Banner tone="warn" title={`${firstContacts} new contact${firstContacts > 1 ? 's' : ''}, not verified`}>
                Compare fingerprints with them in person or on a call.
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
                      <span className="ind">{cls === 'ok' ? <DrawnTick /> : null}</span>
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

            <ProgressButton
              state={finished ? 'done' : stage !== null ? 'busy' : 'idle'}
              progress={stage === 'encrypt' ? 0.12 : stage === 'register' ? 0.25 : stage === 'upload' ? 0.25 + 0.65 * uploadPct : stage === 'complete' ? 0.95 : 1}
              label="Encrypt and send"
              doneLabel="Sent"
              disabled={!canSend}
              onClick={() => void send()}
            />
            {!canSend && stage === null ? <p className="muted tiny">{whyDisabled(files.length > 0, recipients.length + guests.length, blocked, scan, needsOverride && !override, guestsRefused, expires.ok)}</p> : null}
          </div>
          <div className="card-foot small">
            <More label="What the server sees">
              <p className="muted">Sender, recipients, times, size, label and policy result. Never the file name, type or content.</p>
            </More>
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
            <p>The directory returned a different key than the one this device pinned. This follows an admin reset, or an attempt to intercept.</p>
            <div className="panel stack small">
              <div>
                <div className="muted tiny">Pinned {review.previous ? new Date(review.previous.firstSeen).toLocaleDateString() : ''}</div>
                <Fingerprint value={review.previous?.fpText ?? 'none'} />
              </div>
              <div>
                <div className="muted tiny">New</div>
                <Fingerprint value={review.fpText} changed />
              </div>
            </div>
            <label className="check">
              <input type="checkbox" checked={compared} onChange={(e) => setCompared(e.target.checked)} />
              <span>I checked the new fingerprint with {review.displayName || review.email} directly</span>
            </label>
            <label className="check">
              <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} />
              <span>I understand a wrong key could expose the file</span>
            </label>
          </>
        ) : null}
      </Dialog>

      <VerifyDialog target={verifying} onClose={() => setVerifying(null)} onVerified={markVerified} />
    </>
  );
}

function whyDisabled(hasFile: boolean, n: number, blocked: boolean, scan: Scan, needReason: boolean, guestsRefused: boolean, expiryOk: boolean): string {
  if (!hasFile) return 'Choose a file.';
  if (n === 0) return 'Add at least one recipient or guest.';
  if (guestsRefused) return 'This label does not allow guest links.';
  if (blocked) return 'Review the changed key.';
  if (scan.s !== 'done') return 'Checking the file…';
  if (needReason) return 'Choose a reason or raise the label.';
  if (!expiryOk) return 'Fix the expiry date.';
  return '';
}

function PolicyResult({ scan, fileName }: { scan: Scan; fileName: string | null }) {
  if (fileName === null) {
    return (
      <div className="verdict">
        <div className="v-icon">
          <IconScan />
        </div>
        <div className="small muted">Runs after you choose a file, in an isolated frame with no network.</div>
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
          <div className="strong">Checking…</div>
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
          <div className="muted small">Checked for FİN, VÖEN, IBAN, card and phone numbers, and secrecy marks.</div>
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
          <div className="muted tiny mt-8">Matched text stays in this browser.</div>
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
            (fileName && declaredKind('', fileName)
              ? 'The check could not read all of this file (scanned pages, embedded objects or damage).'
              : `${extensionOf(fileName) ? `.${extensionOf(fileName)} files are` : 'This file type is'} not checked. Checked types: PDF with text, DOCX, XLSX and plain text (.txt, .csv, .json, .md).`)}
        </div>
      </div>
    </div>
  );
}

function SentCard({ sent, onAnother }: { sent: Sent; onAnother: () => void }) {
  const link = `${ENV.APP_ORIGIN}/t/${sent.transferId}`;
  const { keys } = useApp();
  const members = sent.recipients.filter((r) => r.userId !== keys.userId);
  return (
    <>
      <PageHead title="Transfer sent" />
      <div className="card">
        <div className="card-body stack-lg">
          <div className="stack">
              <h2>
                Encrypted for {members.length ? `${members.length} recipient${members.length > 1 ? 's' : ''}` : ''}
                {members.length && sent.guests.length ? ' and ' : ''}
                {sent.guests.length ? `${sent.guests.length} guest${sent.guests.length > 1 ? 's' : ''}` : ''}
              </h2>
              {members.length ? (
                <>
                  <p className="muted">
                    <span className="strong">{sent.name}</span> is in their inbox. The link alone opens nothing.
                  </p>
                  <div className="link-box">
                    <span>{link}</span>
                    <CopyButton text={link} label="Copy link" />
                  </div>
                </>
              ) : null}
              <div className="muted small">
                ID <code>{sent.transferId}</code>
              </div>
          </div>
          {sent.guests.length ? (
            <div className="stack">
              <Banner tone="warn" title="Shown only once">
                Send each guest the link by e-mail and the code another way, for example by phone. Seyf keeps neither. Anyone with both can open the file.
              </Banner>
              {sent.guests.map((g) => (
                <div className="panel guest-secret" key={g.email}>
                  <div className="strong small">{g.email}</div>
                  <div className="link-box">
                    <span>{g.link}</span>
                    <CopyButton text={g.link} label="Copy link" />
                  </div>
                  <div className="row wrap">
                    <span className="muted small">Code</span>
                    <span className="guest-code" aria-label={`Access code for ${g.email}`}>
                      {g.code}
                    </span>
                    <CopyButton text={g.code} label="Copy code" />
                    <span className="spacer" />
                    <a
                      className="btn btn-sm btn-secondary"
                      href={`mailto:${encodeURIComponent(g.email)}?subject=${encodeURIComponent(`${sent.name} (Seyf)`)}&body=${encodeURIComponent(
                        `I sent you an encrypted file with Seyf.

Open: ${g.link}

I will give you the access code separately.`,
                      )}`}
                    >
                      E-mail the link
                    </a>
                  </div>
                </div>
              ))}
            </div>
          ) : null}
          {members.length ? (
          <div>
            <div className="strong small">Recipients</div>
            {members.map((r) => (
              <div className="recip" key={r.userId}>
                <div className="ellipsis">
                  <span className="strong">{r.displayName || r.email}</span> <span className="muted gap-l">{r.email}</span>
                  <div className="mt-4">
                    <Fingerprint value={r.fpText} />
                  </div>
                </div>
                <TrustBadge trust={r.trust} />
                <span />
              </div>
            ))}
          </div>
          ) : null}
        </div>
        <div className="card-foot row">
          <Button variant="ghost" onClick={() => navigate('/sent')}>
            View in Sent
          </Button>
          <span className="spacer" />
          <Button variant="primary" onClick={onAnother}>
            Send another file
          </Button>
        </div>
      </div>
    </>
  );
}
