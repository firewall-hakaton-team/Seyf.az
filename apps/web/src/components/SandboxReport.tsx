import type { ReactNode } from 'react';
import type { SandboxReputation, SandboxResultResponse } from '@seyf/contracts';
import { CopyButton } from './ui';
import { formatDateTime } from '../lib/format';

/**
 * The sandbox report (#67): a one-line verdict, then every check as a row of the app's ordinary table
 * (static checks, behaviour in Windows Sandbox, VirusTotal by hash), then the hash.
 * Classes only, no style attributes (CSP style-src 'self').
 */

type Severity = 'high' | 'medium' | 'low';

const FINDINGS: Record<string, { text: string; sev: Severity }> = {
  EICAR: { text: 'Antivirus test signature (EICAR)', sev: 'high' },
  EXECUTABLE_PE: { text: 'Windows program', sev: 'low' },
  EXECUTABLE_ELF: { text: 'Linux program', sev: 'low' },
  EXECUTABLE_MACHO: { text: 'macOS program', sev: 'low' },
  OOXML_MACROS: { text: 'Contains Office macros', sev: 'medium' },
  OOXML_EXTERNAL_RELATIONSHIP: { text: 'Loads something from outside when opened (could be a leak canary)', sev: 'medium' },
  PDF_JAVASCRIPT: { text: 'PDF with JavaScript', sev: 'medium' },
  PDF_OPEN_ACTION: { text: 'PDF runs an action when opened', sev: 'medium' },
  PDF_LAUNCH: { text: 'PDF tries to launch a program', sev: 'high' },
  PDF_EMBEDDED_FILE: { text: 'PDF carries an embedded file', sev: 'medium' },
  SCRIPT_EXTENSION: { text: 'Script file', sev: 'low' },
  DOUBLE_EXTENSION: { text: 'Double extension (invoice.pdf.exe)', sev: 'medium' },
  DYN_EXECUTED: { text: 'Ran in the sandbox', sev: 'low' },
  DYN_CHILD_PROCESS: { text: 'Started other programs', sev: 'medium' },
  DYN_PERSISTENCE_RUN_KEY: { text: 'Added itself to Windows start-up (Run key)', sev: 'high' },
  DYN_PERSISTENCE_TASK: { text: 'Created a scheduled task', sev: 'high' },
  DYN_PERSISTENCE_STARTUP: { text: 'Put a file in the Startup folder', sev: 'high' },
  DYN_DROPPED_EXECUTABLE: { text: 'Wrote a new program or script to disk', sev: 'medium' },
};

const VERDICT = {
  malicious: { word: 'Malicious', advice: 'Do not open this file.' },
  suspicious: { word: 'Suspicious', advice: 'Open it only if you expected it.' },
  clean: { word: 'No threats found', advice: 'Nothing harmful showed up.' },
} as const;

const SEV: Record<Severity, string> = { high: 'High', medium: 'Medium', low: 'Low' };

interface Row {
  check: string;
  result: ReactNode;
  sev: Severity | null;
}

function reputationRow(rep: SandboxReputation | null | undefined): Row {
  const check = 'VirusTotal';
  if (!rep) return { check, result: <span className="muted">Not configured</span>, sev: null };
  if (rep.status === 'unavailable') return { check, result: <span className="muted">Lookup failed</span>, sev: null };
  const link = rep.link ? (
    <>
      {' '}
      <a href={rep.link} target="_blank" rel="noopener noreferrer">
        View report
      </a>
    </>
  ) : null;
  if (rep.status === 'not-found') return { check, result: <>Not seen before{link}</>, sev: null };
  const bad = rep.malicious ?? 0;
  const odd = rep.suspicious ?? 0;
  const when = rep.scannedAt ? `, scanned ${formatDateTime(rep.scannedAt)}` : '';
  return {
    check,
    result: (
      <>
        {bad}/{rep.engines ?? 0} engines{odd ? ` (+${odd} suspicious)` : ''}
        {rep.label ? <> · <span className="mono">{rep.label}</span></> : null}
        <span className="muted">{when}</span>
        {link}
      </>
    ),
    sev: bad >= 5 ? 'high' : bad + odd > 0 ? 'medium' : 'low',
  };
}

export function SandboxReport({ r, name }: { r: SandboxResultResponse; name: string }) {
  const verdict = r.verdict ?? 'suspicious';
  const v = VERDICT[verdict];
  const all = r.findings ?? [];
  const row = (check: string) => (f: string): Row => ({ check, result: FINDINGS[f]?.text ?? f, sev: FINDINGS[f]?.sev ?? 'low' });

  const staticRows = all.filter((f) => !f.startsWith('DYN_') && !f.startsWith('REPUTATION_')).map(row('File'));
  const dynRows = all.filter((f) => f.startsWith('DYN_') && f !== 'DYN_NOT_RUN').map(row('Sandbox'));
  const rows: Row[] = [
    ...(staticRows.length ? staticRows : [{ check: 'File', result: <span className="muted">Nothing unusual</span>, sev: null }]),
    ...(dynRows.length
      ? dynRows
      : [{ check: 'Sandbox', result: <span className="muted">{all.includes('DYN_NOT_RUN') ? 'Could not be run' : 'Not run (not a program or script)'}</span>, sev: null }]),
    reputationRow(r.reputation),
  ];
  const seconds = r.submittedAt && r.doneAt ? Math.max(1, Math.round((Date.parse(r.doneAt) - Date.parse(r.submittedAt)) / 1000)) : null;

  return (
    <div className="sbx-report">
      <div className="sbx-summary" role="status">
        <span className={`sbx-dot ${verdict}`} aria-hidden="true" />
        <strong className={`sbx-verdict-word ${verdict}`}>{v.word}</strong>
        <span>{v.advice}</span>
        <span className="sbx-meta muted">
          {name}
          {seconds ? ` · ${seconds} s` : ''}
        </span>
      </div>
      <div className="table-wrap">
        <table className="table sbx-table">
          <thead>
            <tr>
              <th>Check</th>
              <th>Result</th>
              <th>Severity</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((x, i) => (
              <tr key={i}>
                <td className="muted">{x.check}</td>
                <td>{x.result}</td>
                <td className={x.sev ? `sbx-sev ${x.sev}` : 'muted'}>{x.sev ? SEV[x.sev] : '–'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="sbx-hash small">
        <span className="muted">SHA-256</span>
        <code className="mono">{r.sha256}</code>
        <CopyButton text={r.sha256} label="Copy" />
      </div>
    </div>
  );
}
