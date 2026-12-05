/**
 * Content-free "you have a new file" mail, sent after a transfer is completed.
 *
 * What a message may contain: the sender's display name and e-mail, the label, the expiry time
 * and a link to the transfer in the app. What it never contains: the file name, type, size or
 * content (the server does not have the first three in the clear, and never the content), the
 * policy verdict or rule ids.
 *
 * Delivery is best effort. A failure never fails the transfer and is logged as a count only,
 * with no addresses, names or ids. Not audited: the audit log already holds TRANSFER_COMPLETED,
 * and a mail being handed to the SMTP server says nothing about whether anyone read it.
 */
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Label } from '@seyf/contracts';
import { APP_CONFIG, type AppConfig } from '../platform/config.js';
import { Db } from '../platform/db.js';
import { headerSafe, Mailer, type MailMessage } from '../platform/mailer.js';

const LABEL_TITLE: Record<Label, string> = {
  public: 'Public',
  internal: 'Internal',
  confidential: 'Confidential',
  'strictly-confidential': 'Strictly confidential',
};

export interface CompletedTransfer {
  id: string;
  label: Label;
  expiresAt: Date;
  senderName: string;
  senderEmail: string;
}

function utc(d: Date): string {
  return `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

export function newTransferMessage(t: CompletedTransfer, to: string, appOrigin: string): MailMessage {
  const sender = headerSafe(t.senderName || t.senderEmail, 120);
  const link = `${appOrigin.replace(/\/+$/, '')}/t/${t.id}`;
  return {
    to,
    subject: `New file from ${sender} in Seyf`,
    text: [
      `${sender} (${headerSafe(t.senderEmail, 320)}) sent you a file in Seyf.`,
      '',
      `Label: ${LABEL_TITLE[t.label]}`,
      `Available until: ${utc(t.expiresAt)}`,
      '',
      `Open it in Seyf: ${link}`,
      '',
      'The file and its name are encrypted for you. This message does not contain them.',
      'If you did not expect a file from this person, do not open it and tell your security team.',
    ].join('\n'),
  };
}

export function approvalRequestMessage(t: CompletedTransfer, to: string, appOrigin: string): MailMessage {
  const sender = headerSafe(t.senderName || t.senderEmail, 120);
  return {
    to,
    subject: `Approval needed for a file from ${sender} in Seyf`,
    text: [
      `${sender} (${headerSafe(t.senderEmail, 320)}) wants to send a ${LABEL_TITLE[t.label]} file in Seyf.`,
      'The recipients cannot open it until a second person approves it.',
      '',
      `Available until: ${utc(t.expiresAt)}`,
      '',
      `Review it in Seyf: ${appOrigin.replace(/\/+$/, '')}/approvals`,
      '',
      'You see the label, the recipients and the size, never the file or its name.',
    ].join('\n'),
  };
}

@Injectable()
export class TransferNotifications {
  private readonly log = new Logger('Notify');

  constructor(
    private readonly db: Db,
    private readonly mailer: Mailer,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** Never throws. Returns how many messages were handed to the mail server. */
  async transferCompleted(t: CompletedTransfer, ownerId: string): Promise<number> {
    return this.deliver(
      t,
      `SELECT u.email FROM recipient r JOIN app_user u ON u.id = r.user_id
        WHERE r.transfer_id = $1 AND r.user_id <> $2 AND r.revoked_at IS NULL AND r.sealed_key IS NOT NULL
        ORDER BY r.position`,
      [t.id, ownerId],
      newTransferMessage,
    );
  }

  async approvalRequested(t: CompletedTransfer, ownerId: string): Promise<number> {
    return this.deliver(
      t,
      'SELECT email FROM app_user WHERE is_approver AND id <> $1 ORDER BY email',
      [ownerId],
      approvalRequestMessage,
    );
  }

  private async deliver(
    t: CompletedTransfer,
    sql: string,
    params: unknown[],
    message: (t: CompletedTransfer, to: string, appOrigin: string) => MailMessage,
  ): Promise<number> {
    if (!this.mailer.enabled) return 0;
    let sent = 0;
    let failed = 0;
    try {
      const r = await this.db.query<{ email: string }>(sql, params);
      for (const row of r.rows) {
        try {
          await this.mailer.send(message(t, row.email, this.config.appOrigin));
          sent++;
        } catch {
          failed++;
        }
      }
    } catch {
      this.log.warn('notification lookup failed');
      return sent;
    }
    if (failed > 0) this.log.warn(`notification delivery failed for ${failed} recipient(s)`);
    return sent;
  }
}
