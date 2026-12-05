/**
 * Compare a fingerprint read aloud by a colleague with the one pinned on this device.
 * Pure functions: no storage, no network. The typed text is normalised the way Crockford base32
 * is read aloud (case-insensitive, I/L → 1, O → 0, spaces and dashes ignored), then split into the
 * same group sizes as the displayed fingerprint.
 */

export type GroupState = 'match' | 'mismatch' | 'pending';
export type CompareResult = 'match' | 'mismatch' | 'incomplete';

export interface GroupCompare {
  expected: string;
  typed: string;
  state: GroupState;
}

/** Canonical Crockford text: upper case, I/L → 1, O → 0, everything outside the alphabet dropped. */
export function normalizeFp(input: string): string {
  return input
    .toUpperCase()
    .replace(/[IL]/g, '1')
    .replace(/O/g, '0')
    .replace(/[^0-9A-HJKMNP-TV-Z]/g, '');
}

/**
 * Split the typed text into the expected fingerprint's groups and compare group by group.
 * A group is 'pending' until it has as many characters as the expected group.
 */
export function compareFingerprint(expectedText: string, typedText: string): { groups: GroupCompare[]; result: CompareResult } {
  const expectedGroups = expectedText.split(/\s+/).filter(Boolean);
  const typed = normalizeFp(typedText);
  const groups: GroupCompare[] = [];
  let offset = 0;
  for (const expected of expectedGroups) {
    const part = typed.slice(offset, offset + expected.length);
    offset += expected.length;
    const state: GroupState = part.length < expected.length ? 'pending' : part === normalizeFp(expected) ? 'match' : 'mismatch';
    groups.push({ expected, typed: part, state });
  }
  const tooLong = typed.length > offset;
  const result: CompareResult =
    tooLong || groups.some((g) => g.state === 'mismatch') ? 'mismatch' : groups.every((g) => g.state === 'match') ? 'match' : 'incomplete';
  return { groups, result };
}
