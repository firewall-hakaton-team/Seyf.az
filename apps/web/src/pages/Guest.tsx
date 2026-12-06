/**
 * Guest link page (docs/crypto-spec.md section 10). No account, no sign-in, no local database.
 *
 * The link secret lives in the URL fragment (never sent to any server); it is read once and removed
 * from the address bar. The guest types the access code the sender gave by another channel. Both
 * together derive the proof (sent to the server) and the unwrap key (never leaves this page).
 */
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { LABEL_RULES, type GuestLanding, type GuestOpenResponse } from '@seyf/contracts';
import { fromB64, guestProof, openGuestTransfer, ready, SeyfCryptoError, toB64, type FileMeta } from '@seyf/crypto';
import { BrandMark, IconAlert, IconDownload, IconLock, IconShieldCheck } from '../components/Icons';
import { ViewerFrame } from '../components/ViewerFrame';
import { Banner, Button, Countdown, LabelChip, Loading, More, useNow } from '../components/ui';
import { ApiError, downloadObject, guestApi } from '../lib/api';
import { downloadLimit } from '../lib/download';
import { toArrayBuffer, zero } from '../lib/bytes';
import { DOC_KIND_LABEL, declaredKind, previewKind, type DocKind } from '../lib/doctype';
import { sanitizeFileName } from '../lib/filename';
import { formatBytes, formatDateTime, formatUtc } from '../lib/format';
import type { ViewerChannel } from '../lib/viewer';

const SECRET = /^[A-Za-z0-9_-]{43}$/;

