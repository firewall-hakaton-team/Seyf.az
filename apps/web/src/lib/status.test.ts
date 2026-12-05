import type { InboxItem, SentItem } from '@seyf/contracts';
import { describe, expect, it } from 'vitest';
import { inboxStatus, sentStatus } from './status';

const NOW = Date.parse('2026-12-06T12:00:00Z');
const later = (h: number) => new Date(NOW + h * 3_600_000).toISOString();

const inbox = (o: Partial<InboxItem> = {}): InboxItem =>
  ({
    transferId: 't1',
    senderId: 'u1',
    senderEmail: 'a@x.az',
    senderDisplayName: 'A',
    label: 'internal',
    createdAt: later(-1),
    expiresAt: later(72),
    maxOpens: 3,
    opensUsed: 0,
    revoked: false,
    approval: null,
    openable: true,
    ...o,
  }) as InboxItem;

const sent = (o: Partial<SentItem> = {}): SentItem =>
  ({
    transferId: 't1',
    label: 'internal',
    createdAt: later(-1),
    expiresAt: later(72),
    completed: true,
    deleted: false,
    verdict: 'clean',
    receiptRequested: false,
    approval: null,
    recipients: [{ userId: 'u2', email: 'b@x.az', displayName: 'B', maxOpens: 3, opensUsed: 0, lastOpenAt: null, revokedAt: null, receiptSigned: false }],
    guests: [],
    ...o,
  }) as SentItem;

describe('inboxStatus', () => {
  it('maps each state', () => {
    expect(inboxStatus(inbox(), NOW).status).toBe('ready');
    expect(inboxStatus(inbox({ revoked: true }), NOW).status).toBe('ended');
    expect(inboxStatus(inbox({ approval: 'pending' }), NOW).status).toBe('waiting');
    expect(inboxStatus(inbox({ expiresAt: later(-1) }), NOW).status).toBe('ended');
    expect(inboxStatus(inbox({ expiresAt: later(5) }), NOW).status).toBe('expiring');
    expect(inboxStatus(inbox({ opensUsed: 1 }), NOW).text).toBe('Opened, 2 opens left');
    expect(inboxStatus(inbox({ opensUsed: 3 }), NOW).status).toBe('opened');
  });
});

describe('sentStatus', () => {
  it('maps each state', () => {
    expect(sentStatus(sent(), NOW)).toEqual({ status: 'shared', text: 'Shared with 1 recipient' });
    expect(sentStatus(sent({ completed: false }), NOW).status).toBe('pending');
    expect(sentStatus(sent({ deleted: true }), NOW).status).toBe('ended');
    expect(sentStatus(sent({ verdict: 'flagged' }), NOW).status).toBe('flagged');
    expect(sentStatus(sent({ approval: { state: 'pending', decidedAt: null, reason: null } }), NOW).status).toBe('waiting');
    const r = sent().recipients[0]!;
    expect(sentStatus(sent({ recipients: [{ ...r, opensUsed: 1, receiptSigned: true }] }), NOW).text).toBe('Opened by 1 of 1, receipt signed');
    expect(sentStatus(sent({ recipients: [{ ...r, revokedAt: later(-1) }] }), NOW).status).toBe('ended');
  });
});
