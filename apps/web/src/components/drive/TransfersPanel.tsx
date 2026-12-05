import type { ReactNode } from 'react';
import { formatBytes } from '../../lib/format';
import { useQueue, type DownloadQueue, type DownloadTask, type UploadQueue, type UploadTask } from '../../lib/storage';
import { IconCheck, IconDownload, IconRefresh, IconUpload, IconX } from '../Icons';
import { Badge, Button, type Tone } from '../ui';

const UPLOAD_STATE: Record<UploadTask['state'], { text: string; tone: Tone }> = {
  waiting: { text: 'Waiting', tone: 'neutral' },
  preparing: { text: 'Encrypting', tone: 'info' },
  uploading: { text: 'Uploading', tone: 'info' },
  verifying: { text: 'Confirming', tone: 'info' },
  done: { text: 'Uploaded', tone: 'ok' },
  failed: { text: 'Failed', tone: 'danger' },
  cancelled: { text: 'Cancelled', tone: 'neutral' },
};

const DOWNLOAD_STATE: Record<DownloadTask['state'], { text: string; tone: Tone }> = {
  waiting: { text: 'Waiting', tone: 'neutral' },
  downloading: { text: 'Downloading', tone: 'info' },
  done: { text: 'Saved', tone: 'ok' },
  failed: { text: 'Failed', tone: 'danger' },
  cancelled: { text: 'Cancelled', tone: 'neutral' },
};

function uploadFraction(t: UploadTask): number {
  if (t.state === 'done') return 1;
  return t.chunks > 0 ? t.stored / t.chunks : 0;
}

function downloadFraction(t: DownloadTask): number {
  if (t.state === 'done') return 1;
  return t.size > 0 ? t.received / t.size : 0;
}

function Row({
  icon,
  name,
  detail,
  fraction,
  state,
  error,
  actions,
}: {
  icon: ReactNode;
  name: string;
  detail: string;
  fraction: number;
  state: { text: string; tone: Tone };
  error: string | null;
  actions: ReactNode;
}) {
  return (
    <div className="transfer-row">
      <div className="file-icon">{icon}</div>
      <div className="transfer-main">
        <div className="row">
          <span className="strong ellipsis">{name}</span>
          <Badge tone={state.tone}>{state.text}</Badge>
        </div>
        <progress className="bar mt-8" max={1} value={Math.min(Math.max(fraction, 0), 1)} aria-label={`${Math.round(fraction * 100)}%`} />
        <div className={`tiny mt-4 ${error ? '' : 'muted'}`}>{error ?? detail}</div>
      </div>
      <div className="row">{actions}</div>
    </div>
  );
}

export function TransfersPanel({ uploads, downloads }: { uploads: UploadQueue; downloads: DownloadQueue }) {
  const up = useQueue(uploads);
  const down = useQueue(downloads);
  if (up.length === 0 && down.length === 0) return null;

  const active = up.filter((t) => t.state !== 'done' && t.state !== 'failed' && t.state !== 'cancelled').length + down.filter((t) => t.state === 'waiting' || t.state === 'downloading').length;
  const finished = up.some((t) => t.state === 'done' || t.state === 'cancelled') || down.some((t) => t.state === 'done' || t.state === 'cancelled');

  return (
    <section className="card mt-24" aria-label="Transfers">
      <div className="card-head">
        <h3>Transfers</h3>
        <div className="row">
          <span className="muted small">{active > 0 ? `${active} in progress` : 'Nothing in progress'}</span>
          {finished ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                uploads.clearFinished();
                downloads.clearFinished();
              }}
            >
              <IconCheck /> Clear finished
            </Button>
          ) : null}
        </div>
      </div>
      <div>
        {up.map((t) => (
          <Row
            key={t.id}
            icon={<IconUpload />}
            name={t.name}
            detail={`${formatBytes(t.size)} · ${t.state === 'done' ? 'encrypted and stored' : `${t.stored} of ${t.chunks} chunks stored`}`}
            fraction={uploadFraction(t)}
            state={UPLOAD_STATE[t.state]}
            error={t.error}
            actions={
              <>
                {t.state === 'failed' ? (
                  <Button size="sm" variant="secondary" onClick={() => uploads.retry(t.id)}>
                    <IconRefresh /> Resume
                  </Button>
                ) : null}
                {t.state !== 'done' && t.state !== 'cancelled' ? (
                  <Button size="sm" variant="ghost" onClick={() => void uploads.cancel(t.id)} title={t.state === 'failed' ? 'Discard this upload' : 'Cancel this upload'}>
                    <IconX /> {t.state === 'failed' ? 'Discard' : 'Cancel'}
                  </Button>
                ) : null}
              </>
            }
          />
        ))}
        {down.map((t) => (
          <Row
            key={t.id}
            icon={<IconDownload />}
            name={t.name}
            detail={`${formatBytes(t.received)} of ${formatBytes(t.size)} decrypted`}
            fraction={downloadFraction(t)}
            state={DOWNLOAD_STATE[t.state]}
            error={t.error}
            actions={
              <>
                {t.state === 'failed' ? (
                  <Button size="sm" variant="secondary" onClick={() => downloads.retry(t.id)}>
                    <IconRefresh /> Retry
                  </Button>
                ) : null}
                {t.state === 'waiting' || t.state === 'downloading' || t.state === 'failed' ? (
                  <Button size="sm" variant="ghost" onClick={() => downloads.cancel(t.id)}>
                    <IconX /> Cancel
                  </Button>
                ) : null}
              </>
            }
          />
        ))}
      </div>
    </section>
  );
}
