/**
 * Configuration, read once and validated at boot. The API refuses to start when a required
 * variable is missing or the object-store credentials are the RustFS defaults.
 */
export interface AppConfig {
  port: number;
  nodeEnv: string;
  databaseUrl: string;
  oidc: { issuer: string; jwksUrl: string; audience: string; azp: string[] };
  s3: {
    internalEndpoint: string;
    publicEndpoint: string;
    bucket: string;
    accessKey: string;
    secretKey: string;
  };
  appOrigin: string;
  watermarkKey: Buffer;
  /** Ed25519 seed (32 bytes) that signs key transparency log entries. */
  transparencyKey: Buffer;
  /** Sweep interval in ms; 0 disables the timer (tests call the sweep directly). */
  sweepIntervalMs: number;
  /** Ciphertext bytes one user may hold in live (not deleted) transfers; reserved at create time. */
  userQuotaBytes: number;
  /** Content-free notification mail; null when SMTP_URL is unset (notifications off). */
  smtp: { url: string; from: string } | null;
  /** External audit anchors: write-once bucket, interval (0 = manual only), optional mailbox. */
  anchor: { bucket: string; intervalMs: number; mailTo: string | null };
  /** The organisation's sandbox (POST /submit, GET /result/:id); null when SANDBOX_URL is unset (detonation off). */
  sandboxUrl: string | null;
}

export const DEFAULT_MAIL_FROM = 'Seyf <no-reply@seyf.localhost>';

function smtpConfig(env: NodeJS.ProcessEnv): AppConfig['smtp'] {
  if (!env.SMTP_URL?.trim()) return null;
  const smtpUrl = url(env, 'SMTP_URL', ['smtp:', 'smtps:']);
  const from = env.MAIL_FROM?.trim() || DEFAULT_MAIL_FROM;
  if (/[\u0000-\u001f\u007f]/.test(from) || from.length > 200) throw new ConfigError('MAIL_FROM must be one line of at most 200 characters');
  return { url: smtpUrl, from };
}

export const DEFAULT_USER_QUOTA_BYTES = 2 * 1024 * 1024 * 1024;

function positiveInt(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  if (!/^[1-9][0-9]{0,15}$/.test(raw)) throw new ConfigError(`${name} must be a positive integer`);
  const n = Number(raw);
  if (!Number.isSafeInteger(n)) throw new ConfigError(`${name} must be a positive integer`);
  return n;
}

export const APP_CONFIG = Symbol('APP_CONFIG');

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

const DEFAULT_STORE_SECRET = 'rustfsadmin';

function req(env: NodeJS.ProcessEnv, name: string): string {
  const v = env[name];
  if (v === undefined || v.trim() === '') throw new ConfigError(`missing required environment variable ${name}`);
  return v.trim();
}

/** Comma-separated OIDC client ids (e.g. "seyf-web,seyf-windows"). */
function clientIds(env: NodeJS.ProcessEnv, name: string): string[] {
  const ids = req(env, name).split(',').map((s) => s.trim());
  if (ids.some((id) => !/^[A-Za-z0-9._-]{1,64}$/.test(id))) throw new ConfigError(`${name} must be a comma-separated list of client ids`);
  return [...new Set(ids)];
}

function url(env: NodeJS.ProcessEnv, name: string, protocols: string[]): string {
  const v = req(env, name);
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    throw new ConfigError(`${name} is not a valid URL`);
  }
  if (!protocols.includes(u.protocol)) throw new ConfigError(`${name} must use ${protocols.join(' or ')}`);
  return v;
}

export function decodeWatermarkKey(v: string): Buffer {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(v) || v.length % 4 !== 0) {
    throw new ConfigError('WATERMARK_KEY must be standard base64');
  }
  const key = Buffer.from(v, 'base64');
  if (key.length < 32) throw new ConfigError('WATERMARK_KEY must decode to at least 32 bytes');
  return key;
}

export function loadConfig(env: NodeJS.ProcessEnv): AppConfig {
  const portRaw = env.PORT?.trim() || '3000';
  const port = Number(portRaw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new ConfigError('PORT is invalid');

  const accessKey = req(env, 'S3_ACCESS_KEY');
  const secretKey = req(env, 'S3_SECRET_KEY');
  if (accessKey === DEFAULT_STORE_SECRET || secretKey === DEFAULT_STORE_SECRET) {
    throw new ConfigError('S3 credentials are the RustFS defaults; refusing to boot');
  }

  return {
    port,
    nodeEnv: env.NODE_ENV?.trim() || 'production',
    databaseUrl: url(env, 'DATABASE_URL', ['postgres:', 'postgresql:']),
    oidc: {
      issuer: req(env, 'OIDC_ISSUER'),
      jwksUrl: url(env, 'OIDC_JWKS_URL', ['http:', 'https:']),
      audience: req(env, 'OIDC_AUDIENCE'),
      azp: clientIds(env, 'OIDC_AZP'),
    },
    s3: {
      internalEndpoint: url(env, 'S3_INTERNAL_ENDPOINT', ['http:', 'https:']),
      publicEndpoint: url(env, 'S3_PUBLIC_ENDPOINT', ['http:', 'https:']),
      bucket: req(env, 'S3_BUCKET'),
      accessKey,
      secretKey,
    },
    appOrigin: url(env, 'APP_ORIGIN', ['http:', 'https:']),
    watermarkKey: decodeWatermarkKey(req(env, 'WATERMARK_KEY')),
    transparencyKey: decodeSeed(req(env, 'TRANSPARENCY_SIGNING_KEY')),
    sweepIntervalMs: 60_000,
    userQuotaBytes: positiveInt(env, 'USER_QUOTA_BYTES', DEFAULT_USER_QUOTA_BYTES),
    smtp: smtpConfig(env),
    anchor: anchorConfig(env),
    sandboxUrl: env.SANDBOX_URL?.trim() ? url(env, 'SANDBOX_URL', ['http:', 'https:']).replace(/\/+$/, '') : null,
  };
}

function decodeSeed(v: string): Buffer {
  if (!/^[A-Za-z0-9+/]{43}=$/.test(v)) throw new ConfigError('TRANSPARENCY_SIGNING_KEY must be 32 bytes of standard base64');
  return Buffer.from(v, 'base64');
}

function anchorConfig(env: NodeJS.ProcessEnv): AppConfig['anchor'] {
  const raw = env.AUDIT_ANCHOR_INTERVAL_S?.trim() || '600';
  if (!/^(0|[1-9][0-9]{0,6})$/.test(raw)) throw new ConfigError('AUDIT_ANCHOR_INTERVAL_S must be 0 or a positive integer');
  const bucket = env.S3_ANCHOR_BUCKET?.trim() || 'seyf-anchors';
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)) throw new ConfigError('S3_ANCHOR_BUCKET is not a valid bucket name');
  const mailTo = env.AUDIT_ANCHOR_MAIL_TO?.trim() || null;
  if (mailTo && !/^[^\s@<>]+@[^\s@<>]+$/.test(mailTo)) throw new ConfigError('AUDIT_ANCHOR_MAIL_TO must be one e-mail address');
  return { bucket, intervalMs: Number(raw) * 1000, mailTo };
}
