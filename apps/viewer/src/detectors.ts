/**
 * Policy-check detectors. Pure functions, no DOM, no I/O — unit-tested in detectors.test.ts.
 *
 * Output is rule ids and counts only. The matched text never leaves this module: the caller
 * (the sandboxed viewer frame) posts `{ verdict, rules, counts }` back to the app and nothing else.
 *
 * The verdict is advisory. It runs in the sender's browser, which the sender controls, so it is
 * never a security boundary; the server records it as client-reported.
 */
import { POLICY_RULES, type PolicyRule } from '@seyf/contracts';

export type Confidence = 'normal' | 'high';

export interface Hit {
  rule: PolicyRule;
  /** start offset in the normalised text (internal; never posted out of the frame) */
  index: number;
  confidence: Confidence;
}

export interface DetectionSummary {
  rules: PolicyRule[];
  counts: Partial<Record<PolicyRule, number>>;
}

/* ------------------------------------------------------------------ */
/* Normalisation                                                       */
/* ------------------------------------------------------------------ */

/**
 * NFC, unify exotic spaces, drop zero-width and soft-hyphen characters (a common way to split a
 * number so a regex misses it), and collapse runs of spaces/tabs (pdf.js text runs often carry
 * their own spaces, which we join with another one).
 */
export function normalizeText(input: string): string {
  return input
    .normalize('NFC')
    .replace(/[​-‍⁠﻿­]/g, '')
    .replace(/[   -   　\t]/g, ' ')
    .replace(/ {2,}/g, ' ');
}

/** Distance (in characters) between a candidate and a context word for them to count as "near". */
const NEAR = 48;

interface Span {
  start: number;
  end: number;
}

function spans(re: RegExp, text: string): Span[] {
  const out: Span[] = [];
  re.lastIndex = 0;
  for (const m of text.matchAll(re)) {
    const start = m.index ?? 0;
    out.push({ start, end: start + m[0].length });
  }
  return out;
}

function isNear(c: Span, contexts: Span[]): boolean {
  for (const k of contexts) {
    if (k.end <= c.start && c.start - k.end <= NEAR) return true;
    if (c.end <= k.start && k.start - c.end <= NEAR) return true;
    if (k.start < c.end && c.start < k.end) return true;
  }
  return false;
}

/** `i` in Azerbaijani/Turkish text appears as i, I, İ (U+0130) and ı (U+0131). `/iu` does not fold İ. */
const I = '[iIİı]';

/* ------------------------------------------------------------------ */
/* Checksums                                                           */
/* ------------------------------------------------------------------ */

/** ISO 13616 MOD 97-10 on a compact, upper-case IBAN. */
export function ibanMod97(iban: string): boolean {
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]+$/.test(iban)) return false;
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let rem = 0;
  for (const ch of rearranged) {
    const code = ch.charCodeAt(0);
    const val = code >= 65 && code <= 90 ? String(code - 55) : ch;
    for (const d of val) rem = (rem * 10 + (d.charCodeAt(0) - 48)) % 97;
  }
  return rem === 1;
}

/** Luhn (ISO/IEC 7812-1) on a digit string. */
export function luhn(digits: string): boolean {
  if (!/^\d+$/.test(digits)) return false;
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

/**
 * VÖEN check digit: the ninth digit is the weighted sum of the first eight (weights 4 1 8 6 2 7 5 3)
 * mod 11; a remainder of 10 means no valid number. Same algorithm as python-stdnum (stdnum.az.voen).
 * The State Tax Service does not publish it, so a context-backed candidate is still reported when it fails.
 */
export function voenChecksumValid(voen: string): boolean {
  if (!/^\d{10}$/.test(voen)) return false;
  const weights = [4, 1, 8, 6, 2, 7, 5, 3];
  let sum = 0;
  for (let i = 0; i < 8; i++) sum += (voen.charCodeAt(i) - 48) * (weights[i] ?? 0);
  const check = sum % 11;
  return check < 10 && check === voen.charCodeAt(8) - 48;
}

/* ------------------------------------------------------------------ */
/* Detectors                                                           */
/* ------------------------------------------------------------------ */

/** FİN: 7 characters from the national alphabet (digits + Latin capitals without I and O), near a context word. */
const FIN_CANDIDATE = /(?<![\p{L}\p{N}])[0-9A-HJ-NP-Z]{7}(?![\p{L}\p{N}])/gu;
const FIN_CONTEXT = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:f${I}n(?:\\s*kod[u]?)?|p${I}n(?:\\s*kod[u]?)?|şəxsiyyət|şexsiyyet|ş\\.\\s?v\\.|personal\\s+${I}d(?:ent${I}f${I}cat${I}on)?(?:\\s+(?:number|code))?)(?![\\p{L}])`,
  'giu',
);

export function detectFin(text: string): Hit[] {
  const ctx = spans(FIN_CONTEXT, text);
  if (ctx.length === 0) return [];
  const hits: Hit[] = [];
  for (const m of text.matchAll(FIN_CANDIDATE)) {
    const tok = m[0];
    if (!/\d/.test(tok)) continue; // all-letter tokens are words, not FİNs
    const start = m.index ?? 0;
    if (isNear({ start, end: start + tok.length }, ctx)) hits.push({ rule: 'AZ_FIN', index: start, confidence: 'normal' });
  }
  return hits;
}

/**
 * VÖEN: 10 digits, the last 1 (legal entity) or 2 (individual). Written with a leading zero dropped it has 9.
 * Near a context word any candidate is reported (high confidence when the check digit holds).
 * Without one, only a number whose check digit holds is reported, and never one that looks like a
 * phone number (leading 0 or +).
 */
const VOEN_CANDIDATE = /(?<![\d+])\d{8,9}[12](?!\d)/g;
const VOEN_CONTEXT = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:v[öo]en|t${I}n|vergi\\s+ödəy${I}c${I}s${I}|taxpayer)(?![\\p{L}])`,
  'giu',
);

