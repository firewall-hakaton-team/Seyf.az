import { useEffect, useRef, useState } from 'react';
import { SANDBOX_MAX_BYTES, type SandboxResultResponse, type SandboxVerdict } from '@seyf/contracts';
import { IconAlert } from './Icons';
import { SandboxReport } from './SandboxReport';
import { Badge, Banner, Button, Dialog } from './ui';
import { api, ApiError } from '../lib/api';
import { formatBytes } from '../lib/format';

/**
 * Recipient-consented detonation (#67). End-to-end encryption stays the default: nothing leaves this
 * browser unless the recipient reads what will happen and agrees. Then the decrypted bytes go to the
 * organisation's sandbox (Windows Sandbox on the analysis host, no network), both steps are written
 * to the audit chain, and the verdict comes back here.
 */

const POLL_MS = 3000;
const POLL_LIMIT_MS = 5 * 60_000;

type State =
  | { s: 'idle' }
  | { s: 'sending' }
  | { s: 'waiting'; submissionId: string; since: number }
  | { s: 'done'; r: SandboxResultResponse }
  | { s: 'error'; msg: string };

export function SandboxCard({
  transferId,
  name,
  getBytes,
  required = false,
  onVerdict,
}: {
  transferId: string;
  name: string;
  getBytes: () => Uint8Array | undefined;
  /** this file cannot be downloaded until it has been checked (programs, unpreviewed files) */
  required?: boolean;
  onVerdict?: (v: SandboxVerdict) => void;
}) {
  const [asking, setAsking] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const [st, setSt] = useState<State>({ s: 'idle' });
  const alive = useRef(true);
  useEffect(() => () => void (alive.current = false), []);

  // A different file was selected: start over.
  useEffect(() => setSt({ s: 'idle' }), [name]);

  const bytes = getBytes();
  const tooBig = !!bytes && bytes.length > SANDBOX_MAX_BYTES;

  const poll = async (submissionId: string, since: number) => {
    while (alive.current) {
      await new Promise((r) => setTimeout(r, POLL_MS));
      try {
        const r = await api.sandboxResult(transferId, submissionId);
        if (r.status === 'done') {
          if (r.verdict) onVerdict?.(r.verdict);
          return setSt({ s: 'done', r });
        }
      } catch (e) {
        return setSt({ s: 'error', msg: e instanceof ApiError ? `${e.code}${e.message ? `: ${e.message}` : ''}` : 'The sandbox could not be reached.' });
      }
      if (Date.now() - since > POLL_LIMIT_MS) return setSt({ s: 'error', msg: 'The sandbox did not answer in 5 minutes. The submission stays in your audit log.' });
    }
  };

  const submit = async () => {
    const b = getBytes();
    setAsking(false);
    setAgreed(false);
    if (!b) return;
    setSt({ s: 'sending' });
    try {
      const { submissionId } = await api.sandboxSubmit(transferId, b, name);
      const since = Date.now();
      setSt({ s: 'waiting', submissionId, since });
      void poll(submissionId, since);
    } catch (e) {
      setSt({ s: 'error', msg: e instanceof ApiError ? `${e.code}${e.message ? `: ${e.message}` : ''}` : 'The sandbox could not be reached.' });
    }
  };

  return (
    <section className="card card-pad stack sbx" aria-label="Sandbox detonation">
      <div className="row wrap">
        <h3 className="sbx-title">{required ? 'Check this file before downloading' : 'Sandbox analysis'}</h3>
        {required ? <Badge tone="warn">Needed to download</Badge> : null}
      </div>
      {st.s === 'idle' ? (
        <div className="sbx-idle">
          <p className="small muted">
            Not sure about this file? Run it in your organisation’s sandbox first. This is the only way it leaves end-to-end encryption, and
            only if you agree.
          </p>
          <Button onClick={() => setAsking(true)} disabled={!bytes || tooBig}>
            Detonate in sandbox
          </Button>
          {tooBig ? <p className="tiny muted">Over {formatBytes(SANDBOX_MAX_BYTES)}: too large for the sandbox.</p> : null}
        </div>
      ) : null}
      {st.s === 'sending' || st.s === 'waiting' ? <Progress sent={st.s === 'waiting'} since={st.s === 'waiting' ? st.since : null} /> : null}
      {st.s === 'done' ? <SandboxReport r={st.r} name={name} /> : null}
      {st.s === 'error' ? <Banner tone="danger" title="Sandbox check failed">{st.msg}</Banner> : null}

      <Dialog
        open={asking}
        onClose={() => setAsking(false)}
        tone="danger"
        icon={<IconAlert />}
        title="Send the decrypted file to the sandbox?"
        footer={
          <>
            <Button onClick={() => setAsking(false)}>Cancel</Button>
            <Button variant="danger" disabled={!agreed} onClick={() => void submit()}>
              Send to sandbox
            </Button>
          </>
        }
      >
        <ul className="small">
          <li>
            <strong>{name}</strong> leaves end-to-end encryption: this browser sends its decrypted bytes to the Seyf server, which passes them
            straight to the organisation’s sandbox.
          </li>
          <li>The server keeps only the file’s SHA-256, its size and the verdict, never the bytes.</li>
          <li>Programs and scripts run in a disposable Windows Sandbox with no network; it is deleted afterwards.</li>
          <li>If your organisation turned it on, the file’s SHA-256 (a fingerprint, not the file) is looked up on VirusTotal.</li>
          <li>Both steps are written to the tamper-evident audit log.</li>
        </ul>
        <label className="check mt-8">
          <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
          <span>I understand and want this file checked.</span>
        </label>
      </Dialog>
    </section>
  );
}

/** One status line while the check runs, with the time so far. */
function Progress({ sent, since }: { sent: boolean; since: number | null }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);
  const secs = since ? Math.max(0, Math.round((now - since) / 1000)) : 0;
  return (
    <div className="row small" role="status">
      <span className="spinner" aria-hidden="true" />
      <span>{sent ? 'Analysing in Windows Sandbox' : 'Sending to the sandbox'}</span>
      {sent ? <span className="muted">{secs} s · programs take about a minute</span> : null}
    </div>
  );
}
