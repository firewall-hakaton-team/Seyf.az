import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import type { StorageStatsResponse } from '@seyf/contracts';
import { Breadcrumbs } from '../components/drive/Breadcrumbs';
import { FileTable } from '../components/drive/FileTable';
import { MoveDialog } from '../components/drive/MoveDialog';
import { NameDialog } from '../components/drive/NameDialog';
import { TransfersPanel } from '../components/drive/TransfersPanel';
import { IconDevice, IconDownload, IconEye, IconFolder, IconFolderMove, IconFolderPlus, IconPencil, IconRefresh, IconSearch, IconTrash, IconUpload, IconX } from '../components/Icons';
import { ServerEye, b64Preview } from '../components/ServerEye';
import { formatDateTime } from '../lib/format';
import { Banner, Button, Dialog, Empty, Link, Loading, PageHead } from '../components/ui';
import { useApp } from '../lib/context';
import { DEFAULT_SORT, drivePath, isDir, mimeLabel, selectRange, sortItems, toggleSort, type DriveSort, type SortKey } from '../lib/drive';
import { formatBytes } from '../lib/format';
import { navigate } from '../lib/router';
import {
  createDir,
  deleteItems,
  downloadSource,
  driveErrorMessage,
  driveTransfers,
  isFinished,
  listDir,
  moveItems,
  renameItem,
  searchDrive,
  storageStats,
  useQueue,
  type DriveItem,
  type UploadSource,
} from '../lib/storage';

const SORT_KEY = 'seyf-drive-sort';
const SORT_KEYS: readonly SortKey[] = ['name', 'size', 'mime', 'modified'];

function loadSort(): DriveSort {
  try {
    const [key, order] = (localStorage.getItem(SORT_KEY) ?? '').split('|');
    if (SORT_KEYS.includes(key as SortKey) && (order === 'asc' || order === 'desc')) return { key: key as SortKey, order };
  } catch {
    return DEFAULT_SORT;
  }
  return DEFAULT_SORT;
}

function saveSort(s: DriveSort): void {
  try {
    localStorage.setItem(SORT_KEY, `${s.key}|${s.order}`);
  } catch {
    return;
  }
}

