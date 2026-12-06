import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import type { InboxItem } from '@seyf/contracts';
import { QuickAccess, SearchBar, StatCards, UsageDonut } from '../components/dash';
import { FileRack, LanyardStage } from '../components/rack';
import { atLeast, RefreshButton, SkeletonRows } from '../components/feedback';
import { IconChevronRight, IconInbox } from '../components/Icons';
import { Banner, Button, Countdown, Empty, Link, initials, useNow, type Tone } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { LABEL_INFO } from '../lib/labels';
import { navigate } from '../lib/router';

export function inboxState(i: InboxItem, now: number): { text: string; tone: Tone } {
  if (i.revoked) return { text: 'Revoked', tone: 'danger' };
  if (i.approval === 'pending') return { text: 'Waiting for approval', tone: 'warn' };
  if (new Date(i.expiresAt).getTime() <= now) return { text: 'Expired', tone: 'neutral' };
  if (i.opensUsed >= i.maxOpens) return { text: 'Used', tone: 'neutral' };
  if (i.openable) return { text: 'Ready to open', tone: 'accent' };
  return { text: 'Unavailable', tone: 'neutral' };
}

/* Below this width the shell shows the bottom dock; there the inbox is two screens (apps/mobile):
   "/" keeps what you act on, "/recent" holds usage, next to expire and the file rack. */
const PHONE = '(max-width: 760px)';
const onPhoneChange = (cb: () => void) => {
  const mq = matchMedia(PHONE);
  mq.addEventListener('change', cb);
  return () => mq.removeEventListener('change', cb);
};
const usePhone = () => useSyncExternalStore(onPhoneChange, () => matchMedia(PHONE).matches);

export function InboxPage({ part }: { part?: 'recent' } = {}) {
  const [items, setItems] = useState<InboxItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<'open' | 'all'>('open');
  const [q, setQ] = useState('');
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

  const DAY = 86_400_000;
  const all = items ?? [];
  const openable = all.filter((i) => i.openable && !i.revoked && new Date(i.expiresAt).getTime() > now);
  const needle = q.trim().toLowerCase();
  const matches = (i: InboxItem) =>
    !needle || [i.senderDisplayName, i.senderEmail, i.external?.email ?? '', LABEL_INFO[i.label].title].some((t) => t.toLowerCase().includes(needle));
  const shown = (tab === 'open' ? openable : all).filter(matches);
  const soonest = [...openable].sort((a, b) => new Date(a.expiresAt).getTime() - new Date(b.expiresAt).getTime());
  const quick = soonest.filter(matches).slice(0, 4);

  const maxOpens = openable.reduce((n, i) => n + i.maxOpens, 0);
  const opensLeft = openable.reduce((n, i) => n + Math.max(0, i.maxOpens - i.opensUsed), 0);
  const expiringSoon = openable.filter((i) => new Date(i.expiresAt).getTime() - now < DAY).length;
  const opensUsed = all.reduce((n, i) => n + i.opensUsed, 0);
  const opensTotal = all.reduce((n, i) => n + i.maxOpens, 0);
  const usedPct = opensTotal ? (opensUsed / opensTotal) * 100 : 0;
  const loading = (items === null && !error) || refreshing;
  const phone = usePhone();
  const showMain = !phone || part !== 'recent';
  const showRecent = !phone || part === 'recent';
  // A wide screen shows the whole inbox on one page, so /recent has no page of its own there.
  useEffect(() => {
    if (!phone && part === 'recent') navigate('/', { replace: true });
  }, [phone, part]);

  return (
    <div className="ib">
      {phone && showRecent ? (
        <Link to="/" className="btn btn-ghost btn-sm ib-more">
          ← Inbox
        </Link>
      ) : null}
      <h1 className="sr-only">Files sent to you</h1>
      {showMain ? <SearchBar value={q} onChange={setQ} actions={<RefreshButton onClick={() => load(true)} />} /> : null}
      {error ? <Banner tone="danger" title={error} /> : null}
      <div className="ib-grid">
        {showMain ? (
          <>
            <section className="ib-cards" aria-label="Figures">
              <StatCards ready={openable.length} all={all.length} opensLeft={opensLeft} maxOpens={maxOpens} expiring={expiringSoon} />
            </section>

            <section className="ib-quickwrap" aria-labelledby="ib-quick-h">
              <h2 className="ib-h" id="ib-quick-h">
                Quick access
              </h2>
              <QuickAccess items={quick} now={now} />
            </section>
          </>
        ) : null}
        {phone && showMain ? (
          <Link to="/recent" className="btn btn-secondary ib-more">
            Recent files and usage
          </Link>
        ) : null}

        {showRecent ? (
          <>
            <aside className="ib-side" aria-label="Usage">
              <div className="ib-card">
                <UsageDonut value={usedPct} total={opensTotal} used={opensUsed} />
              </div>
              <div className="ib-card">
                <h2 className="ib-h">Next to expire</h2>
                {soonest.length === 0 ? (
                  <p className="ib-none">Nothing is running out.</p>
                ) : (
                  <ul className="ib-next">
                    {soonest.slice(0, 3).map((i) => {
                      const who = i.external?.email ?? (i.senderDisplayName || i.senderEmail);
                      return (
                        <li key={i.transferId}>
                          <Link to={`/t/${i.transferId}`}>
                            <span className="ib-av" aria-hidden="true">
                              {initials(who)}
                            </span>
                            <span className="ib-next-who">{who}</span>
                            <span className="ib-next-left">
                              <Countdown until={i.expiresAt} now={now} short />
                            </span>
                            <IconChevronRight width={14} height={14} />
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </aside>

            <section className="ib-recent">
              <LanyardStage
                count={shown.length}
                tabs={
                  <div className="tabs" role="tablist">
                    <button type="button" role="tab" aria-selected={tab === 'open'} onClick={() => setTab('open')}>
                      Ready to open {items ? `(${openable.length})` : ''}
                    </button>
                    <button type="button" role="tab" aria-selected={tab === 'all'} onClick={() => setTab('all')}>
                      View all {items ? `(${all.length})` : ''}
                    </button>
                  </div>
                }
              >
                {loading ? (
                  <SkeletonRows rows={Math.min(Math.max(shown.length, 2), 5)} label="Loading your inbox…" />
                ) : shown.length === 0 ? (
                  <Empty icon={<IconInbox />} title={needle ? 'Nothing matches your search' : tab === 'open' ? 'Nothing waiting for you' : 'No files yet'}>
                    {needle
                      ? 'Try a sender’s name or an e-mail address.'
                      : 'When a colleague sends you a file it appears here. Opening it uses one of the opens the sender allowed.'}
                  </Empty>
                ) : (
                  <FileRack items={shown} now={now} stateOf={inboxState} />
                )}
              </LanyardStage>
              <p className="muted tiny mt-12">
                Sender names here come from the company directory. When you open a file, Seyf shows the sender from the signed manifest instead.
              </p>
              {items && items.length > 0 && tab === 'open' && openable.length === 0 && !needle ? (
                <div className="row mt-12">
                  <Button size="sm" variant="ghost" onClick={() => navigate('/send')}>
                    Send a file instead
                  </Button>
                </div>
              ) : null}
            </section>
          </>
        ) : null}
      </div>
    </div>
  );
}
