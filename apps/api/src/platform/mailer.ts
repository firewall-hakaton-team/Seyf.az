/**
 * Outgoing mail. Only content-free notifications are ever sent: names, labels, times and links
 * to the app. File names, sizes and content are encrypted or private and never reach this module.
 */
import { createTransport, type Transporter } from 'nodemailer';
import type { AppConfig } from './config.js';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
}

export abstract class Mailer {
  /** false when SMTP is not configured; callers skip the work entirely */
  abstract readonly enabled: boolean;
  abstract send(msg: MailMessage): Promise<void>;
}

/** Strip control characters (header injection) and cap the length of one header value. */
export function headerSafe(v: string, max = 200): string {
  return v.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
}

export class SmtpMailer extends Mailer {
  readonly enabled = true;
  private readonly transport: Transporter;

  constructor(private readonly smtp: NonNullable<AppConfig['smtp']>) {
    super();
    const u = new URL(smtp.url);
    const secure = u.protocol === 'smtps:';
    this.transport = createTransport({
      host: u.hostname,
      port: u.port ? Number(u.port) : secure ? 465 : 587,
      secure,
      auth: u.username ? { user: decodeURIComponent(u.username), pass: decodeURIComponent(u.password) } : undefined,
      // A slow or absent mail server must never hold a request for long.
      connectionTimeout: 5_000,
      greetingTimeout: 5_000,
      socketTimeout: 10_000,
      disableFileAccess: true,
      disableUrlAccess: true,
      logger: false,
    });
  }

  async send(msg: MailMessage): Promise<void> {
    await this.transport.sendMail({
      from: this.smtp.from,
      to: headerSafe(msg.to, 320),
      subject: headerSafe(msg.subject),
      text: msg.text,
    });
  }
}

export class DisabledMailer extends Mailer {
  readonly enabled = false;
  async send(): Promise<void> {}
}

/** Test double: keeps every message in memory. */
export class InMemoryMailer extends Mailer {
  readonly enabled = true;
  readonly sent: MailMessage[] = [];
  failNext = 0;
  async send(msg: MailMessage): Promise<void> {
    if (this.failNext > 0) {
      this.failNext--;
      throw new Error('simulated SMTP failure');
    }
    this.sent.push(msg);
  }
}
