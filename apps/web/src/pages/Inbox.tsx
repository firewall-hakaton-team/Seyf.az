import { useCallback, useEffect, useState } from 'react';
import type { InboxItem } from '@seyf/contracts';
import { atLeast, RefreshButton, SkeletonRows } from '../components/feedback';
import { IconChevronRight, IconClock, IconEye, IconFileLock, IconInbox } from '../components/Icons';
import { Badge, Banner, Button, Countdown, Empty, LabelChip, Link, useNow, type Tone } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { formatDateTime } from '../lib/format';
import { navigate } from '../lib/router';

export function inboxState(i: InboxItem, now: number): { text: string; tone: Tone } {
  if (i.revoked) return { text: 'Revoked', tone: 'danger' };
  if (i.approval === 'pending') return { text: 'Waiting for approval', tone: 'warn' };
  if (new Date(i.expiresAt).getTime() <= now) return { text: 'Expired', tone: 'neutral' };
  if (i.opensUsed >= i.maxOpens) return { text: 'Used', tone: 'neutral' };
  if (i.openable) return { text: 'Ready to open', tone: 'accent' };
  return { text: 'Unavailable', tone: 'neutral' };
}

export function InboxPage() {
  const [items, setItems] = useState<InboxItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<'open' | 'all'>('open');
  const now = useNow();

  const [refreshing, setRefreshing] = useState(false);
  const load = useCallback((manual?: boolean) => {
    setError(null);
    if (manual) setRefreshing(true);
    atLeast(api.inbox(), manual ? 650 : 0)
      .then(
        (r) => setItems([...r].sort((a, b) => b.createdAt.localeCompare(a.createdAt))),
        (e) => setError(e instanceof ApiError ? `The inbox could not be loaded (${e.code}).` : 'The inbox could not be loaded.'),
      )
      .finally(() => setRefreshing(false));
  }, []);
  useEffect(() => load(), [load]);

  const openable = items?.filter((i) => i.openable && !i.revoked && new Date(i.expiresAt).getTime() > now) ?? [];
  const shown = tab === 'open' ? openable : (items ?? []);

  const DAY = 86_400_000;
  const expiringSoon = openable.filter((i) => new Date(i.expiresAt).getTime() - now < DAY).length;

  return (
    <>
      <header className="page-head">
        <div>
          <h1>Files sent to you</h1>
          <p>{items && openable.length ? 'Encrypted to your key. Only this browser can open them.' : 'Files colleagues send you appear here.'}</p>
        </div>
        {items && openable.length ? (
          <div className="tally">
            <span className="tally-num">{openable.length}</span>
            <span className="tally-text">
              <span className="strong">ready to open</span>
              {expiringSoon ? <span className="warn-text">{expiringSoon} expire within a day</span> : <span className="muted">none expire today</span>}
            </span>
          </div>
        ) : null}
      </header>
      {error ? <Banner tone="danger" title={error} /> : null}
      <div className="card">
        <div className="card-head">
          <div className="tabs" role="tablist" aria-label="Show">
            <button type="button" role="tab" aria-selected={tab === 'open'} onClick={() => setTab('open')}>
              Ready to open {items ? `(${openable.length})` : ''}
            </button>
            <button type="button" role="tab" aria-selected={tab === 'all'} onClick={() => setTab('all')}>
              All {items ? `(${items.length})` : ''}
            </button>
          </div>
          <RefreshButton onClick={() => load(true)} />
        </div>
        {(items === null && !error) || refreshing ? (
          <SkeletonRows rows={Math.min(Math.max(shown.length, 2), 5)} label="Loading your inbox…" />
        ) : shown.length === 0 ? (
          <Empty icon={<IconInbox />} title={tab === 'open' ? 'Nothing waiting for you' : 'No files yet'}>
            When someone sends you a file, it appears here.
          </Empty>
        ) : (
          <div className="list">
            {shown.map((i) => {
              const st = inboxState(i, now);
              const left = Math.max(0, i.maxOpens - i.opensUsed);
              return (
                <Link key={i.transferId} to={`/t/${i.transferId}`} className="list-row">
                  <div className="row list-main">
                    <div className="file-icon" aria-hidden="true">
                      <IconFileLock />
                    </div>
                    <div className="list-text">
                      <div className="title">
                        {i.external ? (
                          <>
                            {i.external.email} <span className="muted small gap-l">external, through your file request</span>
                          </>
                        ) : (
                          <>
                            {i.senderDisplayName || i.senderEmail} <span className="muted small gap-l">{i.senderEmail}</span>
                          </>
                        )}
                      </div>
                      <div className="meta">
                        <LabelChip label={i.label} />
                        <span>{formatDateTime(i.createdAt)}</span>
                        <span className={i.openable && Date.parse(i.expiresAt) - now < 86_400_000 ? 'warn-text' : undefined}>
                          <IconClock /> <Countdown until={i.expiresAt} now={now} />
                        </span>
                        <span>
                          <IconEye /> {left} of {i.maxOpens} {i.maxOpens === 1 ? 'open' : 'opens'} left
                        </span>
                      </div>
                    </div>
                  </div>
                  <div className="row list-end">
                    {i.openable ? null : <Badge tone={st.tone}>{st.text}</Badge>}
                    <IconChevronRight width={18} height={18} className="muted" />
                  </div>
                </Link>
              );
            })}
          </div>
        )}
      </div>
      <p className="muted tiny mt-12">
        Sender names here come from the company directory. When you open a file, Seyf shows the sender from the signed manifest instead.
      </p>
      {items && items.length > 0 && tab === 'open' && openable.length === 0 ? (
        <div className="row mt-12">
          <Button size="sm" variant="ghost" onClick={() => navigate('/send')}>
            Send a file instead
          </Button>
        </div>
      ) : null}
    </>
  );
}