function commonParent(items: readonly DriveItem[]): string | null | undefined {
  const first = items[0];
  if (!first) return undefined;
  return items.every((i) => i.fileId === first.fileId) ? first.fileId : undefined;
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

interface Listing {
  dirId: string | null;
  parents: DriveItem[];
  children: DriveItem[];
}

interface SearchState {
  query: string;
  items: DriveItem[];
  sorted: boolean;
}

type Notice = { tone: 'ok' | 'warn' | 'danger'; text: string };

export function DrivePage({ dirId }: { dirId: string | null }) {
  const { keys } = useApp();
  const transfers = useMemo(() => driveTransfers(keys), [keys]);
  const uploads = useQueue(transfers.uploads);

  const [listing, setListing] = useState<Listing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stats, setStats] = useState<StorageStatsResponse | null>(null);
  const [sort, setSort] = useState<DriveSort>(loadSort);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [anchor, setAnchor] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState<SearchState | null>(null);
  const [searching, setSearching] = useState(false);
  const [highlight, setHighlight] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [creating, setCreating] = useState(false);
  const [renaming, setRenaming] = useState<DriveItem | null>(null);
  const [moving, setMoving] = useState<DriveItem[] | null>(null);
  const [removing, setRemoving] = useState<DriveItem[] | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const [inspecting, setInspecting] = useState<DriveItem | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const loadSeq = useRef(0);

  const load = useCallback(async () => {
    const n = ++loadSeq.current;
    setError(null);
    try {
      const r = await listDir(keys, dirId);
      if (n === loadSeq.current) setListing({ dirId, ...r });
    } catch (e) {
      if (n === loadSeq.current) setError(driveErrorMessage(e, 'Loading this folder'));
    }
  }, [keys, dirId]);

  const loadStats = useCallback(() => {
    storageStats().then(setStats, () => undefined);
  }, []);

  const refresh = useCallback(() => {
    void load();
    loadStats();
  }, [load, loadStats]);

  useEffect(() => {
    setSelected(new Set());
    setAnchor(null);
    setSearch(null);
    setQuery('');
    void load();
  }, [load]);

  useEffect(loadStats, [loadStats]);

  useEffect(() => {
    let timer = 0;
    const off = transfers.uploads.onTreeChange(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(refresh, 300);
    });
    return () => {
      off();
      window.clearTimeout(timer);
    };
  }, [transfers, refresh]);

  const current = listing?.dirId === dirId ? listing : null;

  useEffect(() => {
    if (!highlight || !current) return;
    document.getElementById(`drive-${highlight}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    const t = window.setTimeout(() => setHighlight(null), 5000);
    return () => window.clearTimeout(t);
  }, [highlight, current]);

  const visible = useMemo(() => {
    if (search) return search.sorted ? sortItems(search.items, sort) : search.items;
    return current ? sortItems(current.children, sort) : [];
  }, [search, current, sort]);

  const chosen = useMemo(() => visible.filter((i) => selected.has(i.id)), [visible, selected]);
  const single = chosen.length === 1 ? (chosen[0] as DriveItem) : null;
  const downloadable = chosen.filter((i) => !isDir(i) && isFinished(i) && i.key);
  const dialogOpen = creating || renaming !== null || moving !== null || removing !== null;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (dialogOpen) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && visible.length > 0) {
        e.preventDefault();
        setSelected(new Set(visible.map((i) => i.id)));
      } else if (e.key === 'Delete' && chosen.length > 0) {
        e.preventDefault();
        setDeleteError(null);
        setRemoving(chosen);
      } else if (e.key === 'Escape' && chosen.length > 0) {
        setSelected(new Set());
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dialogOpen, visible, chosen]);

  const onSort = (k: SortKey) => {
    const next = toggleSort(sort, k);
    setSort(next);
    saveSort(next);
    if (search) setSearch({ ...search, sorted: true });
  };

  const onSelect = (id: string, checked: boolean, range: boolean) => {
    if (checked && range) {
      setSelected(selectRange(visible.map((i) => i.id), selected, anchor, id));
    } else {
      const next = new Set(selected);
      if (checked) next.add(id);
      else next.delete(id);
      setSelected(next);
    }
    setAnchor(id);
  };

  const openDir = (id: string | null) => {
    setNotice(null);
    if (id === dirId && search) {
      setSearch(null);
      setQuery('');
      return;
    }
    navigate(drivePath(id));
  };

  const locate = (item: DriveItem) => {
    setHighlight(item.id);
    setSearch(null);
    setQuery('');
    if (item.fileId !== dirId) navigate(drivePath(item.fileId));
  };

  const upload = (files: readonly File[]) => {
    if (files.length === 0) return;
    setNotice(null);
    const sources: UploadSource[] = files.map((f) => ({ blob: f, name: f.name, size: f.size, type: f.type, lastModified: f.lastModified, dirId }));
    try {
      transfers.uploads.add(sources);
    } catch (e) {
      setNotice({ tone: 'danger', text: driveErrorMessage(e, 'Starting the upload') });
    }
  };

  const download = (items: readonly DriveItem[]) => {
    setNotice(null);
    for (const item of items) {
      try {
        transfers.downloads.add(downloadSource(item));
      } catch (e) {
        setNotice({ tone: 'danger', text: driveErrorMessage(e, 'Downloading') });
      }
    }
  };

  const runSearch = async () => {
    const q = query.trim();
    if (!q) {
      setSearch(null);
      return;
    }
    setSearching(true);
    setNotice(null);
    try {
      const items = await searchDrive(keys, q);
      setSearch({ query: q, items, sorted: false });
      setSelected(new Set());
      setAnchor(null);
    } catch (e) {
      setNotice({ tone: 'danger', text: driveErrorMessage(e, 'Searching') });
    } finally {
      setSearching(false);
    }
  };

  const clearSearch = () => {
    setSearch(null);
    setQuery('');
    setSelected(new Set());
  };

  const doCreate = async (name: string) => {
    try {
      const dir = await createDir(keys, name, dirId);
      setCreating(false);
      setHighlight(dir.id);
      refresh();
      return null;
    } catch (e) {
      return driveErrorMessage(e, 'Creating the folder');
    }
  };

  const doRename = async (name: string) => {
    if (!renaming) return null;
    try {
      const renamed = await renameItem(keys, renaming, name);
      setRenaming(null);
      if (search) setSearch({ ...search, items: search.items.map((i) => (i.id === renamed.id ? renamed : i)) });
      refresh();
      return null;
    } catch (e) {
      return driveErrorMessage(e, 'Renaming');
    }
  };

  const doMove = async (targetId: string | null) => {
    if (!moving) return null;
    try {
      const moved = await moveItems(moving, targetId);
      setMoving(null);
      setSelected(new Set());
      setSearch(null);
      setQuery('');
      setNotice({ tone: 'ok', text: `Moved ${plural(moved, 'item', 'items')}.` });
      if (targetId === dirId) refresh();
      else navigate(drivePath(targetId));
      loadStats();
      return null;
    } catch (e) {
      return driveErrorMessage(e, 'Moving');
    }
  };

  const doDelete = async () => {
    if (!removing) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      const ids = removing.map((i) => i.id);
      const count = await deleteItems(ids);
      const gone = new Set(ids);
      for (const t of uploads) if (t.fileId && gone.has(t.fileId)) void transfers.uploads.cancel(t.id);
      setRemoving(null);
      setSelected(new Set());
      if (search) setSearch({ ...search, items: search.items.filter((i) => !gone.has(i.id)) });
      setNotice({ tone: 'ok', text: `Deleted ${plural(count, 'item', 'items')}.` });
      refresh();
    } catch (e) {
      setDeleteError(driveErrorMessage(e, 'Deleting'));
    } finally {
      setDeleting(false);
    }
  };

  const onDrop = (e: DragEvent<HTMLElement>) => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    setOver(false);
    const items = [...e.dataTransfer.items];
    const files: File[] = [];
    let folders = 0;
    items.forEach((it) => {
      if (it.kind !== 'file') return;
      if (it.webkitGetAsEntry()?.isDirectory) {
        folders++;
        return;
      }
      const f = it.getAsFile();
      if (f) files.push(f);
    });
    upload(files);
    if (folders > 0) setNotice({ tone: 'warn', text: 'Folders cannot be dropped here. Create the folder, open it and drop the files inside.' });
  };

  const unreadable = (current?.children ?? []).filter((i) => !i.key).length;
  const files = stats ? stats.stats.filter((s) => s.mime !== 'dir').reduce((n, s) => n + s.count, 0) : 0;
  const top = stats ? [...stats.stats].filter((s) => s.mime !== 'dir').sort((a, b) => b.size - a.size)[0] : undefined;
  const quotaFrac = stats && stats.quota > 0 ? Math.min(stats.usedSpace / stats.quota, 1) : 0;
  const removingDirs = removing?.filter(isDir).length ?? 0;

  return (
    <>
      <PageHead
        title="My files"
        sub="Only you can open these files. They are encrypted in this browser before upload."
        actions={
          <>
            <Button variant="ghost" size="sm" onClick={refresh}>
              <IconRefresh /> Refresh
            </Button>
            <Button size="sm" onClick={() => setCreating(true)}>
              <IconFolderPlus /> New folder
            </Button>
            <Button size="sm" onClick={() => fileInput.current?.click()}>
              <IconUpload /> Upload files
            </Button>
          </>
        }
      />
      <input
        ref={fileInput}
        type="file"
        multiple
        className="sr-only"
        tabIndex={-1}
        aria-label="Choose files to upload"
        onChange={(e) => {
          upload(e.target.files ? [...e.target.files] : []);
          e.target.value = '';
        }}
      />

      {stats ? (
        <div className="usage">
          <span className="small">
            <span className="strong">{formatBytes(stats.usedSpace)}</span>
            {stats.quota > 0 ? ` of ${formatBytes(stats.quota)} used, ` : ' used, '}{plural(files, 'file', 'files')}
            {top ? <span className="muted gap-l">Most space: {mimeLabel(top.mime)}</span> : null}
          </span>
          {stats.quota > 0 ? <progress className="bar" max={1} value={quotaFrac} aria-label={`${Math.round(quotaFrac * 100)}% of quota used`} /> : null}
        </div>
      ) : null}

      <WindowsHint />

      {notice ? <Banner tone={notice.tone} title={notice.text} /> : null}
      {unreadable > 0 && !search ? (
        <Banner tone="warn" title={`${plural(unreadable, 'item', 'items')} in this folder could not be decrypted with your keys.`} />
      ) : null}

      <section
        className={`card drive ${over ? 'over' : ''} ${notice || unreadable ? 'mt-16' : ''}`}
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes('Files')) return;
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
        }}
        onDrop={onDrop}
      >
        <div className="card-head">
          <Breadcrumbs parents={current?.parents ?? []} dirId={dirId} onOpen={openDir} />
          <form
            className="input-icon drive-search"
            role="search"
            onSubmit={(e) => {
              e.preventDefault();
              void runSearch();
            }}
          >
            <IconSearch />
            <input className="input" type="search" placeholder="Search all files" aria-label="Search all files" value={query} onChange={(e) => setQuery(e.target.value)} />
          </form>
        </div>

        {search ? (
          <div className="drive-bar">
            <span className="small">
              {plural(search.items.length, 'result', 'results')} for <b>“{search.query}”</b> in all folders
            </span>
            <span className="spacer" />
            <Button size="sm" variant="ghost" onClick={clearSearch}>
              <IconX /> Clear search
            </Button>
          </div>
        ) : null}

        {chosen.length > 0 ? (
          <div className="drive-bar" role="toolbar" aria-label="Selected items">
            <span className="small strong">{chosen.length} selected</span>
            {downloadable.length > 0 ? (
              <Button size="sm" onClick={() => download(downloadable)}>
                <IconDownload /> Download
              </Button>
            ) : null}
            <Button size="sm" onClick={() => setMoving(chosen)}>
              <IconFolderMove /> Move
            </Button>
            {single?.key ? (
              <Button size="sm" onClick={() => setRenaming(single)}>
                <IconPencil /> Rename
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="danger"
              onClick={() => {
                setDeleteError(null);
                setRemoving(chosen);
              }}
            >
              <IconTrash /> Delete
            </Button>
            <span className="spacer" />
            <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
              Clear selection
            </Button>
          </div>
        ) : null}

        {searching ? (
          <Loading text="Searching…" />
        ) : !search && !current ? (
          error ? (
            <Empty icon={<IconFolder />} title="This folder could not be loaded" action={<Button onClick={() => void load()}>Try again</Button>}>
              {error}
            </Empty>
          ) : (
            <Loading />
          )
        ) : visible.length === 0 ? (
          search ? (
            <Empty icon={<IconSearch />} title={`Nothing matches “${search.query}”`}>
              Search looks at whole words in file and folder names.
            </Empty>
          ) : (
            <Empty
              icon={<IconFolder />}
              title="This folder is empty"
              action={
                <Button onClick={() => fileInput.current?.click()}>
                  <IconUpload /> Upload files
                </Button>
              }
            >
              Drop files here, or upload them.
            </Empty>
          )
        ) : (
          <>
            {error ? <Banner tone="danger" title={error} /> : null}
            <FileTable
              items={visible}
              sort={sort}
              onSort={onSort}
              selected={selected}
              onSelect={onSelect}
              onSelectAll={(checked) => setSelected(checked ? new Set(visible.map((i) => i.id)) : new Set())}
              onOpen={(item) => openDir(item.id)}
              onLocate={search ? locate : undefined}
              onDownload={(item) => download([item])}
              onRename={setRenaming}
              onMove={(item) => setMoving([item])}
              onInspect={setInspecting}
              onDelete={(item) => {
                setDeleteError(null);
                setRemoving([item]);
              }}
              uploads={uploads}
              highlight={highlight}
            />
          </>
        )}
      </section>

      <TransfersPanel uploads={transfers.uploads} downloads={transfers.downloads} />

      <NameDialog
        open={creating}
        title="New folder"
        icon={<IconFolderPlus />}
        label="Folder name"
        initial=""
        submitLabel="Create folder"
        onClose={() => setCreating(false)}
        onSubmit={doCreate}
      />
      <NameDialog
        open={renaming !== null}
        title={renaming && isDir(renaming) ? 'Rename folder' : 'Rename file'}
        icon={<IconPencil />}
        label="New name"
        initial={renaming?.name ?? ''}
        submitLabel="Rename"
        onClose={() => setRenaming(null)}
        onSubmit={doRename}
      />
      <Dialog
        open={inspecting !== null}
        onClose={() => setInspecting(null)}
        title="Server's eye"
        icon={<IconEye />}
        footer={<Button onClick={() => setInspecting(null)}>Close</Button>}
      >
        {inspecting ? (
          <ServerEye
            server={[
              { label: 'Item id', value: inspecting.id, mono: true, why: 'A random number; it names nothing.' },
              { label: 'Encrypted name', value: b64Preview(inspecting.encryptedName), mono: true, why: 'Encrypted with this file’s key.' },
              { label: 'Name hash', value: inspecting.nameHash.length > 32 ? `${inspecting.nameHash.slice(0, 32)}…` : inspecting.nameHash, mono: true, why: 'Keyed hash for "same name in this folder" checks; the key never leaves your browser.' },
              { label: 'Sealed file key', value: b64Preview(inspecting.encryptedKey), mono: true, why: 'Sealed to your X25519 key; only your private key opens it.' },
              { label: 'Type', value: inspecting.mime, why: 'Visible to the server: the drive keeps the declared type in the clear (known limitation).' },
              { label: 'Size and chunks', value: inspecting.size === null ? '—' : `${inspecting.size} bytes · ${inspecting.chunks ?? 0} chunk(s)`, why: 'The file’s real size is visible to the server; nothing about what it says.' },
              { label: 'Format and dates', value: `${inspecting.cipher} · created ${formatDateTime(inspecting.createdAt)}`, why: 'Needed to store and list the item.' },
            ]}
            local={[
              { label: 'Name', value: inspecting.name || '(cannot decrypt with your keys)', why: 'Decrypted from the encrypted name above.' },
              { label: 'File key', value: inspecting.key ? 'opened in memory' : 'not opened', why: 'Opened from the sealed key with your private key; never sent back.' },
              { label: 'Content', value: 'Decrypted only when you download', why: 'Each chunk is decrypted in this browser.' },
            ]}
          />
        ) : null}
      </Dialog>
      <MoveDialog items={moving} fromDirId={moving ? (search ? commonParent(moving) : dirId) : undefined} onClose={() => setMoving(null)} onMove={doMove} />
      <Dialog
        open={removing !== null}
        onClose={() => !deleting && setRemoving(null)}
        tone="danger"
        icon={<IconTrash />}
        title={removing?.length === 1 ? `Delete “${(removing[0] as DriveItem).key ? (removing[0] as DriveItem).name : 'this item'}”?` : `Delete ${removing?.length ?? 0} items?`}
        footer={
          <>
            <Button variant="ghost" onClick={() => setRemoving(null)} disabled={deleting}>
              Cancel
            </Button>
            <Button variant="danger" busy={deleting} onClick={() => void doDelete()}>
              Delete
            </Button>
          </>
        }
      >
        <p>The encrypted data is removed from the server. This cannot be undone.</p>
        {removingDirs > 0 ? <p className="small">Folders are deleted together with everything inside them.</p> : null}
        {deleteError ? <Banner tone="danger" title={deleteError} /> : null}
      </Dialog>
    </>
  );
}

const HINT_KEY = 'seyf-hint-windows'; // a dismissed hint, nothing else

/** One-time hint: the Windows app shows these files as a drive. Dismissed for good on this browser. */
function WindowsHint() {
  const [shown, setShown] = useState(() => {
    try {
      return localStorage.getItem(HINT_KEY) !== 'dismissed';
    } catch {
      return false;
    }
  });
  if (!shown) return null;
  const dismiss = () => {
    setShown(false);
    try {
      localStorage.setItem(HINT_KEY, 'dismissed');
    } catch {
      /* preference only */
    }
  };
  return (
    <div className="hint" role="note">
      <IconDevice />
      <p className="small">
        On Windows, Seyf can show these files as drive S: in File Explorer. <Link to="/settings/devices">Get the Windows app</Link>
      </p>
      <button type="button" className="icon-btn sm" aria-label="Dismiss" onClick={dismiss}>
        <IconX />
      </button>
    </div>
  );
}
