import type { ReactNode } from 'react';
import type { SandboxReputation, SandboxResultResponse } from '@seyf/contracts';
import { IconAlert, IconCheck, IconFile, IconLink, IconScan, IconShield, IconShieldCheck } from './Icons';
import { CopyButton } from './ui';
import { formatDateTime } from '../lib/format';

/**
 * The sandbox report (#67): one verdict, then the evidence in three columns — what the file is (static
 * checks), what it did (Windows Sandbox) and what antivirus engines already know (VirusTotal, by hash).
 * Classes only, no style attributes (CSP style-src 'self'); the detection bar is SVG geometry.
 */

type Severity = 'high' | 'medium' | 'info';

const FINDINGS: Record<string, { text: string; sev: Severity }> = {
  EICAR: { text: 'Antivirus test signature (EICAR)', sev: 'high' },
  EXECUTABLE_PE: { text: 'Windows program', sev: 'info' },
  EXECUTABLE_ELF: { text: 'Linux program', sev: 'info' },
  EXECUTABLE_MACHO: { text: 'macOS program', sev: 'info' },
  OOXML_MACROS: { text: 'Contains Office macros', sev: 'medium' },
  OOXML_EXTERNAL_RELATIONSHIP: { text: 'Loads something from outside when opened (could be a leak canary)', sev: 'medium' },
  PDF_JAVASCRIPT: { text: 'PDF with JavaScript', sev: 'medium' },
  PDF_OPEN_ACTION: { text: 'PDF runs an action when opened', sev: 'medium' },
  PDF_LAUNCH: { text: 'PDF tries to launch a program', sev: 'high' },
  PDF_EMBEDDED_FILE: { text: 'PDF carries an embedded file', sev: 'medium' },
  SCRIPT_EXTENSION: { text: 'Script file', sev: 'info' },
  DOUBLE_EXTENSION: { text: 'Hides its type behind a double extension (invoice.pdf.exe)', sev: 'medium' },
  DYN_EXECUTED: { text: 'Started in the sandbox', sev: 'info' },
  DYN_CHILD_PROCESS: { text: 'Started other programs', sev: 'medium' },
  DYN_PERSISTENCE_RUN_KEY: { text: 'Added itself to Windows start-up (Run key)', sev: 'high' },
  DYN_PERSISTENCE_TASK: { text: 'Created a scheduled task', sev: 'high' },
  DYN_PERSISTENCE_STARTUP: { text: 'Put a file in the Startup folder', sev: 'high' },
  DYN_DROPPED_EXECUTABLE: { text: 'Wrote a new program or script to disk', sev: 'medium' },
};

const VERDICT = {
  malicious: { word: 'Malicious', advice: 'Do not open this file. Tell the sender and your security team.', icon: <IconAlert /> },
  suspicious: { word: 'Suspicious', advice: 'Open it only if you expected exactly this file from the sender.', icon: <IconAlert /> },
  clean: { word: 'No threats found', advice: 'Nothing harmful showed up in the checks below.', icon: <IconShieldCheck /> },
} as const;

const SEV_WORD: Record<Severity, string> = { high: 'High', medium: 'Medium', info: 'Info' };

function Finding({ code }: { code: string }) {
  const f = FINDINGS[code] ?? { text: code, sev: 'info' as Severity };
  return (
    <li className={`sbx-finding sev-${f.sev}`}>
      <span className="sbx-sev">{SEV_WORD[f.sev]}</span>
      <span>{f.text}</span>
    </li>
  );
}

function Column({ icon, title, sub, children }: { icon: ReactNode; title: string; sub: string; children: ReactNode }) {
  return (
    <div className="sbx-col">
      <div className="sbx-col-head">
        <span className="sbx-col-icon" aria-hidden="true">
          {icon}
        </span>
        <div>
          <div className="sbx-col-title">{title}</div>
          <div className="sbx-col-sub">{sub}</div>
        </div>
      </div>
      {children}
    </div>
  );
}

