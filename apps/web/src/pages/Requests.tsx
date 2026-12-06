import { RefreshButton, SkeletonRows } from '../components/feedback';
/**
 * File requests (docs/crypto-spec.md section 14). A member makes a link; someone without an account
 * opens it, proves their e-mail with a code and uploads a file encrypted to this member only.
 *
 * The link's fragment is derived from this member's keys and the request id, so it can be shown again
 * on any device that holds the keys. The server never sees it.
 */
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { LABEL_RULES, LABELS, SIZES, type Label, type RequestLinkItem } from '@seyf/contracts';
import { randomUuidV4, requestLinkFragment } from '@seyf/crypto';
import { IconBan, IconPlus, IconUpload } from '../components/Icons';
import { Badge, Banner, Button, CopyButton, Countdown, Dialog, Empty, LabelChip, More, PageHead, useNow } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { useApp } from '../lib/context';
import { ENV } from '../lib/env';
import { formatDateTime, formatHours, isoSeconds, shortId } from '../lib/format';
import { LABEL_INFO, expiryChoices } from '../lib/labels';
import { navigate } from '../lib/router';

function linkFor(keys: Parameters<typeof requestLinkFragment>[0], requestId: string): string {
  return `${ENV.APP_ORIGIN}/r/${requestId}#${requestLinkFragment(keys, requestId)}`;
}

function linkState(l: RequestLinkItem, now: number): { text: string; tone: 'danger' | 'neutral' | 'accent' } {
  if (l.revokedAt) return { text: 'Closed', tone: 'danger' };
  if (l.uploadsUsed >= l.maxUploads) return { text: 'Full', tone: 'neutral' };
  if (new Date(l.expiresAt).getTime() <= now) return { text: 'Expired', tone: 'neutral' };
  return { text: 'Open', tone: 'accent' };
}

