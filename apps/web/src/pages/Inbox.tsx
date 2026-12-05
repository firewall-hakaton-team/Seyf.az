import { useCallback, useEffect, useState } from 'react';
import type { InboxItem } from '@seyf/contracts';
import { Bars, CountUp, Meter, Ring } from '../components/charts';
import { InboxFigures } from '../components/bento';
import { atLeast, RefreshButton, SkeletonRows } from '../components/feedback';
import { BrandMark, IconChevronRight, IconClock, IconEye, IconFileLock, IconInbox, IconUsers } from '../components/Icons';
import { Badge, Banner, Button, Countdown, Empty, LabelChip, Link, PageHead, useNow, type Tone } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { useApp } from '../lib/context';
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
  const { me } = useApp();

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

  // Overview figures, all from the inbox list itself.
  const DAY = 86_400_000;
  const all = items ?? [];
  // "today" is the local calendar day, the same one the chart's last bar counts
  const todayKey = new Date(now).toDateString();
  const isToday = (iso: string) => new Date(iso).toDateString() === todayKey;
  const newToday = all.filter((i) => isToday(i.createdAt)).length;
  const openableToday = openable.filter((i) => isToday(i.createdAt)).length;
  const week = Array.from({ length: 7 }, (_, k) => {
    const t = new Date(now);
    const d = new Date(t.getFullYear(), t.getMonth(), t.getDate() - (6 - k));
    const key = d.toDateString();
    return {
      label: d.toLocaleDateString('en', { weekday: 'narrow' }),
      value: all.filter((i) => new Date(i.createdAt).toDateString() === key).length,
    };
  });
  const maxOpens = openable.reduce((n, i) => n + i.maxOpens, 0);
  const opensLeft = openable.reduce((n, i) => n + Math.max(0, i.maxOpens - i.opensUsed), 0);
  const expiringSoon = openable.filter((i) => new Date(i.expiresAt).getTime() - now < DAY).length;
  const thisWeek = all.filter((i) => now - new Date(i.createdAt).getTime() < 7 * DAY);
  const senders = new Set(thisWeek.map((i) => i.external?.email ?? i.senderEmail)).size;
  const opensUsed = all.reduce((n, i) => n + i.opensUsed, 0);
  const opensTotal = all.reduce((n, i) => n + i.maxOpens, 0);
  const pct = (a: number, b: number) => (b ? (a / b) * 100 : 0);

  return (
    <>
      <PageHead
        title="Files sent to you"
        sub="Files encrypted to your key. Only this browser can open them."
        actions={
          <RefreshButton onClick={() => load(true)} />
        }
      />
      {error ? <Banner tone="danger" title={error} /> : null}
      {items ? (
        <>
          <InboxFigures ready={openable.length} newToday={newToday} total={all.length} week={week} opensLeft={opensLeft} maxOpens={maxOpens} expiring={expiringSoon} usedPct={pct(opensUsed, opensTotal)}
            now={now}
            next={[...openable].sort((a, b) => new Date(a.expiresAt).getTime() - new Date(b.expiresAt).getTime()).slice(0, 3).map((i) => ({ id: i.transferId, who: i.external?.email ?? (i.senderDisplayName || i.senderEmail), until: i.expiresAt }))}
          />
          <section className="bento bento-3" aria-label="Overview">
            <div className="card welcome">
              <div className="welcome-text">
                <span className="welcome-hi">Welcome back,</span>
                <h2>{me.displayName || me.email}</h2>
                <p>
                  {openable.length ? `${openable.length} ${openable.length === 1 ? 'file is' : 'files are'} waiting for you.` : 'Nothing is waiting for you.'}
                  <br />
                  Only this browser can open them.
                </p>
              </div>
              <BrandMark className="welcome-mark" />
              <button type="button" className="welcome-link" disabled={openable.length === 0} onClick={() => openable[0] && navigate(`/t/${openable[0].transferId}`)}>
                Open the newest <IconChevronRight />
              </button>
            </div>
            <div className="card card-pad vchart">
              <div className="chart-panel">
                <Bars data={week} highlight={6} />
              </div>
              <h3>Received this week</h3>
              <p className="vsub">
                <b>(+{newToday})</b> today
              </p>
              <div className="mini-stats">
                <div className="mini">
                  <span className="mini-head">
                    <span className="icon-tile sm" aria-hidden="true">
                      <IconInbox />
                    </span>
                    Files
                  </span>
                  <b>
                    <CountUp value={thisWeek.length} />
                  </b>
                  <Meter value={pct(thisWeek.length, all.length)} />
                </div>
                <div className="mini">
                  <span className="mini-head">
                    <span className="icon-tile sm" aria-hidden="true">
                      <IconUsers />
                    </span>
                    Senders
                  </span>
                  <b>
                    <CountUp value={senders} />
                  </b>
                  <Meter value={pct(senders, thisWeek.length)} />
                </div>
                <div className="mini">
                  <span className="mini-head">
                    <span className="icon-tile sm" aria-hidden="true">
                      <IconEye />
                    </span>
                    Opens used
                  </span>
                  <b>
                    <CountUp value={opensUsed} />
                  </b>
                  <Meter value={pct(opensUsed, opensTotal)} />
                </div>
              </div>
            </div>
            <div className="card card-pad vref">
              <h3>Opens</h3>
              <p className="vsub">Files you can still open</p>
              <div className="vref-body">
                <div className="vref-tiles">
                  <div className="inner-tile">
                    <span>Ready files</span>
                    <b>
                      <CountUp value={openable.length} /> {openable.length === 1 ? 'file' : 'files'}
                    </b>
                  </div>
                  <div className="inner-tile">
                    <span>Expire in 24h</span>
                    <b>
                      <CountUp value={expiringSoon} />
                    </b>
                  </div>
                </div>
                <Ring value={pct(opensLeft, maxOpens)} caption="Opens left" label={<CountUp value={opensLeft} />} sub={`of ${maxOpens}`} size={150} />
              </div>
            </div>
          </section>
        </>
      ) : null}
      <div className="card">
        <div className="card-head">
          <div>
            <h3>Files</h3>
            <p className="vsub">
              <b>{openable.length}</b> ready to open
            </p>
          </div>
          <div className="tabs" role="tablist">
            <button type="button" role="tab" aria-selected={tab === 'open'} onClick={() => setTab('open')}>
              Ready to open {items ? `(${openable.length})` : ''}
            </button>
            <button type="button" role="tab" aria-selected={tab === 'all'} onClick={() => setTab('all')}>
              All {items ? `(${items.length})` : ''}
            </button>
          </div>
        </div>
        {(items === null && !error) || refreshing ? (
          <SkeletonRows rows={Math.min(Math.max(shown.length, 2), 5)} label="Loading your inbox…" />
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
                        {i.external ? (
                          <>
                            {i.external.email} <span className="muted small">· external, through your file request</span>
                          </>
                        ) : (
                          <>
                            {i.senderDisplayName || i.senderEmail} <span className="muted small">· {i.senderEmail}</span>
                          </>
                        )}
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
