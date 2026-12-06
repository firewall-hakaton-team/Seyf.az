/**
 * File-request upload page (docs/crypto-spec.md section 14). No account, no sign-in, no local database.
 *
 * The link fragment holds the member's key fingerprint and the link secret R. It is read once and
 * removed from the address bar; it never reaches the server. The page checks the member's signed key
 * record against the fingerprint, proves the uploader's e-mail with a one-time code, runs the policy
 * check in the isolated viewer, then encrypts the file to the member only and uploads the ciphertext.
 */
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { LABEL_RULES, type PolicyRule, type RequestLanding, type Verdict } from '@seyf/contracts';
import {
  encryptRequestUpload,
  fingerprint,
  formatFingerprint,
  fromB64,
  randomUuidV4,
  ready,
  SeyfCryptoError,
  toB64,
  verifyKeyRecord,
  type KeyRecord,
} from '@seyf/crypto';
import { BrandMark, IconAlert, IconShieldCheck, IconUpload } from '../components/Icons';
import { ViewerFrame } from '../components/ViewerFrame';
import { Banner, Button, Countdown, Fingerprint, LabelChip, Loading, More, useNow } from '../components/ui';
import { ApiError, requestApi, uploadObject } from '../lib/api';
import { toArrayBuffer } from '../lib/bytes';
import { formatBytes, formatDateTime, isoSeconds } from '../lib/format';
import { RULE_INFO } from '../lib/labels';
import type { ViewerChannel } from '../lib/viewer';

const FRAGMENT = /^[A-Za-z0-9_-]{86}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_FILE = 100 * 1024 * 1024;

