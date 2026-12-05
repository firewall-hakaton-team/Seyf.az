import {
  LABEL_RULES,
  type Label,
  type OverrideReason,
  type RejectReason,
  type PolicyRule,
  type Verdict,
} from '@seyf/contracts';
import { formatHours } from './format';

export const LABEL_INFO: Record<Label, { title: string; blurb: string }> = {
  public: { title: 'Public', blurb: 'May leave the company.' },
  internal: { title: 'Internal', blurb: 'Staff only. The default.' },
  confidential: { title: 'Confidential', blurb: 'Personal or financial data. Watermarked.' },
  'strictly-confidential': { title: 'Strictly confidential', blurb: 'Board, legal, security. One open, one day.' },
};

/** Human-readable consequences of a label, derived from LABEL_RULES (never hard-coded twice). */
export function labelImplications(label: Label): string[] {
  const r = LABEL_RULES[label];
  return [
    `Expires within ${formatHours(r.maxExpiryHours)}`,
    r.maxOpensMax === 1 ? 'Opened once per recipient' : `Up to ${r.maxOpensMax} opens per recipient`,
    r.watermark ? 'PDF, DOCX and XLSX watermarked with the viewer’s identity' : 'No watermark',
    r.acceptsFlagged && r.acceptsNotScanned
      ? 'Accepts files the policy check flagged or could not read'
      : !r.acceptsFlagged && !r.acceptsNotScanned
        ? 'Flagged or unread files need a stated reason'
        : r.acceptsFlagged
          ? 'Unread files need a stated reason'
          : 'Flagged files need a stated reason',
  ];
}

export const RULE_INFO: Record<PolicyRule, { name: string; hint: string }> = {
  AZ_FIN: { name: 'Personal ID (FİN)', hint: '7-character personal identification code near “FİN”' },
  AZ_VOEN: { name: 'Taxpayer ID (VÖEN)', hint: '10-digit taxpayer number with a valid check digit, or near “VÖEN”' },
  AZ_IBAN: { name: 'Bank account (AZ IBAN)', hint: 'Azerbaijani IBAN with a valid check digit' },
  PAYMENT_CARD: { name: 'Payment card number', hint: '13 to 19 digits passing the Luhn check' },
  AZ_PHONE: { name: 'Phone number', hint: 'Azerbaijani mobile or landline number' },
  SECRECY_MARKING: { name: 'Secrecy marking', hint: '“Məxfi”, “Konfidensial”, “Confidential” and similar' },
};

export const OVERRIDE_INFO: Record<OverrideReason, string> = {
  'business-need-approved': 'Business need, approved by my manager',
  'false-positive': 'False positive: the file does not contain this data',
  'recipient-authorised': 'The recipient is authorised to receive this data',
};

export const REJECT_INFO: Record<RejectReason, string> = {
  'wrong-recipient': 'Wrong recipient',
  'wrong-label': 'Wrong label for this file',
  'not-authorised': 'The sender is not authorised to send this',
  'needs-more-information': 'Needs more information from the sender',
};

export const VERDICT_INFO: Record<Verdict, { title: string; tone: 'ok' | 'warn' | 'neutral' }> = {
  clean: { title: 'No sensitive data found', tone: 'ok' },
  flagged: { title: 'Sensitive data found', tone: 'warn' },
  'not-scanned': { title: 'Not scanned', tone: 'neutral' },
};

export const EXPIRY_PRESETS_H = [1, 4, 24, 72, 168, 336, 720];

export function expiryChoices(label: Label): number[] {
  const max = LABEL_RULES[label].maxExpiryHours;
  const list = EXPIRY_PRESETS_H.filter((h) => h <= max);
  return list.includes(max) ? list : [...list, max];
}
