import { useCallback, useEffect, useState } from 'react';
import type { InboxItem } from '@seyf/contracts';
import { IconChevronRight, IconClock, IconEye, IconFileLock, IconInbox, IconRefresh } from '../components/Icons';
import { Badge, Banner, Button, Countdown, Empty, LabelChip, Link, Loading, PageHead, useNow, type Tone } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { formatDateTime } from '../lib/format';
import { navigate } from '../lib/router';

export function inboxState(i: InboxItem, now: number): { text: string; tone: Tone } {
  if (i.revoked) return { text: 'Revoked', tone: 'danger' };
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
        eyebrow="Inbox"
        title="Files sent to you"
        sub="Each file is encrypted to your key. The server can tell you a file exists, but only this browser can open it — after checking who sent it."
        actions={
          <Button variant="ghost" size="sm" onClick={load}>
            <IconRefresh /> Refresh
          </Button>
        }
      />
      {error ? <Banner tone="danger" title={error} /> : null}
      <div className="tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'open'} onClick={() => setTab('open')}>
          Ready to open {items ? `(${openable.length})` : ''}
        </button>
        <button type="button" role="tab" aria-selected={tab === 'all'} onClick={() => setTab('all')}>
          All {items ? `(${items.length})` : ''}
        </button>
      </div>
      <div className="card">
        {items === null && !error ? (
          <Loading />
        ) : shown.length === 0 ? (
          <Empty icon={<IconInbox />} title={tab === 'open' ? 'Nothing waiting for you' : 'No files yet'}>
            When a colleague sends you a file it appears here. Opening it uses one of the opens the sender allowed.
          </Empty>
        ) : (
          <div className="list">
            {shown.map((i) => {
              const st = inboxState(i, now);
              const left = Math.max(0, i.maxOpens - i.opensUsed);
              return (
                <Link key={i.transferId} to={`/t/${i.transferId}`} className="list-row">
                  <div className="row">
                    <div className={`file-icon ${st.tone === 'accent' ? 'accent' : ''}`}>
                      <IconFileLock />
                    </div>
                    <div>
                      <div className="title">
                        {i.senderDisplayName || i.senderEmail} <span className="muted small">· {i.senderEmail}</span>
                      </div>
                      <div className="meta">
                        <LabelChip label={i.label} />
                        <span>{formatDateTime(i.createdAt)}</span>
                        <span>
                          <IconClock /> <Countdown until={i.expiresAt} now={now} />
                        </span>
                        <span>
                          <IconEye /> {left} of {i.maxOpens} {i.maxOpens === 1 ? 'open' : 'opens'} left
                        </span>
                      </div>
                    </div>
                  </div>
                  <div className="row">
                    <Badge tone={st.tone}>{st.text}</Badge>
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
