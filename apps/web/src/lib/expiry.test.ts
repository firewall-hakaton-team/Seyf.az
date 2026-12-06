import { describe, expect, it } from 'vitest';
import { adjustForLabel, defaultExpiry, fromLocalInput, latestFor, presetsFor, resolveExpiry, toLocalInput } from './expiry';

const NOW = new Date(2026, 11, 6, 12, 0, 0).getTime(); // local 6 Dec 2026, 12:00
const H = 3_600_000;
const local = (ms: number) => toLocalInput(new Date(ms));

describe('expiry presets', () => {
  it('offers 1, 7 and 30 days only where the label allows them', () => {
    expect(presetsFor('public')).toEqual([24, 168, 720]);
    expect(presetsFor('internal')).toEqual([24, 168, 720]);
    expect(presetsFor('confidential')).toEqual([24, 168]);
    expect(presetsFor('strictly-confidential')).toEqual([24]);
  });
  it('defaults to 7 days, or the label maximum when that is shorter', () => {
    expect(defaultExpiry('internal')).toEqual({ kind: 'preset', hours: 168 });
    expect(defaultExpiry('strictly-confidential')).toEqual({ kind: 'preset', hours: 24 });
  });
  it('a preset resolves to now plus its hours', () => {
    const r = resolveExpiry({ kind: 'preset', hours: 168 }, 'internal', NOW);
    expect(r.ok && r.at.getTime()).toBe(NOW + 168 * H);
  });
  it('raising the label drops a preset that no longer fits, keeps one that does', () => {
    expect(adjustForLabel({ kind: 'preset', hours: 720 }, 'confidential')).toEqual({ kind: 'preset', hours: 168 });
    expect(adjustForLabel({ kind: 'preset', hours: 24 }, 'strictly-confidential')).toEqual({ kind: 'preset', hours: 24 });
    expect(resolveExpiry({ kind: 'preset', hours: 720 }, 'confidential', NOW).ok).toBe(false);
  });
});

describe('custom expiry', () => {
  it('accepts a time within the label maximum', () => {
    const r = resolveExpiry({ kind: 'custom', local: local(NOW + 3 * 24 * H) }, 'internal', NOW);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.at.getTime()).toBe(NOW + 3 * 24 * H);
  });
  it('rejects the past and the next few minutes', () => {
    expect(resolveExpiry({ kind: 'custom', local: local(NOW - 60_000) }, 'internal', NOW)).toEqual({ ok: false, error: 'That time has already passed. Choose a later one.' });
    expect(resolveExpiry({ kind: 'custom', local: local(NOW) }, 'internal', NOW).ok).toBe(false);
    expect(resolveExpiry({ kind: 'custom', local: local(NOW + 2 * 60_000) }, 'internal', NOW).ok).toBe(false);
  });
  it('rejects a time beyond the server maximum for the label, and accepts the maximum itself', () => {
    const bad = resolveExpiry({ kind: 'custom', local: local(NOW + 25 * H) }, 'strictly-confidential', NOW, () => 'LATEST');
    expect(bad).toEqual({ ok: false, error: 'This label allows up to LATEST.' });
    expect(resolveExpiry({ kind: 'custom', local: local(NOW + 24 * H) }, 'strictly-confidential', NOW).ok).toBe(true);
    expect(resolveExpiry({ kind: 'custom', local: local(NOW + 31 * 24 * H) }, 'internal', NOW).ok).toBe(false);
  });
  it('a custom time is kept across a label change, then refused if it no longer fits', () => {
    const c = { kind: 'custom' as const, local: local(NOW + 10 * 24 * H) };
    expect(adjustForLabel(c, 'confidential')).toBe(c);
    expect(resolveExpiry(c, 'confidential', NOW).ok).toBe(false);
  });
  it('rejects empty and malformed input', () => {
    expect(resolveExpiry({ kind: 'custom', local: '' }, 'internal', NOW)).toEqual({ ok: false, error: 'Choose a date and time.' });
    expect(fromLocalInput('2026-02-31T10:00')).toBeNull();
    expect(fromLocalInput('tomorrow')).toBeNull();
  });
  it('round-trips the datetime-local format and caps the picker at the label maximum', () => {
    expect(toLocalInput(new Date(2026, 0, 5, 9, 7))).toBe('2026-01-05T09:07');
    expect(fromLocalInput('2026-01-05T09:07')?.getTime()).toBe(new Date(2026, 0, 5, 9, 7).getTime());
    expect(latestFor('confidential', NOW + 30_000).getTime()).toBe(NOW + 168 * H);
  });
});
