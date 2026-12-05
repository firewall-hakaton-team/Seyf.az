import { describe, expect, it } from 'vitest';
import { compareFingerprint, normalizeFp } from './fpcompare';

const FP = 'X3ZMJ F3FDV JDDJQ YRBTY E5FJT A14QM H5';

describe('normalizeFp', () => {
  it('upper-cases, maps I/L to 1 and O to 0, drops separators', () => {
    expect(normalizeFp('a1b-lo i ')).toBe('A1B101');
  });
  it('drops characters outside the Crockford alphabet', () => {
    expect(normalizeFp('U!@#x')).toBe('X');
  });
});

describe('compareFingerprint', () => {
  it('matches the exact text', () => {
    expect(compareFingerprint(FP, FP).result).toBe('match');
  });

  it('matches text read aloud with other separators and case', () => {
    expect(compareFingerprint(FP, 'x3zmj-f3fdv-jddjq-yrbty-e5fjt-a14qm-h5').result).toBe('match');
  });

  it('treats O as 0 and I/L as 1 the way Crockford is read', () => {
    expect(compareFingerprint('A10B0', 'AloBO').result).toBe('match');
  });

  it('is incomplete while typing', () => {
    const r = compareFingerprint(FP, 'X3ZMJ F3F');
    expect(r.result).toBe('incomplete');
    expect(r.groups.map((g) => g.state)).toEqual(['match', 'pending', 'pending', 'pending', 'pending', 'pending', 'pending']);
  });

  it('flags the first wrong group as soon as it is complete', () => {
    const r = compareFingerprint(FP, 'X3ZMJ F3FDW');
    expect(r.result).toBe('mismatch');
    expect(r.groups[1]?.state).toBe('mismatch');
  });

  it('flags extra characters after a full match', () => {
    expect(compareFingerprint(FP, `${FP} 7`).result).toBe('mismatch');
  });

  it('is incomplete for empty input', () => {
    expect(compareFingerprint(FP, '').result).toBe('incomplete');
  });
});
