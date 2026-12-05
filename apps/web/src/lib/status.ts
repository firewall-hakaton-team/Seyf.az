/** Seyf file status: one shield icon per state, shown in the Explorer's Status column. */
import type { InboxItem, SentItem } from '@seyf/contracts';
import { isFinished, type DriveItem, type UploadTask } from './storage';

export const SEYF_STATUSES = ['stored', 'pending', 'syncing', 'ready', 'shared', 'opened', 'expiring', 'waiting', 'flagged', 'ended'] as const;
export type SeyfStatus = (typeof SEYF_STATUSES)[number];

export interface StatusView {
  status: SeyfStatus;
  /** One line for this item, shown as the tooltip and in the details pane. */
  text: string;
}

/** What each icon means. Shown in the legend. */
export const STATUS_INFO: Record<SeyfStatus, { label: string; help: string }> = {
  stored: { label: 'Encrypted and stored', help: 'Encrypted in your browser. The server holds only ciphertext it cannot read.' },
  pending: { label: 'Not uploaded yet', help: 'Encrypted locally, but the upload has not finished. Nobody can open it yet.' },
  syncing: { label: 'Uploading', help: 'Encrypted pieces are being uploaded right now.' },
  ready: { label: 'Ready to open', help: 'Sealed to your key. Only this browser can open it.' },
  shared: { label: 'Shared securely', help: 'Sealed to each recipient’s key. Nobody has opened it yet.' },
  opened: { label: 'Opened', help: 'The file was opened by its recipient.' },
  expiring: { label: 'Expires soon', help: 'The link stops working within 24 hours.' },
  waiting: { label: 'Waiting for approval', help: 'A strictly confidential transfer needs an approver before it can be opened.' },
  flagged: { label: 'Policy flagged', help: 'The policy check found sensitive data (for example a FIN or IBAN) and the sender gave a reason.' },
  ended: { label: 'Ended', help: 'Expired, used up, revoked or deleted. The key is no longer released.' },
};

const DAY = 86_400_000;

const ms = (iso: string) => new Date(iso).getTime();

export function inboxStatus(i: InboxItem, now: number): StatusView {
  if (i.revoked) return { status: 'ended', text: 'Access revoked by the sender' };
  if (i.approval === 'rejected') return { status: 'ended', text: 'Rejected by the approver' };
  if (i.approval === 'pending') return { status: 'waiting', text: 'Waiting for approval' };
  if (ms(i.expiresAt) <= now) return { status: 'ended', text: 'Expired' };
  const left = i.maxOpens - i.opensUsed;
  if (left <= 0) return { status: 'opened', text: 'Opened, no opens left' };
  if (!i.openable) return { status: 'ended', text: 'Not available' };
  if (ms(i.expiresAt) - now < DAY) return { status: 'expiring', text: 'Ready to open, expires within 24 hours' };
  if (i.opensUsed > 0) return { status: 'opened', text: `Opened, ${left} ${left === 1 ? 'open' : 'opens'} left` };
  return { status: 'ready', text: 'Ready to open' };
}

export function sentStatus(s: SentItem, now: number): StatusView {
  if (s.deleted) return { status: 'ended', text: 'Ended, key no longer released' };
  if (!s.completed) return { status: 'pending', text: 'Upload not finished' };
  if (s.approval?.state === 'rejected') return { status: 'ended', text: 'Rejected by the approver' };
  if (s.approval?.state === 'pending') return { status: 'waiting', text: 'Waiting for approval' };
  if (ms(s.expiresAt) <= now) return { status: 'ended', text: 'Expired' };
  const people = s.recipients.filter((r) => r.revokedAt === null);
  const guests = s.guests.filter((g) => g.revokedAt === null && g.lockedAt === null);
  if (people.length === 0 && guests.length === 0) return { status: 'ended', text: 'All recipients revoked' };
  const opened = people.filter((r) => r.opensUsed > 0).length + guests.filter((g) => g.opensUsed > 0).length;
  const total = people.length + guests.length;
  if (opened > 0) {
    const signed = people.some((r) => r.receiptSigned);
    return { status: 'opened', text: `Opened by ${opened} of ${total}${signed ? ', receipt signed' : ''}` };
  }
  if (ms(s.expiresAt) - now < DAY) return { status: 'expiring', text: 'Not opened yet, expires within 24 hours' };
  if (s.verdict === 'flagged') return { status: 'flagged', text: 'Policy flagged, sent with a reason' };
  return { status: 'shared', text: `Shared with ${total} ${total === 1 ? 'recipient' : 'recipients'}` };
}

const ACTIVE = new Set(['preparing', 'uploading', 'verifying']);

/** Folders have no status. */
export function driveStatus(item: DriveItem, upload: UploadTask | undefined, folder: boolean): StatusView | null {
  if (folder) return null;
  if (upload && ACTIVE.has(upload.state)) {
    const pct = upload.chunks > 0 ? Math.round((upload.stored / upload.chunks) * 100) : 0;
    return { status: 'syncing', text: `Uploading, ${pct}%` };
  }
  if (!isFinished(item)) return { status: 'pending', text: 'Upload not finished' };
  if (item.key === null) return { status: 'ended', text: 'Cannot be decrypted with your key' };
  return { status: 'stored', text: 'Encrypted and stored' };
}