function Reputation({ rep }: { rep: SandboxReputation | null | undefined }) {
  if (!rep) return <p className="sbx-empty">Not turned on for your organisation.</p>;
  if (rep.status === 'unavailable') return <p className="sbx-empty">The lookup did not answer. The other checks still count.</p>;
  if (rep.status === 'not-found')
    return (
      <>
        <p className="sbx-empty">No antivirus engine has seen this exact file. New or targeted files often look like this.</p>
        {rep.link ? <VtLink href={rep.link} /> : null}
      </>
    );
  const bad = rep.malicious ?? 0;
  const odd = rep.suspicious ?? 0;
  const total = Math.max(rep.engines ?? 0, bad + odd, 1);
  const w = (n: number) => Math.round((n / total) * 1000) / 10;
  return (
    <>
      <div className={`sbx-score ${bad >= 5 ? 'high' : bad + odd > 0 ? 'medium' : 'none'}`}>
        <span className="sbx-score-n">{bad}</span>
        <span className="sbx-score-of">/ {rep.engines ?? 0} engines flag it</span>
      </div>
      <svg className="sbx-bar" viewBox="0 0 100 6" preserveAspectRatio="none" role="img" aria-label={`${bad} malicious, ${odd} suspicious, of ${rep.engines ?? 0}`}>
        <rect className="sbx-bar-track" x="0" y="0" width="100" height="6" rx="3" />
        <rect className="sbx-bar-bad" x="0" y="0" width={w(bad)} height="6" />
        <rect className="sbx-bar-odd" x={w(bad)} y="0" width={w(odd)} height="6" />
      </svg>
      <dl className="sbx-facts">
        {odd ? (
          <>
            <dt>Suspicious</dt>
            <dd>{odd}</dd>
          </>
        ) : null}
        {rep.label ? (
          <>
            <dt>Family</dt>
            <dd className="mono">{rep.label}</dd>
          </>
        ) : null}
        {rep.scannedAt ? (
          <>
            <dt>Last scan</dt>
            <dd>{formatDateTime(rep.scannedAt)}</dd>
          </>
        ) : null}
      </dl>
      {rep.link ? <VtLink href={rep.link} /> : null}
    </>
  );
}

function VtLink({ href }: { href: string }) {
  return (
    <a className="sbx-link" href={href} target="_blank" rel="noopener noreferrer">
      <IconLink /> Open the VirusTotal report
    </a>
  );
}

export function SandboxReport({ r, name }: { r: SandboxResultResponse; name: string }) {
  const verdict = r.verdict ?? 'suspicious';
  const v = VERDICT[verdict];
  const all = r.findings ?? [];
  const dynamic = all.filter((f) => f.startsWith('DYN_') && f !== 'DYN_NOT_RUN');
  const notRun = all.includes('DYN_NOT_RUN');
  const staticF = all.filter((f) => !f.startsWith('DYN_') && !f.startsWith('REPUTATION_'));
  const seconds = r.submittedAt && r.doneAt ? Math.max(1, Math.round((Date.parse(r.doneAt) - Date.parse(r.submittedAt)) / 1000)) : null;

  return (
    <div className={`sbx-report v-${verdict}`}>
      <div className="sbx-verdict" role="status">
        <span className="sbx-verdict-icon" aria-hidden="true">
          {v.icon}
        </span>
        <div className="sbx-verdict-text">
          <div className="sbx-verdict-kicker">Verdict</div>
          <div className="sbx-verdict-word">{v.word}</div>
          <p className="sbx-verdict-advice">{v.advice}</p>
        </div>
        <div className="sbx-file">
          <span className="sbx-file-name" title={name}>
            {name}
          </span>
          {seconds ? <span className="sbx-file-meta">Analysed in {seconds} s</span> : null}
        </div>
      </div>

      <div className="sbx-grid">
        <Column icon={<IconFile />} title="File checks" sub="What the file is">
          {staticF.length ? (
            <ul className="sbx-list">
              {staticF.map((f) => (
                <Finding key={f} code={f} />
              ))}
            </ul>
          ) : (
            <p className="sbx-empty">Nothing unusual in its structure.</p>
          )}
        </Column>
        <Column icon={<IconScan />} title="Behaviour" sub="Windows Sandbox, no network">
          {dynamic.length ? (
            <ul className="sbx-list">
              {dynamic.map((f) => (
                <Finding key={f} code={f} />
              ))}
            </ul>
          ) : (
            <p className="sbx-empty">{notRun ? 'Could not be run; the file checks stand on their own.' : 'Not a program or script, so it was not run.'}</p>
          )}
        </Column>
        <Column icon={<IconShield />} title="Reputation" sub="VirusTotal, by SHA-256 only">
          <Reputation rep={r.reputation} />
        </Column>
      </div>

      <div className="sbx-foot">
        <span className="sbx-hash-label">SHA-256</span>
        <code className="sbx-hash">{r.sha256}</code>
        <CopyButton text={r.sha256} label="Copy" />
        <span className="sbx-foot-note">
          <IconCheck /> The sandbox VM was deleted after the run.
        </span>
      </div>
    </div>
  );
}
