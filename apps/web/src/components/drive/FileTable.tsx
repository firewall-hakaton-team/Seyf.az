import type { ChangeEvent, ReactNode } from 'react';
import { isDir, mimeLabel, type DriveSort, type SortKey } from '../../lib/drive';
import { formatBytes, formatDateTime } from '../../lib/format';
import { isFinished, type DriveItem, type UploadTask } from '../../lib/storage';
import { IconChevronDown, IconChevronUp, IconDownload, IconEye, IconFile, IconFolder, IconFolderMove, IconPencil, IconTrash } from '../Icons';
import { Badge } from '../ui';

function shiftOf(e: ChangeEvent<HTMLInputElement>): boolean {
  const n = e.nativeEvent;
  return 'shiftKey' in n && (n as MouseEvent).shiftKey;
}

function SortHeader({ label, k, sort, onSort, className }: { label: string; k: SortKey; sort: DriveSort; onSort: (k: SortKey) => void; className?: string }) {
  const active = sort.key === k;
  return (
    <th className={className} aria-sort={active ? (sort.order === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button type="button" className="sort-btn" onClick={() => onSort(k)}>
        {label}
        {active ? (sort.order === 'asc' ? <IconChevronUp /> : <IconChevronDown />) : null}
      </button>
    </th>
  );
}

function ActionButton({ label, onClick, children, danger }: { label: string; onClick: () => void; children: ReactNode; danger?: boolean }) {
  return (
    <button type="button" className={`icon-btn ${danger ? 'danger' : ''}`} aria-label={label} title={label} onClick={onClick}>
      {children}
    </button>
  );
}

function Status({ item, upload }: { item: DriveItem; upload: UploadTask | undefined }) {
  if (isFinished(item)) return null;
  if (upload && upload.state !== 'failed' && upload.state !== 'cancelled' && upload.state !== 'done') {
    const pct = upload.chunks > 0 ? Math.round((upload.stored / upload.chunks) * 100) : 0;
    return <Badge tone="info">Uploading {pct}%</Badge>;
  }
  return <Badge tone="warn">Incomplete</Badge>;
}

export function FileTable({
  items,
  sort,
  onSort,
  selected,
  onSelect,
  onSelectAll,
  onOpen,
  onLocate,
  onDownload,
  onRename,
  onMove,
  onDelete,
  onInspect,
  uploads,
  highlight,
}: {
  items: readonly DriveItem[];
  sort: DriveSort;
  onSort: (k: SortKey) => void;
  selected: ReadonlySet<string>;
  onSelect: (id: string, checked: boolean, range: boolean) => void;
  onSelectAll: (checked: boolean) => void;
  onOpen: (item: DriveItem) => void;
  onLocate?: (item: DriveItem) => void;
  onDownload: (item: DriveItem) => void;
  onRename: (item: DriveItem) => void;
  onMove: (item: DriveItem) => void;
  onDelete: (item: DriveItem) => void;
  /** Server's eye (#21) */
  onInspect?: (item: DriveItem) => void;
  uploads: readonly UploadTask[];
  highlight: string | null;
}) {
  const all = items.length > 0 && items.every((i) => selected.has(i.id));
  const some = !all && items.some((i) => selected.has(i.id));
  const uploadByFile = new Map(uploads.filter((u) => u.fileId).map((u) => [u.fileId as string, u]));

  return (
    <div className="table-wrap">
      <table className="table drive-table">
        <thead>
          <tr>
            <th className="check-cell">
              <input
                type="checkbox"
                aria-label="Select all"
                checked={all}
                ref={(el) => {
                  if (el) el.indeterminate = some;
                }}
                onChange={(e) => onSelectAll(e.target.checked)}
              />
            </th>
            <SortHeader label="Name" k="name" sort={sort} onSort={onSort} />
            <SortHeader label="Size" k="size" sort={sort} onSort={onSort} />
            <SortHeader label="Type" k="mime" sort={sort} onSort={onSort} />
            <SortHeader label="Modified" k="modified" sort={sort} onSort={onSort} />
            <th>
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => {
            const dir = isDir(item);
            const readable = item.key !== null;
            const label = readable ? item.name : dir ? 'Unreadable folder' : 'Unreadable file';
            const cls = [selected.has(item.id) ? 'selected' : '', highlight === item.id ? 'highlight' : ''].filter(Boolean).join(' ');
            return (
              <tr key={item.id} className={cls || undefined} id={`drive-${item.id}`}>
                <td className="check-cell">
                  <input type="checkbox" aria-label={`Select ${label}`} checked={selected.has(item.id)} onChange={(e) => onSelect(item.id, e.target.checked, shiftOf(e))} />
                </td>
                <td className="name-cell">
                  <div className="row">
                    {dir ? (
                      <button type="button" className="drive-name dir" onClick={() => onOpen(item)} disabled={!readable}>
                        <IconFolder />
                        <span className={`ellipsis ${readable ? '' : 'muted'}`}>{label}</span>
                      </button>
                    ) : onLocate ? (
                      <button type="button" className="drive-name" onClick={() => onLocate(item)} title="Show in its folder">
                        <IconFile />
                        <span className={`ellipsis ${readable ? '' : 'muted'}`}>{label}</span>
                      </button>
                    ) : (
                      <span className="drive-name">
                        <IconFile />
                        <span className={`ellipsis ${readable ? '' : 'muted'}`}>{label}</span>
                      </span>
                    )}
                    <Status item={item} upload={uploadByFile.get(item.id)} />
                  </div>
                </td>
                <td className="num nowrap">{dir || item.size === null ? '' : formatBytes(item.size)}</td>
                <td className="nowrap muted">{mimeLabel(item.mime)}</td>
                <td className="nowrap muted">{formatDateTime(item.fileModifiedAt)}</td>
                <td>
                  <div className="row-actions">
                    {!dir && isFinished(item) && readable ? (
                      <ActionButton label={`Download ${label}`} onClick={() => onDownload(item)}>
                        <IconDownload />
                      </ActionButton>
                    ) : null}
                    {readable ? (
                      <ActionButton label={`Rename ${label}`} onClick={() => onRename(item)}>
                        <IconPencil />
                      </ActionButton>
                    ) : null}
                    {onInspect ? (
                      <ActionButton label={`Server's eye: ${label}`} onClick={() => onInspect(item)}>
                        <IconEye />
                      </ActionButton>
                    ) : null}
                    <ActionButton label={`Move ${label}`} onClick={() => onMove(item)}>
                      <IconFolderMove />
                    </ActionButton>
                    <ActionButton label={`Delete ${label}`} onClick={() => onDelete(item)} danger>
                      <IconTrash />
                    </ActionButton>
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