export function RequestsPage() {
  const { keys } = useApp();
  const now = useNow();
  const [items, setItems] = useState<RequestLinkItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [label, setLabel] = useState<Label>('internal');
  const [hours, setHours] = useState(168);
  const [maxUploads, setMaxUploads] = useState(5);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [fresh, setFresh] = useState<string | null>(null);
  const [closing, setClosing] = useState<RequestLinkItem | null>(null);
  const [closeBusy, setCloseBusy] = useState(false);

  const load = useCallback(() => {
    api.requests().then(
      (r) => {
        setItems(r);
        setError(null);
      },
      () => setError('File requests could not be loaded.'),
    );
  }, []);
  useEffect(load, [load]);

  const choices = expiryChoices(label).filter((h) => h <= SIZES.REQUEST_MAX_HOURS);
  useEffect(() => {
    if (!choices.includes(hours)) setHours(choices[choices.length - 1] ?? 24);
  }, [label]); // eslint-disable-line react-hooks/exhaustive-deps

  const create = async (ev: FormEvent) => {
    ev.preventDefault();
    setCreateError(null);
    setCreating(true);
    const requestId = randomUuidV4();
    try {
      await api.createRequest({
        requestId,
        label,
        expiresAt: isoSeconds(new Date(Date.now() + hours * 3_600_000)),
        maxUploads,
      });
      setFresh(requestId);
      load();
    } catch (e) {
      setCreateError(e instanceof ApiError ? e.message : 'The server could not be reached.');
    } finally {
      setCreating(false);
    }
  };

  const close = async () => {
    if (!closing) return;
    setCloseBusy(true);
    try {
      await api.revokeRequest(closing.requestId);
      setClosing(null);
      load();
    } catch (e) {
      setError(e instanceof ApiError ? `Closing failed: ${e.message}` : 'Closing failed.');
    } finally {
      setCloseBusy(false);
    }
  };

  return (
    <>
      <PageHead
        title="File requests"
        sub="Let someone without an account send you a file. It is encrypted in their browser to you only."
        actions={
          <RefreshButton onClick={load} variant="secondary" />
        }
      />
      <div className="grid-side">
        <div className="stack-lg">
          {error ? <Banner tone="danger" title={error} /> : null}
          {!items ? (
            <SkeletonRows rows={3} />
          ) : items.length === 0 ? (
            <Empty icon={<IconUpload />} title="No file requests yet">
              Make a link, send it to the person who has the file. They prove their e-mail with a code, then upload.
            </Empty>
          ) : (
            items.map((l) => {
              const st = linkState(l, now);
              return (
                <section className="card" key={l.requestId} data-request={l.requestId}>
                  <div className="card-head">
                    <div>
                      <div className="strong">Request {shortId(l.requestId)}</div>
                      <div className="muted small">
                        Made {formatDateTime(l.createdAt)} · {l.uploadsUsed} of {l.maxUploads} uploads used
                      </div>
                    </div>
                    <div className="row">
                      <LabelChip label={l.label} />
                      <Badge tone={st.tone}>{st.text}</Badge>
                    </div>
                  </div>
                  <div className="card-body stack">
                    {l.open ? (
                      <div className="row wrap">
                        <span className="muted small">
                          <Countdown until={l.expiresAt} now={now} />
                        </span>
                        <span className="spacer" />
                        <CopyButton text={linkFor(keys, l.requestId)} label="Copy link" />
                        <Button size="sm" variant="danger" onClick={() => setClosing(l)}>
                          <IconBan /> Close
                        </Button>
                      </div>
                    ) : null}
                    {l.uploads.length ? (
                      <div className="stack">
                        {l.uploads.map((u) => (
                          <div className="recip" key={u.transferId}>
                            <span className="break">{u.email}</span>
                            <span className="muted small">{formatDateTime(u.createdAt)}</span>
                            <span className="spacer" />
                            {u.completed ? (
                              <Button size="sm" onClick={() => navigate(`/t/${u.transferId}`)}>
                                Open
                              </Button>
                            ) : (
                              <Badge tone="neutral">Upload not finished</Badge>
                            )}
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="muted small">No uploads yet.</p>
                    )}
                  </div>
                </section>
              );
            })
          )}
        </div>

        <aside className="card sticky-side">
          <form className="card-body stack" onSubmit={(e) => void create(e)}>
            <div className="section-title">New file request</div>
            <label className="stack">
              <span className="strong small">Label of the files</span>
              <select className="input select" aria-label="Label" value={label} onChange={(e) => setLabel(e.target.value as Label)}>
                {LABELS.map((l) => (
                  <option key={l} value={l}>
                    {LABEL_INFO[l].title}
                  </option>
                ))}
              </select>
              <span className="muted tiny">
                {LABEL_INFO[label].blurb} Uploads keep up to {LABEL_RULES[label].maxOpensMax} open
                {LABEL_RULES[label].maxOpensMax === 1 ? '' : 's'}.
              </span>
            </label>
            <label className="stack">
              <span className="strong small">Link stays open for</span>
              <select className="input select" aria-label="Link expiry" value={hours} onChange={(e) => setHours(Number(e.target.value))}>
                {choices.map((h) => (
                  <option key={h} value={h}>
                    {formatHours(h)}
                  </option>
                ))}
              </select>
            </label>
            <label className="stack">
              <span className="strong small">Uploads allowed</span>
              <input
                className="input"
                type="number"
                min={1}
                max={SIZES.MAX_REQUEST_UPLOADS}
                aria-label="Uploads allowed"
                value={maxUploads}
                onChange={(e) => setMaxUploads(Math.min(SIZES.MAX_REQUEST_UPLOADS, Math.max(1, Number(e.target.value) || 1)))}
              />
            </label>
            {createError ? <Banner tone="danger" title={createError} /> : null}
            <Button type="submit" variant="primary" block busy={creating}>
              <IconPlus /> Make link
            </Button>
            {fresh ? (
              <Banner tone="accent" title="Link ready">
                <div className="stack">
                  <span className="small">Send it by e-mail or chat. Anyone with it can upload after proving an e-mail address.</span>
                  <div className="link-box request-link">
                    <span>{linkFor(keys, fresh)}</span>
                    <CopyButton text={linkFor(keys, fresh)} label="Copy link" />
                  </div>
                </div>
              </Banner>
            ) : null}
            <More label="How it stays private">
              <p className="muted small">
                The part after # is made from your keys. It never reaches the server. The uploader&apos;s browser checks your key against it, encrypts the file
                to you only and tags it with it. A file the server made up fails that check when you open it.
              </p>
            </More>
          </form>
        </aside>
      </div>

      <Dialog
        open={closing !== null}
        tone="danger"
        title="Close this file request?"
        onClose={() => setClosing(null)}
        footer={
          <>
            <Button onClick={() => setClosing(null)}>Keep open</Button>
            <Button variant="danger" busy={closeBusy} onClick={() => void close()}>
              Close link
            </Button>
          </>
        }
      >
        <p>Nobody can upload through it any more. Files already uploaded stay in your inbox.</p>
      </Dialog>
    </>
  );
}