/** Read the fragment once, then take it out of the address bar and history entry. */
function takeFragment(): string | null {
  const raw = location.hash.replace(/^#/, '');
  if (raw) history.replaceState(null, '', location.pathname + location.search);
  return FRAGMENT.test(raw) ? raw : null;
}

/** The first 32 bytes of the fragment: the member's key fingerprint. */
function fragmentFingerprint(f: string): Uint8Array {
  const bin = atob(f.replace(/-/g, '+').replace(/_/g, '/') + '==');
  return Uint8Array.from(bin.slice(0, 32), (c) => c.charCodeAt(0));
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return d === 0;
}

type Step = 'email' | 'code' | 'file' | 'done';
type Scan = { s: 'idle' | 'running' } | { s: 'done'; verdict: Verdict; rules: PolicyRule[] };

export function RequestUploadPage({ requestId }: { requestId: string }) {
  const now = useNow();
  const fragment = useRef<string | null>(null);
  const [booted, setBooted] = useState(false);
  const [landing, setLanding] = useState<RequestLanding | null>(null);
  const [landingError, setLandingError] = useState<string | null>(null);
  const [member, setMember] = useState<{
    kr: KeyRecord;
    fpText: string;
  } | null>(null);
  const [memberError, setMemberError] = useState<string | null>(null);
  const [step, setStep] = useState<Step>('email');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [token, setToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [file, setFile] = useState<{
    name: string;
    type: string;
    size: number;
  } | null>(null);
  const bytes = useRef<Uint8Array | null>(null);
  const [channel, setChannel] = useState<ViewerChannel | null>(null);
  const [viewerBroken, setViewerBroken] = useState<string | null>(null);
  const [scan, setScan] = useState<Scan>({ s: 'idle' });
  const [stage, setStage] = useState('');
  const [pct, setPct] = useState(0);

  useEffect(() => {
    if (fragment.current === null) fragment.current = takeFragment();
    void ready().then(() => setBooted(true));
    requestApi
      .landing(requestId)
      .then(setLanding, (e) =>
        setLandingError(e instanceof ApiError && e.status === 404 ? 'This link does not exist.' : 'The link could not be loaded. Try again later.'),
      );
    return () => {
      bytes.current?.fill(0);
      bytes.current = null;
    };
  }, [requestId]);

  // Check the member's signed key record against the fingerprint the member put in the link.
  useEffect(() => {
    if (!booted || !landing || !fragment.current) return;
    try {
      const kr = verifyKeyRecord(fromB64(landing.memberKeyRecord), fromB64(landing.memberKrSig), landing.memberId);
      const fp = fingerprint(kr.userId, kr.edPk, kr.xPk);
      if (!sameBytes(fp, fragmentFingerprint(fragment.current))) {
        setMemberError('The key the server gave for this person does not match the link. Do not upload. Tell them.');
        return;
      }
      setMember({ kr, fpText: formatFingerprint(fp) });
    } catch {
      setMemberError('The key record for this person did not verify. Do not upload. Tell them.');
    }
  }, [booted, landing]);

  const sendCode = async (ev: FormEvent) => {
    ev.preventDefault();
    setError(null);
    const e = email.trim();
    if (!EMAIL.test(e) || e.length > 320) return setError('Enter one valid e-mail address.');
    setBusy(true);
    try {
      await requestApi.email(requestId, e);
      setStep('code');
    } catch (x) {
      setError(
        x instanceof ApiError && x.status === 429
          ? 'Too many codes asked for. Wait and try again.'
          : x instanceof ApiError && x.status === 410
            ? 'This link is closed.'
            : 'The code could not be sent.',
      );
    } finally {
      setBusy(false);
    }
  };

  const verify = async (ev: FormEvent) => {
    ev.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const r = await requestApi.verify(requestId, email.trim(), code.trim());
      setToken(r.uploadToken);
      setStep('file');
    } catch (x) {
      if (x instanceof ApiError && x.status === 422) setError(x.message.replace(/^wrong/, 'Wrong'));
      else if (x instanceof ApiError && x.status === 410) setError('This code has expired or the link is closed. Ask for a new code.');
      else if (x instanceof ApiError && x.status === 429) setError('Too many tries. Wait a minute.');
      else setError('The code could not be checked.');
    } finally {
      setBusy(false);
    }
  };

  const pick = async (f: File | undefined) => {
    setError(null);
    if (!f) return;
    if (f.size > MAX_FILE) return setError(`This file is ${formatBytes(f.size)}. The limit is ${formatBytes(MAX_FILE)}.`);
    const buf = new Uint8Array(await f.arrayBuffer());
    bytes.current?.fill(0);
    bytes.current = buf;
    setFile({
      name: f.name,
      type: f.type || 'application/octet-stream',
      size: f.size,
    });
    setScan({ s: 'idle' });
  };

  // Policy check in the isolated viewer, the same as for members. The verdict goes to the member.
  useEffect(() => {
    const b = bytes.current;
    if (!file || !b || scan.s !== 'idle') return;
    if (viewerBroken) return setScan({ s: 'done', verdict: 'not-scanned', rules: [] });
    if (!channel) return;
    setScan({ s: 'running' });
    channel
      .request({
        kind: 'scan',
        data: toArrayBuffer(b),
        fileName: file.name,
        mimeType: file.type,
      })
      .then(
        (r) => setScan(r.kind === 'scanned' ? { s: 'done', verdict: r.verdict, rules: r.rules } : { s: 'done', verdict: 'not-scanned', rules: [] }),
        () => setScan({ s: 'done', verdict: 'not-scanned', rules: [] }),
      );
  }, [file, channel, scan.s, viewerBroken]);

  const send = async () => {
    const b = bytes.current;
    const f = fragment.current;
    if (!b || !file || !landing || !member || !token || !f || scan.s !== 'done') return;
    setError(null);
    setBusy(true);
    try {
      setStage('Encrypting in this browser…');
      const rule = LABEL_RULES[landing.label];
      const t0 = Date.now();
      const transferId = randomUuidV4();
      const expiresAt = isoSeconds(new Date(t0 + Math.min(168, rule.maxExpiryHours) * 3_600_000));
      const out = encryptRequestUpload({
        requestId,
        fragment: f,
        member: {
          userId: member.kr.userId,
          edPk: member.kr.edPk,
          xPk: member.kr.xPk,
        },
        transferId,
        createdAt: isoSeconds(new Date(t0)),
        expiresAt,
        maxOpens: Math.min(3, rule.maxOpensMax),
        label: landing.label,
        file: b,
        meta: { name: file.name, type: file.type, size: b.length },
      });
      setStage('Uploading the encrypted file…');
      const created = await requestApi.upload(requestId, {
        uploadToken: token,
        transferId,
        manifest: toB64(out.manifestBytes),
        manifestSig: toB64(out.manifestSig),
        metaCt: toB64(out.metaCt),
        ctLen: out.ctLen,
        expiresAt,
        maxOpens: Math.min(3, rule.maxOpensMax),
        verdict: scan.verdict,
        verdictRules: scan.rules,
        sealedKey: toB64(out.sealedKeys[0]!.sealedKey),
        senderEdPk: toB64(out.senderEdPk),
        senderTag: toB64(out.senderTag),
      });
      await uploadObject(created.upload.url, created.upload.headers, out.object, setPct);
      setStage('Finishing…');
      await requestApi.complete(requestId, transferId, token);
      b.fill(0);
      bytes.current = null;
      setStep('done');
    } catch (x) {
      if (x instanceof SeyfCryptoError) setError(`Encryption refused (${x.code}). Nothing was uploaded.`);
      else if (x instanceof ApiError && x.status === 410) setError('The link or your upload session is closed. Ask for a new code.');
      else if (x instanceof ApiError && x.status === 422) setError(x.message);
      else setError('The upload did not finish. Try again with a new code.');
    } finally {
      setBusy(false);
      setStage('');
    }
  };

  let body;
  if (landingError) body = <Banner tone="danger" title={landingError} />;
  else if (!landing || !booted) body = <Loading text="Loading…" />;
  else if (step === 'done') {
    body = (
      <Banner tone="accent" title="Sent, encrypted" icon={<IconShieldCheck />}>
        {landing.memberDisplayName || landing.memberEmail} was told a file arrived. Only they can open it. You can close this page.
      </Banner>
    );
  } else {
    body = (
      <div className="card">
        <div className="card-head">
          <div>
            <div className="strong">Send a file to {landing.memberDisplayName || landing.memberEmail}</div>
            <div className="muted small">{landing.memberEmail}</div>
          </div>
          <LabelChip label={landing.label} />
        </div>
        <div className="card-body stack">
          <dl className="kv">
            <dt>Link closes</dt>
            <dd>
              {formatDateTime(landing.expiresAt)} · <Countdown until={landing.expiresAt} now={now} />
            </dd>
            {member ? (
              <>
                <dt>Their key</dt>
                <dd>
                  <Fingerprint value={member.fpText} />
                </dd>
              </>
            ) : null}
          </dl>
          {!fragment.current ? (
            <Banner tone="danger" title="This link is incomplete" icon={<IconAlert />}>
              The part after # is missing or damaged. Open the link exactly as you received it.
            </Banner>
          ) : memberError ? (
            <Banner tone="danger" title="Key check failed" icon={<IconAlert />}>
              {memberError}
            </Banner>
          ) : !landing.open ? (
            <Banner tone="info" title="This link is closed">
              It expired, was closed or has no uploads left. Ask for a new one.
            </Banner>
          ) : !member ? (
            <Loading text="Checking the key…" />
          ) : step === 'email' ? (
            <form className="stack" onSubmit={(e) => void sendCode(e)} noValidate>
              <label className="stack">
                <span className="strong small">Your e-mail</span>
                <input
                  className="input"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  aria-label="Your e-mail"
                  autoComplete="email"
                  disabled={busy}
                />
              </label>
              <p className="muted tiny">We send a 6-digit code to prove the address. The receiver sees it next to your file.</p>
              {error ? <Banner tone="danger" title={error} /> : null}
              <Button type="submit" variant="primary" block busy={busy} disabled={!email.trim()}>
                Send code
              </Button>
            </form>
          ) : step === 'code' ? (
            <form className="stack" onSubmit={(e) => void verify(e)}>
              <label className="stack">
                <span className="strong small">Code from the e-mail</span>
                <input
                  className="input mono"
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  aria-label="Code"
                  disabled={busy}
                />
              </label>
              {error ? <Banner tone="danger" title={error} /> : null}
              <Button type="submit" variant="primary" block busy={busy} disabled={code.length !== 6}>
                Check code
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setStep('email');
                  setCode('');
                  setError(null);
                }}
              >
                Use another address or get a new code
              </Button>
            </form>
          ) : (
            <div className="stack">
              <label className="stack">
                <span className="strong small">File</span>
                <input className="input" type="file" aria-label="File" disabled={busy} onChange={(e) => void pick(e.target.files?.[0])} />
              </label>
              {file ? (
                <div className="small">
                  <span className="strong break">{file.name}</span> <span className="muted gap-l">{formatBytes(file.size)}</span>
                </div>
              ) : null}
              {scan.s === 'running' ? <div className="small muted">Checking for sensitive data…</div> : null}
              {scan.s === 'done' && scan.verdict === 'flagged' ? (
                <Banner tone="warn" title="Sensitive data found">
                  {scan.rules.map((r) => RULE_INFO[r]?.name ?? r).join(', ')}. You can still send it; the receiver sees this result.
                </Banner>
              ) : null}
              {error ? <Banner tone="danger" title={error} /> : null}
              <Button variant="primary" size="lg" block busy={busy} disabled={!file || scan.s !== 'done'} onClick={() => void send()}>
                <IconUpload /> Encrypt and send
              </Button>
              {stage ? (
                <div className="small muted">
                  {stage}
                  {stage.startsWith('Uploading') ? ` ${Math.round(pct * 100)}%` : ''}
                </div>
              ) : null}
            </div>
          )}
          <More label="What happens">
            <p className="muted small">
              The file is encrypted in this browser to the receiver&apos;s key only. The server stores ciphertext it cannot read. The part of the link after #
              never leaves this page; it proves to the receiver that the upload came through their link.
            </p>
          </More>
        </div>
        <ViewerFrame visible={false} title="Policy check (isolated)" onChannel={setChannel} onBroken={setViewerBroken} />
      </div>
    );
  }

  return (
    <div className="gate guest">
      <div className="gate-head">
        <BrandMark className="brand-mark" />
        <div className="brand-name">Seyf</div>
      </div>
      {body}
    </div>
  );
}
