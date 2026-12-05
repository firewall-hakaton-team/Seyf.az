/**
 * "Server's eye" (#21): what the server holds for an item, next to what only this browser knows.
 *
 * Every value on the server side comes from an API response this page already received; nothing here
 * calls the API or sends anything back. Each field says in one sentence why the server cannot use it.
 */
import type { ReactNode } from 'react';
import { IconEye, IconLock } from './Icons';

export interface EyeRow {
  label: string;
  value: ReactNode;
  /** one sentence: why the server cannot use it, or what it is used for */
  why?: string;
  mono?: boolean;
}

/** Shorten base64 for display: first and last characters plus the decoded byte count. */
export function b64Preview(b64: string | null | undefined, keep = 24): string {
  if (!b64) return '—';
  const bytes = Math.floor((b64.replace(/=+$/, '').length * 3) / 4);
  const body = b64.length > keep * 2 ? `${b64.slice(0, keep)}…${b64.slice(-8)}` : b64;
  return `${body} (${bytes} bytes)`;
}

export function bytesPreview(b: Uint8Array | null | undefined, keep = 24): string {
  if (!b) return '—';
  let s = '';
  for (let i = 0; i < Math.min(b.length, keep); i++) s += (b[i] ?? 0).toString(16).padStart(2, '0');
  return `${s}${b.length > keep ? '…' : ''} (${b.length} bytes)`;
}

/** A short, safe look at decrypted content: printable text, or a note that it is binary. Display only. */
export function contentPreview(b: Uint8Array | null | undefined, max = 140): string {
  if (!b) return '—';
  const head = b.subarray(0, Math.min(b.length, 2048));
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(head);
  } catch {
    return `binary content, ${b.length} bytes`;
  }
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x08\x0e-\x1f]/.test(text)) return `binary content, ${b.length} bytes`;
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, max)}…` : one || '(empty)';
}

export async function sha256Fingerprint(b: Uint8Array): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', b as Uint8Array<ArrayBuffer>));
  return Array.from(d.subarray(0, 12), (x) => x.toString(16).padStart(2, '0'))
    .join('')
    .replace(/(.{8})/g, '$1 ')
    .trim();
}

function Rows({ rows }: { rows: EyeRow[] }) {
  return (
    <dl className="eye-rows">
      {rows.map((r) => (
        <div className="eye-row" key={r.label}>
          <dt>{r.label}</dt>
          <dd>
            <div className={r.mono ? 'mono break' : 'break'}>{r.value}</div>
            {r.why ? <div className="eye-why">{r.why}</div> : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function ServerEye({ server, local, note }: { server: EyeRow[]; local: EyeRow[]; note?: ReactNode }) {
  return (
    <section className="server-eye" aria-label="Server's eye">
      <div className="eye-col eye-server">
        <div className="eye-head">
          <IconEye width={16} height={16} /> What the server holds
        </div>
        <Rows rows={server} />
      </div>
      <div className="eye-col eye-local">
        <div className="eye-head">
          <IconLock width={16} height={16} /> Only this browser knows
        </div>
        <Rows rows={local} />
      </div>
      {note ? <p className="eye-note">{note}</p> : null}
    </section>
  );
}
