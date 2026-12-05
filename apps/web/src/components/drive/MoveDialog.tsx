import { useCallback, useEffect, useState } from 'react';
import { sortItems, DEFAULT_SORT } from '../../lib/drive';
import { driveErrorMessage, listDirs, type DriveItem } from '../../lib/storage';
import { useApp } from '../../lib/context';
import { IconChevronRight, IconFolder, IconFolderMove } from '../Icons';
import { Banner, Button, Dialog, Loading } from '../ui';
import { Breadcrumbs } from './Breadcrumbs';

export function MoveDialog({
  items,
  fromDirId,
  onClose,
  onMove,
}: {
  items: readonly DriveItem[] | null;
  fromDirId: string | null | undefined;
  onClose: () => void;
  onMove: (targetId: string | null) => Promise<string | null>;
}) {
  const { keys } = useApp();
  const open = items !== null;
  const [dirId, setDirId] = useState<string | null>(fromDirId ?? null);
  const [parents, setParents] = useState<DriveItem[]>([]);
  const [dirs, setDirs] = useState<DriveItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setDirId(fromDirId ?? null);
      setError(null);
      setBusy(false);
    }
  }, [open, fromDirId]);

  const load = useCallback(async () => {
    setDirs(null);
    try {
      const r = await listDirs(keys, dirId);
      setParents(r.parents);
      setDirs(sortItems(r.children, DEFAULT_SORT));
    } catch (e) {
      setDirs([]);
      setError(driveErrorMessage(e, 'Loading folders'));
    }
  }, [keys, dirId]);

  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  const moving = new Set(items?.map((i) => i.id) ?? []);
  const blocked = dirId !== null && moving.has(dirId);
  const same = fromDirId !== undefined && dirId === fromDirId;

  const submit = async () => {
    setBusy(true);
    setError(null);
    const failure = await onMove(dirId);
    setBusy(false);
    if (failure) setError(failure);
  };

  const count = items?.length ?? 0;

  return (
    <Dialog
      open={open}
      onClose={() => !busy && onClose()}
      title={`Move ${count === 1 ? 'one item' : `${count} items`}`}
      icon={<IconFolderMove />}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" busy={busy} disabled={same || blocked} onClick={() => void submit()}>
            <IconFolderMove /> Move here
          </Button>
        </>
      }
    >
      <Breadcrumbs parents={parents} dirId={dirId} onOpen={setDirId} />
      <div className="results picker">
        {dirs === null ? (
          <Loading text="Loading folders…" />
        ) : dirs.length === 0 ? (
          <p className="muted small card-pad">No folders here.</p>
        ) : (
          dirs.map((d) => (
            <button key={d.id} type="button" className="result" disabled={moving.has(d.id) || !d.key} onClick={() => setDirId(d.id)}>
              <IconFolder />
              <span className="ellipsis">{d.key ? d.name : 'Unreadable folder'}</span>
              <span className="spacer" />
              {moving.has(d.id) ? <span className="muted tiny">being moved</span> : <IconChevronRight />}
            </button>
          ))
        )}
      </div>
      {same ? <p className="muted small">Choose a different folder than the one the items are in now.</p> : null}
      {error ? <Banner tone="danger" title={error} /> : null}
    </Dialog>
  );
}
