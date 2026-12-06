import { useEffect, useRef, useState } from 'react';
import { SANDBOX_MAX_BYTES, type SandboxResultResponse, type SandboxVerdict } from '@seyf/contracts';
import { IconAlert, IconShieldCheck } from './Icons';
import { Badge, Banner, Button, Dialog } from './ui';
import { api, ApiError } from '../lib/api';
import { formatBytes } from '../lib/format';

/**
 * Recipient-consented detonation (#67). End-to-end encryption stays the default: nothing leaves this
 * browser unless the recipient reads what will happen and agrees. Then the decrypted bytes go to the
 * organisation's sandbox (Windows Sandbox on the analysis host, no network), both steps are written
 * to the audit chain, and the verdict comes back here.
 */

const FINDING_TEXT: Record<string, string> = {
  EICAR: 'Antivirus test signature (EICAR)',
  EXECUTABLE_PE: 'Windows program',
  EXECUTABLE_ELF: 'Linux program',
  EXECUTABLE_MACHO: 'macOS program',
  OOXML_MACROS: 'Office macros',
  OOXML_EXTERNAL_RELATIONSHIP: 'Office file that loads something from outside (could be a leak canary)',
  PDF_JAVASCRIPT: 'PDF with JavaScript',
  PDF_OPEN_ACTION: 'PDF that runs an action when opened',
  PDF_LAUNCH: 'PDF that tries to launch a program',
  PDF_EMBEDDED_FILE: 'PDF with an embedded file',
  SCRIPT_EXTENSION: 'Script file',
  DOUBLE_EXTENSION: 'Double extension (e.g. invoice.pdf.exe)',
  DYN_EXECUTED: 'Ran in Windows Sandbox',
  DYN_CHILD_PROCESS: 'Started other programs',
  DYN_PERSISTENCE_RUN_KEY: 'Added itself to Windows start-up (Run key)',
  DYN_PERSISTENCE_TASK: 'Created a scheduled task',
  DYN_PERSISTENCE_STARTUP: 'Dropped a file into the Startup folder',
  DYN_DROPPED_EXECUTABLE: 'Wrote a new program or script to disk',
  DYN_NOT_RUN: 'Could not be run in Windows Sandbox; static checks only',
};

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
    <section className="card card-pad stack" aria-label="Sandbox detonation">
      <div className="row wrap">
        <div className="strong">{required ? 'Check this file before downloading' : 'Not sure about this file?'}</div>
        <Badge tone={required ? 'warn' : 'neutral'}>{required ? 'Needed to download' : 'Optional'}</Badge>
      </div>
      {st.s === 'idle' ? (
        <>
          <p className="small muted">
            Run it in your organisation’s sandbox: a throw-away Windows Sandbox with no network. This is the only way it leaves end-to-end
            encryption, and only if you agree.
          </p>
          <div>
            <Button onClick={() => setAsking(true)} disabled={!bytes || tooBig}>
              Detonate in sandbox
            </Button>
          </div>
          {tooBig ? <p className="tiny muted">Over {formatBytes(SANDBOX_MAX_BYTES)}: too large for the sandbox.</p> : null}
        </>
      ) : null}
      {st.s === 'sending' || st.s === 'waiting' ? (
        <div className="row small muted" role="status">
          <span className="spinner" aria-hidden="true" />
          {st.s === 'sending' ? 'Sending to the sandbox…' : 'Running in Windows Sandbox. Programs and scripts take about a minute…'}
        </div>
      ) : null}
      {st.s === 'done' ? <Verdict r={st.r} /> : null}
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

function Verdict({ r }: { r: SandboxResultResponse }) {
  const tone = r.verdict === 'malicious' ? 'danger' : r.verdict === 'suspicious' ? 'warn' : 'ok';
  const title = r.verdict === 'malicious' ? 'Malicious: do not open this file' : r.verdict === 'suspicious' ? 'Suspicious: open only if you expected it' : 'Nothing harmful found';
  const findings = r.findings ?? [];
  return (
    <Banner tone={tone} title={title} icon={r.verdict === 'clean' ? <IconShieldCheck /> : <IconAlert />}>
      {findings.length ? (
        <ul className="small mt-4">
          {findings.map((f) => (
            <li key={f}>{FINDING_TEXT[f] ?? f}</li>
          ))}
        </ul>
      ) : (
        <span className="small">No rule matched.</span>
      )}
      <div className="tiny muted mt-4 break">SHA-256 {r.sha256}</div>
    </Banner>
  );
}
