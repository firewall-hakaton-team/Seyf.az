import type { ReactNode } from 'react';
import type { InboxItem, Label } from '@seyf/contracts';
import { CountUp } from './charts';
import { IconClock, IconEye, IconInbox, IconSearch } from './Icons';
import { Countdown, Link } from './ui';

/*
 * Inbox dashboard pieces, after the "Explo" file-manager board: a search bar, three figure cards (the first one
 * lit in lime and lifted), a quick-access row of file tiles, and a usage donut with its two totals. The cards
 * show the inbox's own numbers: files ready, opens left, files that expire in a day. Classes and SVG
 * attributes only (no style attributes: CSP style-src 'self').
 */

const clamp01 = (n: number) => Math.max(0, Math.min(1, n));

export function SearchBar({ value, onChange, actions }: { value: string; onChange: (v: string) => void; actions?: ReactNode }) {
  return (
    <div className="ib-search">
      <label className="ib-field">
        <IconSearch aria-hidden="true" />
        <span className="sr-only">Search the inbox</span>
        <input type="search" value={value} onChange={(e) => onChange(e.target.value)} placeholder="Search" autoComplete="off" spellCheck={false} />
      </label>
      {actions}
    </div>
  );
}

function StatCard({ icon, title, value, total, hot }: { icon: ReactNode; title: string; value: number; total: number; hot?: boolean }) {
  const pct = total ? clamp01(value / total) : 0;
  return (
    <div className={hot ? 'ib-stat hot' : 'ib-stat'}>
      <span className="ib-stat-ico" aria-hidden="true">
        {icon}
      </span>
      <b className="ib-stat-title">{title}</b>
      <div className="ib-bar" role="img" aria-label={`${title}: ${value} of ${total}`}>
        <i className="ib-bar-fill" data-p={Math.round(pct * 20) * 5} />
      </div>
      <div className="ib-stat-nums">
        <span>
          <CountUp value={value} />
        </span>
        <span>{total}</span>
      </div>
    </div>
  );
}

export function StatCards({
  ready,
  all,
  opensLeft,
  maxOpens,
  expiring,
}: {
  ready: number;
  all: number;
  opensLeft: number;
  maxOpens: number;
  expiring: number;
}) {
  return (
    <div className="ib-stats">
      <StatCard hot icon={<IconInbox />} title="Ready to open" value={ready} total={all} />
      <StatCard icon={<IconEye />} title="Opens left" value={opensLeft} total={maxOpens} />
      <StatCard icon={<IconClock />} title="Expire in 24 hours" value={expiring} total={ready} />
    </div>
  );
}

const KIND: Record<Label, { tag: string; cls: string }> = {
  public: { tag: 'PUB', cls: 'k-pub' },
  internal: { tag: 'INT', cls: 'k-int' },
  confidential: { tag: 'CONF', cls: 'k-conf' },
  'strictly-confidential': { tag: 'TOP', cls: 'k-top' },
};

function FileGlyph({ label }: { label: Label }) {
  const k = KIND[label];
  return (
    <span className={`ib-glyph ${k.cls}`} aria-hidden="true">
      <svg viewBox="0 0 48 56" focusable="false">
        <path className="g-body" d="M6 4a4 4 0 0 1 4-4h20l12 12v40a4 4 0 0 1-4 4H10a4 4 0 0 1-4-4z" />
        <path className="g-fold" d="M30 0v8a4 4 0 0 0 4 4h8z" />
      </svg>
      <em>{k.tag}</em>
    </span>
  );
}

export function QuickAccess({ items, now }: { items: InboxItem[]; now: number }) {
  return (
    <div className="ib-quick">
      {items.length === 0 ? (
        <p className="ib-none">Nothing is waiting for you.</p>
      ) : (
        items.map((i) => (
          <Link key={i.transferId} to={`/t/${i.transferId}`} className="ib-tile">
            <FileGlyph label={i.label} />
            <span className="ib-tile-who">{i.external?.email ?? (i.senderDisplayName || i.senderEmail)}</span>
            <span className="ib-tile-left">
              <Countdown until={i.expiresAt} now={now} short />
            </span>
          </Link>
        ))
      )}
    </div>
  );
}

/** A thick ring: `value` (0–100) in lime, the rest a track; the percentage sits in the middle. */
export function UsageDonut({ value, total, used }: { value: number; total: number; used: number }) {
  const v = Math.max(0, Math.min(100, value));
  return (
    <div className="ib-donut">
      <div className="ib-ring">
        <svg viewBox="0 0 100 100" role="img" aria-label={`Opens used: ${Math.round(v)}%`} focusable="false">
          <circle className="rg-track" cx="50" cy="50" r="40" pathLength={100} />
          <circle className="rg-val" cx="50" cy="50" r="40" pathLength={100} strokeDasharray="100" strokeDashoffset={100 - v} transform="rotate(-90 50 50)" />
        </svg>
        <div className="ib-ring-mid">
          <b>
            <CountUp value={Math.round(v)} />%
          </b>
          <span>Used</span>
        </div>
      </div>
      <dl className="ib-tot">
        <div>
          <dt>Total opens</dt>
          <dd>{total}</dd>
        </div>
        <div>
          <dt>Used opens</dt>
          <dd>{used}</dd>
        </div>
      </dl>
    </div>
  );
}
