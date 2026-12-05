/** Explorer: one desktop-style window over My files, Shared with me and Shared by me, with a Status column. */
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import type { InboxItem, SentItem } from '@seyf/contracts';
import { NameDialog } from '../components/drive/NameDialog';
import {
  IconArrowLeft,
  IconChevronDown,
  IconChevronRight,
  IconChevronUp,
  IconDownload,
  IconDrive,
  IconFile,
  IconFileLock,
  IconFolder,
  IconFolderPlus,
  IconInbox,
  IconInfo,
  IconOutbox,
  IconRefresh,
  IconSearch,
  IconSend,
  IconTrash,
  IconUpload,
} from '../components/Icons';
import { SeyfLogo, StatusIcon } from '../components/StatusIcon';
import { Banner, Button, Dialog } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { useApp } from '../lib/context';
import { isDir, mimeLabel, toggleSort, type DriveSort } from '../lib/drive';
import { formatBytes, formatDateTime } from '../lib/format';
import { LABEL_INFO } from '../lib/labels';
import { navigate } from '../lib/router';
import { driveStatus, inboxStatus, sentStatus, STATUS_INFO, SEYF_STATUSES, type StatusView } from '../lib/status';
import {
  createDir,
  deleteItems,
  downloadSource,
  driveErrorMessage,
  driveTransfers,
  isFinished,
  listDir,
  useQueue,
  type DriveItem,
  type UploadSource,
} from '../lib/storage';

type Section = 'drive' | 'inbox' | 'sent';
interface Place {
  section: Section;
  dirId: string | null;
}

const SECTION_NAME: Record<Section, string> = { drive: 'My files', inbox: 'Shared with me', sent: 'Shared by me' };

type Row =
  | { kind: 'drive'; id: string; name: string; folder: boolean; modified: string; type: string; size: number | null; view: StatusView | null; item: DriveItem }
  | { kind: 'inbox'; id: string; name: string; folder: false; modified: string; type: string; size: null; view: StatusView; item: InboxItem }
  | { kind: 'sent'; id: string; name: string; folder: false; modified: string; type: string; size: null; view: StatusView; item: SentItem };

type SortKey = DriveSort['key'] | 'status';
interface Sort {
  key: SortKey;
  order: 'asc' | 'desc';
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const STATUS_ORDER = new Map(SEYF_STATUSES.map((s, i) => [s, i]));

function sortRows(rows: readonly Row[], sort: Sort): Row[] {
  const cmp = (a: Row, b: Row): number => {
    switch (sort.key) {
      case 'size':
        return (a.size ?? -1) - (b.size ?? -1);
      case 'mime':
        return collator.compare(a.type, b.type);
      case 'modified':
        return (Date.parse(a.modified) || 0) - (Date.parse(b.modified) || 0);
      case 'status':
        return (STATUS_ORDER.get(a.view?.status ?? 'stored') ?? 0) - (STATUS_ORDER.get(b.view?.status ?? 'stored') ?? 0);
      case 'name':
        return collator.compare(a.name, b.name);
    }
  };
  const dir = sort.order === 'asc' ? 1 : -1;
  const by = (a: Row, b: Row) => dir * (cmp(a, b) || collator.compare(a.name, b.name)) || (a.id < b.id ? -1 : 1);
  // Folders first, like Explorer.
  return [...rows.filter((r) => r.folder).sort(by), ...rows.filter((r) => !r.folder).sort(by)];
}

function personName(name: string, email: string): string {
  return name.trim() || email;
}

function useNowTick(ms = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(t);
  }, [ms]);
  return now;
}