export function detectVoen(text: string): Hit[] {
  const ctx = spans(VOEN_CONTEXT, text);
  const hits: Hit[] = [];
  for (const m of text.matchAll(VOEN_CANDIDATE)) {
    const raw = m[0];
    const start = m.index ?? 0;
    const voen = raw.length === 9 ? `0${raw}` : raw;
    const valid = voenChecksumValid(voen);
    const near = ctx.length > 0 && isNear({ start, end: start + raw.length }, ctx);
    if (near) hits.push({ rule: 'AZ_VOEN', index: start, confidence: valid ? 'high' : 'normal' });
    else if (valid && raw.length === 10 && raw[0] !== '0') hits.push({ rule: 'AZ_VOEN', index: start, confidence: 'normal' });
  }
  return hits;
}

/** AZ IBAN: AZ + 2 check digits + 4-letter bank code + 20 alphanumerics, single spaces allowed; MOD 97-10 must pass. */
const IBAN_CANDIDATE = /(?<![A-Za-z0-9])AZ ?\d{2}(?: ?[A-Za-z0-9]){24}(?![A-Za-z0-9])/gi;

export function detectIban(text: string): Hit[] {
  const hits: Hit[] = [];
  for (const m of text.matchAll(IBAN_CANDIDATE)) {
    const compact = m[0].replace(/ /g, '').toUpperCase();
    if (!/^AZ\d{2}[A-Z]{4}[A-Z0-9]{20}$/.test(compact)) continue;
    if (!ibanMod97(compact)) continue;
    hits.push({ rule: 'AZ_IBAN', index: m.index ?? 0, confidence: 'high' });
  }
  return hits;
}

/** Payment card: 13–19 digits, optional single space/dash separators; Luhn must pass. */
const CARD_CANDIDATE = /(?<!\d[ -]?)\d(?:[ -]?\d){12,18}(?![ -]?\d)/g;

export function detectCard(text: string): Hit[] {
  const hits: Hit[] = [];
  for (const m of text.matchAll(CARD_CANDIDATE)) {
    const digits = m[0].replace(/[ -]/g, '');
    if (digits.length < 13 || digits.length > 19) continue;
    if (/^(\d)\1+$/.test(digits)) continue; // 0000…0 passes Luhn trivially
    if (!luhn(digits)) continue;
    hits.push({ rule: 'PAYMENT_CARD', index: m.index ?? 0, confidence: 'high' });
  }
  return hits;
}

/**
 * AZ phone: +994 / 994 / 0, then a two-digit operator or area code, then 7 digits
 * (separators: single space or dash, optional parentheses around the code).
 */
const PHONE_CODES = '(?:10|12|18|2[0-6]|36|50|51|55|60|70|77|99)';
const PHONE = new RegExp(
  `(?<!(?:\\d|\\+)[ -]?)(?:\\+994|994|0)[ -]?\\(?${PHONE_CODES}\\)?[ -]?\\d{3}[ -]?\\d{2}[ -]?\\d{2}(?![ -]?\\d)`,
  'g',
);

export function detectPhone(text: string): Hit[] {
  return [...text.matchAll(PHONE)].map((m) => ({ rule: 'AZ_PHONE' as const, index: m.index ?? 0, confidence: 'normal' as const }));
}

/** Secrecy markings, case-insensitive and Unicode-aware. Longer phrases first so each occurrence counts once. */
function phrase(words: string): string {
  return words
    .split(/\s+/)
    .map((w) => w.replace(/i/g, I))
    .join('\\s+');
}
const SECRECY = new RegExp(
  '(?<![\\p{L}\\p{N}])(?:' +
    [
      `${phrase('tam məxfi')}(?!l${I}[kyğ])`,
      `${phrase('xüsusi əhəmiyyətli')}`,
      `${phrase('xidməti istifadə üçün')}`,
      // "məxfi" with Azerbaijani suffixes (məxfidir, məxfiləşdirilmiş) but not "məxfilik" (privacy)
      `${phrase('məxfi')}(?!l${I}[kyğ])\\p{L}*`,
      `${phrase('konfidensial')}\\p{L}*`,
      `${phrase('strictly confidential')}(?![\\p{L}])`,
      `${phrase('confidential')}(?![\\p{L}])`,
      'совершенно\\s+секретно(?![\\p{L}])',
      'конфиденциально(?![\\p{L}])',
      'секретно(?![\\p{L}])',
    ].join('|') +
    ')',
  'giu',
);

export function detectSecrecy(text: string): Hit[] {
  return [...text.matchAll(SECRECY)].map((m) => ({ rule: 'SECRECY_MARKING' as const, index: m.index ?? 0, confidence: 'normal' as const }));
}

/* ------------------------------------------------------------------ */
/* Entry point                                                         */
/* ------------------------------------------------------------------ */

export function detectAll(raw: string): Hit[] {
  const text = normalizeText(raw);
  return [
    ...detectFin(text),
    ...detectVoen(text),
    ...detectIban(text),
    ...detectCard(text),
    ...detectPhone(text),
    ...detectSecrecy(text),
  ];
}

/** Rule ids (in contract order) and counts. Nothing else leaves the frame. */
export function summarize(hits: Hit[]): DetectionSummary {
  const counts: Partial<Record<PolicyRule, number>> = {};
  for (const h of hits) counts[h.rule] = (counts[h.rule] ?? 0) + 1;
  const rules = POLICY_RULES.filter((r) => (counts[r] ?? 0) > 0);
  return { rules, counts };
}
