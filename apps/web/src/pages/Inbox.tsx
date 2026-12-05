import { useCallback, useEffect, useState } from 'react';
import type { InboxItem } from '@seyf/contracts';
import { IconInbox, IconRefresh } from '../components/Icons';
import { Badge, Banner, Button, Countdown, Empty, LabelChip, Link, Loading, PageHead, useNow, type Tone } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { formatDateTime } from '../lib/format';

export function inboxState(i: InboxItem, now: number): { text: string; tone: Tone } {
  if (i.revoked) return { text: 'Revoked', tone: 'danger' };
  if (i.approval === 'pending') return { text: 'Waiting for approval', tone: 'warn' };
  if (new Date(i.expiresAt).getTime() <= now) return { text: 'Expired', tone: 'neutral' };
  if (i.opensUsed >= i.maxOpens) return { text: 'Used', tone: 'neutral' };
  if (i.openable) return { text: 'Ready', tone: 'accent' };
  return { text: 'Unavailable', tone: 'neutral' };
}

export function InboxPage() {
  const [items, setItems] = useState<InboxItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<'open' | 'all'>('open');
  const now = useNow();

  const load = useCallback(() => {
    setError(null);
    api.inbox().then(
      (r) => setItems([...r].sort((a, b) => b.createdAt.localeCompare(a.createdAt))),
      (e) => setError(e instanceof ApiError ? `The inbox could not be loaded (${e.code}).` : 'The inbox could not be loaded.'),
    );
  }, []);
  useEffect(load, [load]);

  const openable = items?.filter((i) => i.openable && !i.revoked && new Date(i.expiresAt).getTime() > now) ?? [];
  const shown = tab === 'open' ? openable : (items ?? []);

  return (
    <>
      <PageHead
        title="Inbox"
        sub="Files encrypted to your key. Only this browser can open them."
        actions={
          <Button variant="ghost" size="sm" onClick={load}>
            <IconRefresh /> Refresh
          </Button>
        }
      />
      {error ? <Banner tone="danger" title={error} /> : null}
      <div className="tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'open'} onClick={() => setTab('open')}>
          Ready to open {items ? <span className="tab-count">{openable.length}</span> : null}
        </button>
        <button type="button" role="tab" aria-selected={tab === 'all'} onClick={() => setTab('all')}>
          All {items ? <span className="tab-count">{items.length}</span> : null}
        </button>
      </div>
      <div className="card">
        {items === null && !error ? (
          <Loading />
        ) : shown.length === 0 ? (
          <Empty icon={<IconInbox />} title={tab === 'open' ? 'Nothing to open' : 'No files yet'} />
        ) : (
          <div className="dlist inbox-cols">
            <div className="dl-head">
              <span>From</span>
              <span>Label</span>
              <span>Received</span>
              <span>Expires</span>
              <span>Opens left</span>
              <span>Status</span>
            </div>
            {shown.map((i) => {
              const st = inboxState(i, now);
              const left = Math.max(0, i.maxOpens - i.opensUsed);
              return (
                <Link key={i.transferId} to={`/t/${i.transferId}`} className="dl-row">
                  <span className="dl-main">
                    {i.external ? (
                      <>
                        <span className="title">{i.external.email}</span>
                        <span className="sub">External · through your file request</span>
                      </>
                    ) : (
                      <>
                        <span className="title">{i.senderDisplayName || i.senderEmail}</span>
                        <span className="sub">{i.senderEmail}</span>
                      </>
                    )}
                  </span>
                  <span>
                    <LabelChip label={i.label} />
                  </span>
                  <span className="muted">{formatDateTime(i.createdAt)}</span>
                  <span className="muted">
                    <Countdown until={i.expiresAt} now={now} short />
                  </span>
                  <span className="num">
                    {left}/{i.maxOpens}
                  </span>
                  <span>
                    <Badge tone={st.tone}>{st.text}</Badge>
                  </span>
                </Link>
              );
            })}
          </div>
        )}
      </div>
    </>
  );
}
