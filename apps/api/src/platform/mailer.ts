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

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (v: string) => v.replace(/[&<>"']/g, (c) => ESC[c]!);

/**
 * The HTML alternative of a plain-text notification: the same words, escaped, with https links made
 * clickable. No images, no remote resources, no scripts: nothing in it can call home.
 */
export function htmlBody(text: string): string {
  const body = text
    .split(/(https:\/\/[^\s<>"']+)/)
    .map((part, i) => (i % 2 === 1 ? `<a href="${esc(part)}">${esc(part)}</a>` : esc(part)))
    .join('')
    .replace(/\r?\n/g, '<br>\n');
  return (
    '<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><title>Seyf</title></head>\n' +
    `<body><p style="font-family: Arial, sans-serif; font-size: 14px; line-height: 1.5;">\n${body}\n</p></body></html>\n`
  );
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
      html: htmlBody(msg.text),
      // RFC 3834: no out-of-office or other automatic replies to a notification
      headers: { 'Auto-Submitted': 'auto-generated', 'X-Auto-Response-Suppress': 'All' },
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
