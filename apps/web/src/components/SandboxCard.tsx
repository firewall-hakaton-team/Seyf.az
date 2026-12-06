import { useEffect, useRef, useState } from 'react';
import { SANDBOX_MAX_BYTES, type SandboxResultResponse } from '@seyf/contracts';
import { IconAlert, IconCheck, IconScan } from './Icons';
import { SandboxReport } from './SandboxReport';
import { Banner, Button, Dialog } from './ui';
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

export function SandboxCard({ transferId, name, getBytes }: { transferId: string; name: string; getBytes: () => Uint8Array | undefined }) {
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
        if (r.status === 'done') return setSt({ s: 'done', r });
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
      <div className="sbx-head">
        <span className="sbx-head-icon" aria-hidden="true">
          <IconScan />
        </span>
        <div>
          <div className="sbx-head-title">Sandbox analysis</div>
          <div className="sbx-head-sub">Optional · Windows Sandbox, no network · deleted after the run</div>
        </div>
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

/** Where the check is: the steps tick off as the run goes; the sandbox step shows the time so far. */
function Progress({ sent, since }: { sent: boolean; since: number | null }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);
  const secs = since ? Math.max(0, Math.round((now - since) / 1000)) : 0;
  const steps: { label: string; state: 'done' | 'active' | 'todo' }[] = [
    { label: 'Sent to the analysis host', state: sent ? 'done' : 'active' },
    { label: 'File checks and reputation lookup', state: sent ? (secs > 3 ? 'done' : 'active') : 'todo' },
    { label: sent && secs > 3 ? `Running in Windows Sandbox · ${secs} s` : 'Running in Windows Sandbox', state: sent && secs > 3 ? 'active' : 'todo' },
    { label: 'Report', state: 'todo' },
  ];
  return (
    <ol className="sbx-steps" role="status" aria-live="polite">
      {steps.map((x) => (
        <li key={x.label.split(' ·')[0]} className={`sbx-step ${x.state}`}>
          <span className="sbx-step-dot" aria-hidden="true">
            {x.state === 'done' ? <IconCheck /> : x.state === 'active' ? <span className="spinner" /> : null}
          </span>
          {x.label}
        </li>
      ))}
      <li className="sbx-step-note">Programs and scripts take about a minute; documents only a few seconds.</li>
    </ol>
  );
}