/** Read the link secret from the fragment once, then take it out of the address bar and history entry. */
function takeSecret(): string | null {
  const raw = location.hash.replace(/^#/, '');
  if (raw) history.replaceState(null, '', location.pathname + location.search);
  return SECRET.test(raw) ? raw : null;
}

interface OpenedFile {
  name: string;
  meta: FileMeta;
  /** what the isolated viewer shows (bytes and declared type agree), or null: download only */
  preview: DocKind | null;
  declared: DocKind | null;
}

interface Result {
  files: OpenedFile[];
  watermark: boolean;
  guestEmail: string;
  watermarkCode: string;
}

export function GuestPage({ linkId }: { linkId: string }) {
  const now = useNow();
  const secret = useRef<string | null>(null);
  const [booted, setBooted] = useState(false);
  const [landing, setLanding] = useState<GuestLanding | null>(null);
  const [landingError, setLandingError] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState('');
  const [error, setError] = useState<{ title: string; text?: string } | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [selected, setSelected] = useState(0);
  const plaintext = useRef<Uint8Array[]>([]);
  const [channel, setChannel] = useState<ViewerChannel | null>(null);
  const [render, setRender] = useState<{ s: 'idle' | 'running' | 'done' | 'error'; pages?: number }>({ s: 'idle' });

  useEffect(() => {
    if (secret.current === null) secret.current = takeSecret();
    void ready().then(() => setBooted(true));
    guestApi.landing(linkId).then(setLanding, (e) =>
      setLandingError(e instanceof ApiError && e.status === 404 ? 'This link does not exist.' : 'The link could not be loaded. Try again later.'),
    );
    return () => {
      zero(...plaintext.current);
      plaintext.current = [];
    };
  }, [linkId]);

  const submit = async (ev: FormEvent) => {
    ev.preventDefault();
    const a = secret.current;
    if (!a || !landing) return;
    setError(null);
    let proof: string;
    try {
      proof = toB64(guestProof(linkId, a, code));
    } catch {
      setError({ title: 'That code has the wrong format', text: 'It is 8 letters and digits, like ABCD-1234.' });
      return;
    }
    setBusy(true);
    let opened: GuestOpenResponse;
    try {
      setStage('Checking the code…');
      opened = await guestApi.open(linkId, proof);
    } catch (e) {
      setBusy(false);
      setStage('');
      if (e instanceof ApiError && e.status === 422) setError({ title: e.message.replace(/^wrong/, 'Wrong') });
      else if (e instanceof ApiError && e.status === 410) setError({ title: 'This link can no longer be opened', text: 'Locked, revoked, expired or used up. Ask the sender to send it again.' });
      else if (e instanceof ApiError && e.status === 429) setError({ title: 'Too many tries', text: 'Wait a minute and try again.' });
      else setError({ title: 'The server could not be reached' });
      void guestApi.landing(linkId).then(setLanding, () => undefined);
      return;
    }
    void guestApi.landing(linkId).then(setLanding, () => undefined);

    try {
      setStage('Downloading the encrypted file…');
      const object = await downloadObject(opened.downloadUrl, downloadLimit(fromB64(opened.manifest)), () => undefined);
      setStage('Verifying and decrypting…');
      const out = openGuestTransfer({
        requestedTransferId: opened.transferId,
        linkId,
        secret: a,
        code,
        manifestBytes: fromB64(opened.manifest),
        manifestSig: fromB64(opened.manifestSig),
        object,
        metaCt: fromB64(opened.metaCt),
        wrappedKey: fromB64(opened.wrappedKey),
        now: new Date(),
      });
      plaintext.current = out.files.map((f) => f.file);
      const files = out.files.map((f) => {
        const name = sanitizeFileName(f.meta.name);
        return { name, meta: f.meta, preview: previewKind(f.file, f.meta.type, name), declared: declaredKind(f.meta.type, name) };
      });
      const labelRule = (LABEL_RULES as Record<string, { watermark: boolean } | undefined>)[out.manifest.label];
      setSelected(0);
      setResult({
        files,
        watermark: opened.watermarkRequired || !!labelRule?.watermark,
        guestEmail: opened.guestEmail,
        watermarkCode: opened.watermarkCode,
      });
    } catch (e) {
      const step = e instanceof SeyfCryptoError && e.step ? ` at step ${e.step}` : '';
      const why = e instanceof SeyfCryptoError ? e.code : e instanceof ApiError ? `download ${e.status}` : 'unknown';
      setError({ title: `Verification failed${step}`, text: `Nothing was decrypted (${why}). Do not trust this file. Tell the sender.` });
    } finally {
      setBusy(false);
      setStage('');
    }
  };

  const shown = result?.files[selected];
  useEffect(() => {
    const bytes = plaintext.current[selected];
    if (!result || !shown?.preview || !channel || render.s !== 'idle' || !bytes) return;
    setRender({ s: 'running' });
    channel
      .request({
        kind: 'render',
        data: toArrayBuffer(bytes),
        watermark: { enabled: result.watermark, text: `${result.guestEmail} · ${formatUtc(new Date())}`, code: result.watermarkCode },
      })
      .then(
        (r) => setRender(r.kind === 'rendered' ? { s: 'done', pages: r.pages } : { s: 'error' }),
        () => setRender({ s: 'error' }),
      );
  }, [result, shown, selected, channel, render.s]);

  const select = (i: number) => {
    if (i === selected) return;
    setChannel(null);
    setRender({ s: 'idle' });
    setSelected(i);
  };

  const download = () => {
    const b = plaintext.current[selected];
    if (!b || !shown) return;
    const url = URL.createObjectURL(new Blob([b as Uint8Array<ArrayBuffer>], { type: 'application/octet-stream' }));
    const el = document.createElement('a');
    el.href = url;
    el.download = shown.name;
    el.rel = 'noopener';
    el.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
  };

  let body;
  if (landingError) body = <Banner tone="danger" title={landingError} />;
  else if (!landing || !booted) body = <Loading text="Loading…" />;
  else if (result && shown) {
    body = (
      <div className="stack-lg">
        <Banner tone="accent" title="Verified and decrypted in this browser" icon={<IconShieldCheck />}>
          The signature, the file hashes and the key commitment all checked out.
        </Banner>
        <div className="card card-pad stack">
          {result.files.length > 1 ? (
            <ul className="file-list">
              {result.files.map((f, i) => (
                <li key={i}>
                  <button type="button" className={`file-choice ${i === selected ? 'active' : ''}`} aria-pressed={i === selected} onClick={() => select(i)}>
                    <span className="ellipsis">{f.name}</span> <span className="muted gap-l">{formatBytes(f.meta.size)}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          <div className="strong break">{shown.name}</div>
          <div className="muted small">{formatBytes(shown.meta.size)}</div>
          {shown.preview && result.watermark ? (
            <p className="small muted">Pages carry your e-mail, the time and a trace code. Download is off for this label.</p>
          ) : (
            <Button variant="primary" onClick={download}>
              <IconDownload /> Download {shown.name}
            </Button>
          )}
          <p className="tiny muted">Closing this page clears the file from memory.</p>
        </div>
        {!shown.preview && shown.declared ? (
          <Banner tone="warn" title={`Marked as ${DOC_KIND_LABEL[shown.declared]}, but it is not one`} icon={<IconAlert />}>
            Not previewed. Download only if you expected it.
          </Banner>
        ) : null}
        {shown.preview ? (
          <section className="stack">
            {render.s === 'error' ? <Banner tone="danger" title={`The viewer could not render this ${DOC_KIND_LABEL[shown.preview]} file.`} /> : null}
            {render.s === 'done' ? (
              <div className="small muted">
                {render.pages} page{render.pages === 1 ? '' : 's'}
                {result.watermark ? ' · watermarked' : ''}
              </div>
            ) : null}
            <ViewerFrame key={selected} visible title="Document viewer (isolated)" onChannel={setChannel} />
          </section>
        ) : null}
      </div>
    );
  } else {
    const left = Math.max(0, landing.maxOpens - landing.opensUsed);
    body = (
      <div className="card">
        <div className="card-head">
          <div>
            <div className="strong">From {landing.senderDisplayName || landing.senderEmail}</div>
            <div className="muted small">{landing.senderEmail}</div>
          </div>
          <LabelChip label={landing.label} />
        </div>
        <div className="card-body stack">
          <dl className="kv">
            <dt>Expires</dt>
            <dd>
              {formatDateTime(landing.expiresAt)} · <Countdown until={landing.expiresAt} now={now} />
            </dd>
            <dt>Opens</dt>
            <dd>
              {left} of {landing.maxOpens} left
            </dd>
          </dl>
          {!secret.current ? (
            <Banner tone="danger" title="This link is incomplete" icon={<IconAlert />}>
              The part after # is missing or damaged. Open the link exactly as the sender sent it.
            </Banner>
          ) : !landing.openable ? (
            <Banner tone="info" title={landing.locked ? 'This link is locked after too many wrong codes' : 'This link can no longer be opened'}>
              Ask the sender to send it again.
            </Banner>
          ) : (
            <form className="stack" onSubmit={(e) => void submit(e)}>
              <label className="stack">
                <span className="strong small">Access code</span>
                <input
                  className="input mono"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder="XXXX-XXXX"
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={12}
                  aria-label="Access code"
                  disabled={busy}
                />
              </label>
              <p className="muted tiny">
                The sender gives you this code separately, for example by phone. {landing.attemptsLeft} wrong {landing.attemptsLeft === 1 ? 'try' : 'tries'} left before the link locks.
              </p>
              {error ? (
                <Banner tone="danger" title={error.title}>
                  {error.text}
                </Banner>
              ) : null}
              <Button type="submit" variant="primary" size="lg" block busy={busy} disabled={code.trim().length < 8}>
                <IconLock /> Open securely
              </Button>
              {stage ? <div className="small muted">{stage}</div> : null}
              <More label="What happens">
                <p className="muted small">
                  The file is decrypted in this browser. The server never sees the link secret or the code, only a proof derived from both. Opening uses one of the
                  opens.
                </p>
              </More>
            </form>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="gate guest">
      <div className="gate-head">
        <BrandMark className="brand-mark" />
        <div className="brand-name">Seyf</div>
      </div>
      {error && result === null && !landing?.openable ? (
        <Banner tone="danger" title={error.title}>
          {error.text}
        </Banner>
      ) : null}
      {body}
    </div>
  );
}
