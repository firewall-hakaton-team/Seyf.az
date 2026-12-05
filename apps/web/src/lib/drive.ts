import { STORAGE_DIR_MIME } from '@seyf/contracts';

export type SortKey = 'name' | 'size' | 'mime' | 'modified';
export type SortOrder = 'asc' | 'desc';

export interface DriveSort {
  key: SortKey;
  order: SortOrder;
}

export const DEFAULT_SORT: DriveSort = { key: 'name', order: 'asc' };

export interface Sortable {
  id: string;
  name: string;
  mime: string;
  size: number | null;
  fileModifiedAt: string;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export function isDir(item: { mime: string }): boolean {
  return item.mime === STORAGE_DIR_MIME;
}

function compareBy(key: SortKey, a: Sortable, b: Sortable): number {
  switch (key) {
    case 'size':
      return (a.size ?? -1) - (b.size ?? -1);
    case 'mime':
      return collator.compare(a.mime, b.mime);
    case 'modified':
      return (Date.parse(a.fileModifiedAt) || 0) - (Date.parse(b.fileModifiedAt) || 0);
    case 'name':
      return collator.compare(a.name, b.name);
  }
}

export function sortItems<T extends Sortable>(items: readonly T[], sort: DriveSort): T[] {
  const ascending = (a: T, b: T) => compareBy(sort.key, a, b) || collator.compare(a.name, b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const dirs = items.filter(isDir).sort(ascending);
  const files = items.filter((i) => !isDir(i)).sort(ascending);
  return sort.order === 'desc' ? [...dirs.reverse(), ...files.reverse()] : [...dirs, ...files];
}

export function toggleSort(current: DriveSort, key: SortKey): DriveSort {
  if (current.key === key) return { key, order: current.order === 'asc' ? 'desc' : 'asc' };
  return { key, order: 'asc' };
}

export function breadcrumbChain<T extends { id: string; fileId: string | null }>(parents: readonly T[], dirId: string | null): T[] {
  const byId = new Map(parents.map((p) => [p.id, p]));
  const chain: T[] = [];
  const seen = new Set<string>();
  let id = dirId;
  while (id && !seen.has(id)) {
    seen.add(id);
    const p = byId.get(id);
    if (!p) break;
    chain.push(p);
    id = p.fileId;
  }
  return chain.reverse();
}

export type Crumb<T> = { kind: 'item'; item: T } | { kind: 'more' };

export function collapseCrumbs<T>(chain: readonly T[], expanded: boolean): Crumb<T>[] {
  if (expanded || chain.length < 4) return chain.map((item) => ({ kind: 'item', item }));
  const first = chain[0] as T;
  return [{ kind: 'item', item: first }, { kind: 'more' }, ...chain.slice(-2).map((item): Crumb<T> => ({ kind: 'item', item }))];
}

export function selectRange(order: readonly string[], selected: ReadonlySet<string>, anchor: string | null, target: string): Set<string> {
  const next = new Set(selected);
  const to = order.indexOf(target);
  if (to < 0) return next;
  const from = anchor === null ? -1 : order.indexOf(anchor);
  if (from < 0) {
    next.add(target);
    return next;
  }
  const [lo, hi] = from <= to ? [from, to] : [to, from];
  for (let i = lo; i <= hi; i++) next.add(order[i] as string);
  return next;
}

export function queryWords(query: string): string[] {
  return query
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 2);
}

export function scoreName(query: string, name: string): number {
  const raw = query.trim().toLowerCase();
  const words = queryWords(query);
  const n = name.toLowerCase();
  let score = 0;
  if (raw.length > 0 && n === raw) score += 1_000_000;
  else if (raw.length > 0 && n.startsWith(raw)) score += 500_000;
  else if (raw.length > 0 && n.includes(raw)) score += 250_000;
  if (words.length > 0) {
    const hits = words.filter((w) => n.includes(w)).length;
    if (hits === words.length) score += 100_000;
    score += Math.round((10_000 * hits) / words.length);
  }
  return score;
}

export function rankByName<T extends { name: string; createdAt: string; finishedUploadAt: string | null }>(query: string, rows: readonly T[]): T[] {
  const at = (r: T) => Date.parse(r.finishedUploadAt ?? r.createdAt) || 0;
  return [...rows].sort((a, b) => scoreName(query, b.name) - scoreName(query, a.name) || at(b) - at(a));
}

export const MAX_NAME_LENGTH = 255;

export function validateName(input: string): string | null {
  const name = input.trim();
  if (!name) return 'Enter a name.';
  if ([...name].length > MAX_NAME_LENGTH) return `Names can be at most ${MAX_NAME_LENGTH} characters.`;
  if (name === '.' || name === '..') return 'That name is reserved.';
  if (/[/\\]/.test(name)) return 'Names cannot contain “/” or “\\”.';
  if (/[\p{Cc}]/u.test(name)) return 'Names cannot contain control characters.';
  return null;
}

const SUBTYPES: Record<string, string> = {
  jpeg: 'JPEG',
  jpg: 'JPEG',
  png: 'PNG',
  gif: 'GIF',
  webp: 'WebP',
  'svg+xml': 'SVG',
  mp4: 'MP4',
  webm: 'WebM',
  mpeg: 'MPEG',
  wav: 'WAV',
  pdf: 'PDF',
  zip: 'ZIP',
  'x-zip-compressed': 'ZIP',
  gzip: 'GZip',
  json: 'JSON',
  xml: 'XML',
  html: 'HTML',
  plain: 'Text',
  csv: 'CSV',
  msword: 'Word',
  'octet-stream': 'Binary',
  'x-tar': 'TAR',
  'vnd.openxmlformats-officedocument.wordprocessingml.document': 'DOCX',
  'vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'XLSX',
  'vnd.openxmlformats-officedocument.presentationml.presentation': 'PPTX',
  'vnd.ms-excel': 'XLS',
  quicktime: 'MOV',
};

const TYPES: Record<string, string> = { image: 'image', video: 'video', audio: 'audio', text: 'text', font: 'font' };

export function mimeLabel(mime: string): string {
  if (mime === STORAGE_DIR_MIME) return 'Folder';
  const [type, subtype] = mime.split('/');
  if (!type || !subtype) return mime || 'Unknown';
  const pretty = SUBTYPES[subtype] ?? (subtype.split(/[+.-]/).pop() ?? subtype).toUpperCase();
  const kind = TYPES[type];
  return kind ? `${pretty} ${kind}` : pretty;
}

export function drivePath(dirId: string | null): string {
  return dirId ? `/drive/${dirId}` : '/drive';
}
