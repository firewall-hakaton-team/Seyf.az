import { describe, expect, it } from 'vitest';
import { breadcrumbChain, collapseCrumbs, mimeLabel, rankByName, scoreName, selectRange, sortItems, toggleSort, validateName, type Sortable } from './drive';

const item = (id: string, name: string, mime: string, size: number | null, modified = '2026-01-01T00:00:00Z'): Sortable => ({ id, name, mime, size, fileModifiedAt: modified });

describe('sortItems', () => {
  const items = [
    item('1', 'b.txt', 'text/plain', 30),
    item('2', 'Zeta', 'dir', null),
    item('3', 'a.pdf', 'application/pdf', 10),
    item('4', 'alpha', 'dir', null),
    item('5', 'file10.txt', 'text/plain', 20),
    item('6', 'file2.txt', 'text/plain', 20),
  ];

  it('puts folders first and sorts each group by name', () => {
    expect(sortItems(items, { key: 'name', order: 'asc' }).map((i) => i.name)).toEqual(['alpha', 'Zeta', 'a.pdf', 'b.txt', 'file2.txt', 'file10.txt']);
  });

  it('keeps folders first when descending', () => {
    expect(sortItems(items, { key: 'name', order: 'desc' }).map((i) => i.name)).toEqual(['Zeta', 'alpha', 'file10.txt', 'file2.txt', 'b.txt', 'a.pdf']);
  });

  it('sorts by size with name as the tie-breaker', () => {
    expect(sortItems(items, { key: 'size', order: 'asc' }).map((i) => i.id)).toEqual(['4', '2', '3', '6', '5', '1']);
  });

  it('sorts by modification time', () => {
    const rows = [item('a', 'x', 'text/plain', 1, '2026-03-01T00:00:00Z'), item('b', 'y', 'text/plain', 1, '2025-03-01T00:00:00Z')];
    expect(sortItems(rows, { key: 'modified', order: 'asc' }).map((i) => i.id)).toEqual(['b', 'a']);
  });

  it('does not mutate its input', () => {
    const copy = [...items];
    sortItems(items, { key: 'size', order: 'desc' });
    expect(items).toEqual(copy);
  });
});

describe('toggleSort', () => {
  it('flips the order of the active column and starts a new column ascending', () => {
    expect(toggleSort({ key: 'name', order: 'asc' }, 'name')).toEqual({ key: 'name', order: 'desc' });
    expect(toggleSort({ key: 'name', order: 'desc' }, 'size')).toEqual({ key: 'size', order: 'asc' });
  });
});

describe('breadcrumbs', () => {
  const p = (id: string, fileId: string | null) => ({ id, fileId });

  it('walks from the current folder to the root whatever order the parents arrive in', () => {
    const parents = [p('c', 'b'), p('a', null), p('b', 'a')];
    expect(breadcrumbChain(parents, 'c').map((x) => x.id)).toEqual(['a', 'b', 'c']);
  });

  it('is empty at the root and stops at unknown or cyclic parents', () => {
    expect(breadcrumbChain([p('a', null)], null)).toEqual([]);
    expect(breadcrumbChain([p('b', 'missing')], 'b').map((x) => x.id)).toEqual(['b']);
    expect(breadcrumbChain([p('a', 'b'), p('b', 'a')], 'a').map((x) => x.id)).toEqual(['b', 'a']);
  });

  it('collapses long paths to the first and the last two folders until expanded', () => {
    const chain = ['a', 'b', 'c', 'd', 'e'];
    expect(collapseCrumbs(chain, false)).toEqual([
      { kind: 'item', item: 'a' },
      { kind: 'more' },
      { kind: 'item', item: 'd' },
      { kind: 'item', item: 'e' },
    ]);
    expect(collapseCrumbs(chain, true)).toHaveLength(5);
    expect(collapseCrumbs(['a', 'b', 'c'], false)).toHaveLength(3);
  });
});

describe('selectRange', () => {
  const order = ['a', 'b', 'c', 'd', 'e'];

  it('adds every row between the anchor and the target, in either direction', () => {
    expect([...selectRange(order, new Set(['b']), 'b', 'd')].sort()).toEqual(['b', 'c', 'd']);
    expect([...selectRange(order, new Set(['e']), 'e', 'c')].sort()).toEqual(['c', 'd', 'e']);
  });

  it('keeps the existing selection and selects only the target without an anchor', () => {
    expect([...selectRange(order, new Set(['a']), null, 'd')].sort()).toEqual(['a', 'd']);
    expect([...selectRange(order, new Set(), 'gone', 'b')]).toEqual(['b']);
  });
});

describe('search ranking', () => {
  it('ranks exact, prefix, substring and word matches in that order', () => {
    const q = 'report';
    expect(scoreName(q, 'Report')).toBeGreaterThan(scoreName(q, 'report 2026.pdf'));
    expect(scoreName(q, 'report 2026.pdf')).toBeGreaterThan(scoreName(q, 'old report.pdf'));
    expect(scoreName(q, 'old report.pdf')).toBeGreaterThan(scoreName(q, 'notes.txt'));
  });

  it('breaks ties by the newest upload', () => {
    const rows = [
      { name: 'a report', createdAt: '2026-01-01T00:00:00Z', finishedUploadAt: '2026-01-02T00:00:00Z' },
      { name: 'b report', createdAt: '2026-02-01T00:00:00Z', finishedUploadAt: null },
    ];
    expect(rankByName('report', rows).map((r) => r.name)).toEqual(['b report', 'a report']);
  });
});

describe('validateName', () => {
  it('accepts ordinary names and rejects empty, reserved, long and path-like ones', () => {
    expect(validateName('  Hesabat 2026.pdf ')).toBeNull();
    expect(validateName('   ')).not.toBeNull();
    expect(validateName('..')).not.toBeNull();
    expect(validateName('a/b')).not.toBeNull();
    expect(validateName('a\\b')).not.toBeNull();
    expect(validateName('x'.repeat(256))).not.toBeNull();
    expect(validateName('bad\u0007name')).not.toBeNull();
  });
});

describe('mimeLabel', () => {
  it('labels folders and common types', () => {
    expect(mimeLabel('dir')).toBe('Folder');
    expect(mimeLabel('application/pdf')).toBe('PDF');
    expect(mimeLabel('image/png')).toBe('PNG image');
    expect(mimeLabel('application/vnd.custom+json')).toBe('JSON');
    expect(mimeLabel('')).toBe('Unknown');
  });
});