export function ExplorerPage() {
  const { keys } = useApp();
  const transfers = useMemo(() => driveTransfers(keys), [keys]);
  const uploads = useQueue(transfers.uploads);
  const now = useNowTick();

  // Navigation history, like Explorer's back and forward buttons.
  const [history, setHistory] = useState<{ stack: Place[]; at: number }>({ stack: [{ section: 'drive', dirId: null }], at: 0 });
  const place = history.stack[history.at] as Place;
  const go = useCallback((p: Place) => {
    setHistory((h) => {
      const cur = h.stack[h.at] as Place;
      if (cur.section === p.section && cur.dirId === p.dirId) return h;
      const stack = [...h.stack.slice(0, h.at + 1), p];
      return { stack, at: stack.length - 1 };
    });
  }, []);

  const [driveRows, setDrive] = useState<{ parents: DriveItem[]; children: DriveItem[] } | null>(null);
  const [inbox, setInbox] = useState<InboxItem[] | null>(null);
  const [sent, setSent] = useState<SentItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<Sort>({ key: 'name', order: 'asc' });
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [anchor, setAnchor] = useState<string | null>(null);
  const [details, setDetails] = useState(true);
  const [legend, setLegend] = useState(false);
  const [newMenu, setNewMenu] = useState(false);
  const [creating, setCreating] = useState(false);
  const [removing, setRemoving] = useState<DriveItem[] | null>(null);
  const [deleting, setDeleting] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const loadSeq = useRef(0);

  const load = useCallback(async () => {
    const n = ++loadSeq.current;
    setError(null);
    setLoading(true);
    try {
      if (place.section === 'drive') {
        const r = await listDir(keys, place.dirId);
        if (n === loadSeq.current) setDrive(r);
      } else if (place.section === 'inbox') {
        const r = await api.inbox();
        if (n === loadSeq.current) setInbox(r);
      } else {
        const r = await api.sent();
        if (n === loadSeq.current) setSent(r);
      }
    } catch (e) {
      if (n !== loadSeq.current) return;
      if (place.section === 'drive') setError(driveErrorMessage(e, 'Loading this folder'));
      else setError(e instanceof ApiError ? `This list could not be loaded (${e.code}).` : 'This list could not be loaded.');
    } finally {
      if (n === loadSeq.current) setLoading(false);
    }
  }, [keys, place.section, place.dirId]);

  useEffect(() => {
    setSelected(new Set());
    setAnchor(null);
    setQuery('');
    void load();
  }, [load]);

  // Uploads change the tree: refresh My files when one finishes.
  useEffect(() => {
    let timer = 0;
    const off = transfers.uploads.onTreeChange(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (place.section === 'drive') void load();
      }, 300);
    });
    return () => {
      off();
      window.clearTimeout(timer);
    };
  }, [transfers, load, place.section]);

  const rows: Row[] = useMemo(() => {
    if (place.section === 'drive') {
      const byFile = new Map(uploads.filter((u) => u.fileId).map((u) => [u.fileId as string, u]));
      return (driveRows?.children ?? []).map((item): Row => {
        const folder = isDir(item);
        const readable = item.key !== null;
        return {
          kind: 'drive',
          id: item.id,
          name: readable ? item.name : folder ? 'Unreadable folder' : 'Unreadable file',
          folder,
          modified: item.fileModifiedAt,
          type: mimeLabel(item.mime),
          size: folder ? null : item.size,
          view: driveStatus(item, byFile.get(item.id), folder),
          item,
        };
      });
    }
    if (place.section === 'inbox') {
      return (inbox ?? []).map((item): Row => {
        const from = item.external ? item.external.email : personName(item.senderDisplayName, item.senderEmail);
        return {
          kind: 'inbox',
          id: item.transferId,
          name: `From ${from}`,
          folder: false,
          modified: item.createdAt,
          type: `${LABEL_INFO[item.label].title} transfer`,
          size: null,
          view: inboxStatus(item, now),
          item,
        };
      });
    }
    return (sent ?? []).map((item): Row => {
      const names = [
        ...item.recipients.map((r) => personName(r.displayName, r.email)),
        ...item.guests.map((g) => g.email),
      ];
      const to = names.length <= 2 ? names.join(', ') : `${names.slice(0, 2).join(', ')} +${names.length - 2}`;
      return {
        kind: 'sent',
        id: item.transferId,
        name: `To ${to || 'nobody'}`,
        folder: false,
        modified: item.createdAt,
        type: `${LABEL_INFO[item.label].title} transfer`,
        size: null,
        view: sentStatus(item, now),
        item,
      };
    });
  }, [place.section, driveRows, inbox, sent, uploads, now]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = q ? rows.filter((r) => r.name.toLowerCase().includes(q) || r.type.toLowerCase().includes(q)) : rows;
    return sortRows(filtered, sort);
  }, [rows, query, sort]);

  const selectedRows = shown.filter((r) => selected.has(r.id));
  const focus = selectedRows.length === 1 ? selectedRows[0] : undefined;
  const selectedDrive = selectedRows.filter((r): r is Extract<Row, { kind: 'drive' }> => r.kind === 'drive').map((r) => r.item);
  const downloadable = selectedDrive.filter((i) => !isDir(i) && isFinished(i) && i.key !== null);

  /* ---------------- actions ---------------- */

  const open = (r: Row) => {
    if (r.kind === 'drive') {
      if (r.folder) {
        if (r.item.key !== null) go({ section: 'drive', dirId: r.id });
      } else if (isFinished(r.item) && r.item.key !== null) {
        transfers.downloads.add(downloadSource(r.item));
      }
    } else if (r.kind === 'inbox') navigate(`/t/${r.id}`);
    else navigate('/sent');
  };

  const upload = (files: readonly File[]) => {
    if (files.length === 0 || place.section !== 'drive') return;
    const sources: UploadSource[] = files.map((f) => ({ blob: f, name: f.name, size: f.size, type: f.type, lastModified: f.lastModified, dirId: place.dirId }));
    try {
      transfers.uploads.add(sources);
    } catch (e) {
      setError(driveErrorMessage(e, 'Starting the upload'));
    }
  };

  const download = () => {
    for (const item of downloadable) {
      try {
        transfers.downloads.add(downloadSource(item));
      } catch (e) {
        setError(driveErrorMessage(e, 'Downloading'));
      }
    }
  };

  const confirmDelete = async () => {
    if (!removing) return;
    setDeleting(true);
    try {
      await deleteItems(removing.map((i) => i.id));
      setRemoving(null);
      setSelected(new Set());
      void load();
    } catch (e) {
      setError(driveErrorMessage(e, 'Deleting'));
      setRemoving(null);
    } finally {
      setDeleting(false);
    }
  };

  const onRowClick = (e: MouseEvent, r: Row) => {
    if (e.shiftKey && anchor) {
      const ids = shown.map((x) => x.id);
      const [a, b] = [ids.indexOf(anchor), ids.indexOf(r.id)];
      const [lo, hi] = a <= b ? [a, b] : [b, a];
      setSelected(new Set(ids.slice(Math.max(lo, 0), hi + 1)));
      return;
    }
    if (e.ctrlKey || e.metaKey) {
      const next = new Set(selected);
      if (next.has(r.id)) next.delete(r.id);
      else next.add(r.id);
      setSelected(next);
    } else setSelected(new Set([r.id]));
    setAnchor(r.id);
  };

  const onListKey = (e: KeyboardEvent) => {
    if (shown.length === 0) return;
    const idx = focus ? shown.findIndex((r) => r.id === focus.id) : -1;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = shown[Math.min(shown.length - 1, Math.max(0, idx + (e.key === 'ArrowDown' ? 1 : -1)))];
      if (next) {
        setSelected(new Set([next.id]));
        setAnchor(next.id);
        document.getElementById(`ex-${next.id}`)?.scrollIntoView({ block: 'nearest' });
      }
    } else if (e.key === 'Enter' && focus) {
      e.preventDefault();
      open(focus);
    } else if (e.key === 'Delete' && place.section === 'drive' && selectedDrive.length > 0) {
      e.preventDefault();
      setRemoving(selectedDrive);
    } else if (e.key === 'Backspace' && place.section === 'drive' && place.dirId) {
      e.preventDefault();
      goUp();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      setSelected(new Set(shown.map((r) => r.id)));
    }
  };

  const parents = place.section === 'drive' ? (driveRows?.parents ?? []) : [];
  const goUp = () => {
    if (place.section !== 'drive' || !place.dirId) return;
    const cur = parents.find((p) => p.id === place.dirId);
    go({ section: 'drive', dirId: cur?.fileId ?? null });
  };

  const onSort = (key: SortKey) => setSort((s) => (key === 'status' ? (s.key === 'status' ? { key, order: s.order === 'asc' ? 'desc' : 'asc' } : { key, order: 'asc' }) : (toggleSort({ key: s.key === 'status' ? 'name' : s.key, order: s.order }, key) as Sort)));

  const sortMark = (k: SortKey) => (sort.key === k ? sort.order === 'asc' ? <IconChevronUp /> : <IconChevronDown /> : null);
  const ariaSort = (k: SortKey) => (sort.key === k ? (sort.order === 'asc' ? 'ascending' : 'descending') : 'none');

  /* ---------------- render ---------------- */

  const crumbs: { label: string; place: Place }[] = [{ label: SECTION_NAME[place.section], place: { section: place.section, dirId: null } }];
  if (place.section === 'drive') {
    for (const p of parents) crumbs.push({ label: p.key !== null ? p.name : 'Unreadable folder', place: { section: 'drive', dirId: p.id } });
  }

  const navItem = (section: Section, icon: ReactNode) => (
    <button type="button" className={`ex-nav-item ${place.section === section ? 'current' : ''}`} aria-current={place.section === section ? 'page' : undefined} onClick={() => go({ section, dirId: null })}>
      {icon}
      <span>{SECTION_NAME[section]}</span>
    </button>
  );

  return (
    <div className="explorer" onDragOver={(e) => place.section === 'drive' && e.preventDefault()} onDrop={(e) => {
      if (place.section !== 'drive') return;
      e.preventDefault();
      upload([...e.dataTransfer.files]);
    }}>
      {/* address row */}
      <div className="ex-address">
        <div className="ex-nav-btns">
          <button type="button" className="ex-icon-btn" aria-label="Back" title="Back" disabled={history.at === 0} onClick={() => setHistory((h) => ({ ...h, at: h.at - 1 }))}>
            <IconArrowLeft />
          </button>
          <button type="button" className="ex-icon-btn flip" aria-label="Forward" title="Forward" disabled={history.at >= history.stack.length - 1} onClick={() => setHistory((h) => ({ ...h, at: h.at + 1 }))}>
            <IconArrowLeft />
          </button>
          <button type="button" className="ex-icon-btn" aria-label="Up" title="Up one level" disabled={place.section !== 'drive' || !place.dirId} onClick={goUp}>
            <IconChevronUp />
          </button>
          <button type="button" className="ex-icon-btn" aria-label="Refresh" title="Refresh" onClick={() => void load()}>
            <IconRefresh />
          </button>
        </div>
        <nav className="ex-crumbs" aria-label="Location">
          <SeyfLogo size={18} />
          {crumbs.map((c, i) => (
            <span key={`${c.place.section}-${c.place.dirId ?? 'root'}`} className="ex-crumb">
              <IconChevronRight />
              <button type="button" onClick={() => go(c.place)} aria-current={i === crumbs.length - 1 ? 'location' : undefined}>
                {c.label}
              </button>
            </span>
          ))}
        </nav>
        <label className="ex-search">
          <span className="sr-only">Search {SECTION_NAME[place.section]}</span>
          <input type="search" placeholder={`Search ${SECTION_NAME[place.section]}`} value={query} onChange={(e) => setQuery(e.target.value)} />
          <IconSearch />
        </label>
      </div>

      {/* command bar */}
      <div className="ex-commands" role="toolbar" aria-label="Commands">
        <div className="ex-menu">
          <button type="button" className="ex-cmd primary" aria-haspopup="menu" aria-expanded={newMenu} onClick={() => setNewMenu((v) => !v)}>
            <IconFolderPlus /> New <IconChevronDown />
          </button>
          {newMenu ? (
            <div className="ex-menu-list" role="menu" onMouseLeave={() => setNewMenu(false)}>
              <button type="button" role="menuitem" onClick={() => navigate('/send')}>
                <IconSend /> Secure transfer
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={place.section !== 'drive'}
                onClick={() => {
                  setNewMenu(false);
                  setCreating(true);
                }}
              >
                <IconFolder /> Folder
              </button>
            </div>
          ) : null}
        </div>
        <span className="ex-sep" />
        <button type="button" className="ex-cmd" disabled={place.section !== 'drive'} onClick={() => fileInput.current?.click()}>
          <IconUpload /> Upload
        </button>
        <input ref={fileInput} type="file" multiple hidden onChange={(e) => {
          upload([...(e.target.files ?? [])]);
          e.target.value = '';
        }} />
        <button type="button" className="ex-cmd" disabled={downloadable.length === 0} onClick={download}>
          <IconDownload /> Download
        </button>
        <button type="button" className="ex-cmd" disabled={!focus} onClick={() => focus && open(focus)}>
          <IconFileLock /> Open
        </button>
        <button type="button" className="ex-cmd danger" disabled={selectedDrive.length === 0} onClick={() => setRemoving(selectedDrive)}>
          <IconTrash /> Delete
        </button>
        <span className="ex-sep" />
        <button type="button" className="ex-cmd" onClick={() => setLegend(true)}>
          <StatusIcon status="stored" size={16} title="Status icons" /> What the icons mean
        </button>
        <span className="ex-spacer" />
        <button type="button" className={`ex-cmd ${details ? 'on' : ''}`} aria-pressed={details} onClick={() => setDetails((v) => !v)}>
          <IconInfo /> Details
        </button>
      </div>

      <div className={`ex-body ${details ? 'with-details' : ''}`}>
        {/* navigation pane */}
        <nav className="ex-navpane" aria-label="Places">
          {navItem('drive', <IconDrive />)}
          {navItem('inbox', <IconInbox />)}
          {navItem('sent', <IconOutbox />)}
          <hr />
          <button type="button" className="ex-nav-item" onClick={() => navigate('/send')}>
            <IconSend />
            <span>New secure transfer</span>
          </button>
        </nav>

        {/* file list */}
        <section className="ex-list" aria-label={SECTION_NAME[place.section]}>
          {error ? <Banner tone="danger" title={error} /> : null}
          <div className="ex-table-wrap" tabIndex={0} onKeyDown={onListKey} aria-label="Files">
            <table className="ex-table" role="grid" aria-multiselectable="true">
              <thead>
                <tr>
                  <th aria-sort={ariaSort('name')} className="c-name">
                    <button type="button" onClick={() => onSort('name')}>Name {sortMark('name')}</button>
                  </th>
                  <th aria-sort={ariaSort('status')} className="c-status">
                    <button type="button" onClick={() => onSort('status')}>Status {sortMark('status')}</button>
                  </th>
                  <th aria-sort={ariaSort('modified')}>
                    <button type="button" onClick={() => onSort('modified')}>Date modified {sortMark('modified')}</button>
                  </th>
                  <th aria-sort={ariaSort('mime')}>
                    <button type="button" onClick={() => onSort('mime')}>Type {sortMark('mime')}</button>
                  </th>
                  <th aria-sort={ariaSort('size')} className="num">
                    <button type="button" onClick={() => onSort('size')}>Size {sortMark('size')}</button>
                  </th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => (
                  <tr
                    key={r.id}
                    id={`ex-${r.id}`}
                    aria-selected={selected.has(r.id)}
                    className={selected.has(r.id) ? 'selected' : undefined}
                    onClick={(e) => onRowClick(e, r)}
                    onDoubleClick={() => open(r)}
                  >
                    <td className="c-name">
                      <span className="ex-name">
                        {r.folder ? <IconFolder className="ic-folder" /> : r.kind === 'drive' ? <IconFile /> : <IconFileLock />}
                        <span className="ellipsis">{r.name}</span>
                      </span>
                    </td>
                    <td className="c-status">{r.view ? <StatusIcon status={r.view.status} title={r.view.text} /> : null}</td>
                    <td className="nowrap muted">{formatDateTime(r.modified)}</td>
                    <td className="nowrap muted">{r.type}</td>
                    <td className="num nowrap muted">{r.size === null ? '' : formatBytes(r.size)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!loading && shown.length === 0 ? (
              <p className="ex-empty">{query ? 'No items match your search.' : place.section === 'drive' ? 'This folder is empty. Drop files here to encrypt and upload them.' : 'Nothing here yet.'}</p>
            ) : null}
          </div>
        </section>

        {/* details pane */}
        {details ? (
          <aside className="ex-details" aria-label="Details">
            {focus ? <DetailsPane row={focus} /> : (
              <div className="ex-details-empty">
                <SeyfLogo size={48} />
                <p>Select a file to see its details.</p>
              </div>
            )}
          </aside>
        ) : null}
      </div>

      {/* status bar */}
      <footer className="ex-statusbar">
        <span>{loading ? 'Loading…' : `${shown.length} ${shown.length === 1 ? 'item' : 'items'}`}</span>
        {selectedRows.length > 0 ? <span>{selectedRows.length} selected</span> : null}
        <span className="ex-e2e">
          <StatusIcon status="stored" size={14} title="End-to-end encrypted" /> End-to-end encrypted. The server cannot read these files.
        </span>
      </footer>

      <Dialog open={legend} onClose={() => setLegend(false)} title="What the status icons mean" icon={<SeyfLogo size={22} />} footer={<Button onClick={() => setLegend(false)}>Close</Button>}>
        <table className="ex-legend">
          <tbody>
            {SEYF_STATUSES.map((s) => (
              <tr key={s}>
                <td>
                  <StatusIcon status={s} size={28} />
                </td>
                <td>
                  <strong>{STATUS_INFO[s].label}</strong>
                  <span>{STATUS_INFO[s].help}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Dialog>

      <NameDialog
        open={creating}
        title="New folder"
        icon={<IconFolderPlus />}
        label="Folder name"
        initial=""
        submitLabel="Create"
        onClose={() => setCreating(false)}
        onSubmit={async (name) => {
          try {
            await createDir(keys, name, place.dirId);
            setCreating(false);
            void load();
            return null;
          } catch (e) {
            return driveErrorMessage(e, 'Creating the folder');
          }
        }}
      />

      <Dialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        tone="danger"
        title={removing && removing.length === 1 ? 'Delete this item?' : `Delete ${removing?.length ?? 0} items?`}
        icon={<IconTrash />}
        footer={
          <>
            <Button variant="ghost" onClick={() => setRemoving(null)}>Cancel</Button>
            <Button variant="danger" busy={deleting} onClick={() => void confirmDelete()}>Delete</Button>
          </>
        }
      >
        <p>The encrypted data is removed from the server. Folders are deleted with everything inside them.</p>
      </Dialog>
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="ex-field">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function DetailsPane({ row }: { row: Row }) {
  const view = row.view;
  return (
    <div className="ex-details-body">
      <div className="ex-details-head">
        {view ? <StatusIcon status={view.status} size={56} title={view.text} /> : <IconFolder className="ic-folder big" />}
        <h2 className="ellipsis">{row.name}</h2>
        {view ? (
          <p className={`ex-status-line s-${view.status}`}>
            <strong>{STATUS_INFO[view.status].label}</strong> · {view.text}
          </p>
        ) : null}
        {view ? <p className="muted">{STATUS_INFO[view.status].help}</p> : null}
      </div>
      <dl>
        <Field label="Type">{row.type}</Field>
        {row.size !== null ? <Field label="Size">{formatBytes(row.size)}</Field> : null}
        <Field label={row.kind === 'drive' ? 'Modified' : 'Sent'}>{formatDateTime(row.modified)}</Field>
        {row.kind !== 'drive' ? <Field label="Expires">{formatDateTime(row.item.expiresAt)}</Field> : null}
        {row.kind === 'inbox' ? (
          <>
            <Field label="From">{row.item.external ? `${row.item.external.email} (external)` : `${personName(row.item.senderDisplayName, row.item.senderEmail)} <${row.item.senderEmail}>`}</Field>
            <Field label="Opens">{`${row.item.opensUsed} of ${row.item.maxOpens} used`}</Field>
          </>
        ) : null}
        {row.kind === 'sent' ? (
          <Field label="Recipients">
            <ul className="ex-people">
              {row.item.recipients.map((r) => (
                <li key={r.userId}>
                  {personName(r.displayName, r.email)}
                  <span className="muted">{r.revokedAt ? ' · revoked' : r.opensUsed > 0 ? ` · opened${r.receiptSigned ? ', receipt signed' : ''}` : ' · not opened'}</span>
                </li>
              ))}
              {row.item.guests.map((g) => (
                <li key={g.linkId}>
                  {g.email} <span className="muted">· guest{g.revokedAt ? ', revoked' : g.opensUsed > 0 ? ', opened' : ''}</span>
                </li>
              ))}
            </ul>
          </Field>
        ) : null}
      </dl>
    </div>
  );
}
