/**
 * "Expires after" on New transfer: presets plus a custom date and time, checked against the same rule the
 * server applies (policy.checkCreateTransfer): in the future and no later than the label's maximum.
 * There is no "Never": every label has a maximum lifetime.
 */
import { LABEL_RULES, type Label } from '@seyf/contracts';

const HOUR = 3_600_000;
/** 1 day, 7 days, 30 days. */
export const EXPIRY_PRESETS_H = [24, 168, 720] as const;
/** A custom time must leave this much room, so it is still in the future when the transfer reaches the server. */
export const MIN_CUSTOM_MS = 5 * 60_000;

export type Expiry = { kind: 'preset'; hours: number } | { kind: 'custom'; local: string };

export function maxHours(label: Label): number {
  return LABEL_RULES[label].maxExpiryHours;
}

/** Presets the label allows. Its maximum is always one of them (a 24-hour label offers just "1 day"). */
export function presetsFor(label: Label): number[] {
  const max = maxHours(label);
  const list: number[] = EXPIRY_PRESETS_H.filter((h) => h <= max);
  return list.includes(max) ? list : [...list, max];
}

/** 7 days where the label allows it, else its maximum. */
export function defaultExpiry(label: Label): Expiry {
  return { kind: 'preset', hours: Math.min(168, maxHours(label)) };
}

/** Keeps the choice when the label changes, if it still fits; a preset that no longer fits falls back to the default. */
export function adjustForLabel(e: Expiry, label: Label): Expiry {
  if (e.kind === 'preset') return e.hours <= maxHours(label) ? e : defaultExpiry(label);
  return e; // a custom time is re-checked (and blocks sending) instead of being silently changed
}

/** `<input type="datetime-local">` value (local time, minutes) for a Date. */
export function toLocalInput(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** Parses a datetime-local value as local time. */
export function fromLocalInput(v: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(v.trim());
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map(Number) as [number, number, number, number, number];
  const at = new Date(y, mo - 1, d, h, mi);
  // reject rollovers such as 31 February
  if (at.getFullYear() !== y || at.getMonth() !== mo - 1 || at.getDate() !== d || at.getHours() !== h || at.getMinutes() !== mi) return null;
  return at;
}

/** The latest moment the label allows from `now`, rounded down to the minute (what a datetime-local can show). */
export function latestFor(label: Label, now: number): Date {
  const t = new Date(now + maxHours(label) * HOUR);
  t.setSeconds(0, 0);
  return t;
}

export type Resolved = { ok: true; at: Date } | { ok: false; error: string };

/** The expiry as a time, or why it cannot be used. `fmt` formats a date for the message. */
export function resolveExpiry(e: Expiry, label: Label, now: number, fmt: (d: Date) => string = (d) => d.toLocaleString()): Resolved {
  if (e.kind === 'preset') {
    if (e.hours > maxHours(label)) return { ok: false, error: `This label allows at most ${maxHours(label) / 24} days.` };
    return { ok: true, at: new Date(now + e.hours * HOUR) };
  }
  if (!e.local) return { ok: false, error: 'Choose a date and time.' };
  const at = fromLocalInput(e.local);
  if (!at) return { ok: false, error: 'Enter a valid date and time.' };
  if (at.getTime() <= now) return { ok: false, error: 'That time has already passed. Choose a later one.' };
  if (at.getTime() < now + MIN_CUSTOM_MS) return { ok: false, error: 'Choose a time at least 5 minutes from now.' };
  if (at.getTime() > now + maxHours(label) * HOUR) return { ok: false, error: `This label allows up to ${fmt(latestFor(label, now))}.` };
  return { ok: true, at };
}
