import { randomBytes, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { CreateTransferRequest, Label, OverrideReason, PolicyRule, Verdict } from '@seyf/contracts';
import sodium from 'libsodium-wrappers';
import pg from 'pg';
import request from 'supertest';
import { inject } from 'vitest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';
import { TokenRejected, TokenVerifier, type VerifiedClaims } from '../src/identity/token-verifier';
import { APP_CONFIG, type AppConfig } from '../src/platform/config';
import { SafeLogger } from '../src/platform/logger';
import { InMemoryMailer, Mailer } from '../src/platform/mailer';
import { InMemoryObjectStore, ObjectStore } from '../src/platform/object-store';
import { AnchorStore, InMemoryAnchorStore } from '../src/platform/anchor-store';

/** Issues opaque test tokens for given claims; accepts nothing else. */
export class FakeTokenVerifier extends TokenVerifier {
  private readonly tokens = new Map<string, VerifiedClaims>();
  issue(claims: VerifiedClaims): string {
    const t = `test.${randomBytes(24).toString('hex')}`;
    this.tokens.set(t, claims);
    return t;
  }
  async verify(token: string): Promise<VerifiedClaims> {
    const c = this.tokens.get(token);
    if (!c) throw new TokenRejected('unknown test token');
    return c;
  }
}

export interface TestCtx {
  app: INestApplication;
  http: ReturnType<INestApplication['getHttpServer']>;
  verifier: FakeTokenVerifier;
  store: InMemoryObjectStore;
  anchors: InMemoryAnchorStore;
  mailer: InMemoryMailer;
  owner: pg.Pool;
  api: pg.Pool;
  logs: string[];
  config: AppConfig;
  close(): Promise<void>;
}

export function testConfig(): AppConfig {
  return {
    port: 0,
    nodeEnv: 'test',
    databaseUrl: inject('apiUrl'),
    oidc: { issuer: 'https://auth.test/realms/seyf', jwksUrl: 'http://127.0.0.1:1/certs', audience: 'seyf-api', azp: ['seyf-web'] },
    s3: {
      internalEndpoint: 'http://127.0.0.1:1',
      publicEndpoint: 'https://s3.test',
      bucket: 'seyf-objects',
      accessKey: 'test-access',
      secretKey: 'test-secret-key',
    },
    appOrigin: 'https://seyf.test',
    watermarkKey: randomBytes(32),
    // One key for every test app: test files share the database, so the log spans them.
    transparencyKey: Buffer.alloc(32, 7),
    sweepIntervalMs: 0,
    userQuotaBytes: 2 * 1024 * 1024 * 1024,
    smtp: null,
    anchor: { bucket: 'seyf-anchors', intervalMs: 0, mailTo: 'compliance@seyf.test' },
    sandboxUrl: null,
  };
}

export async function createTestApp(): Promise<TestCtx> {
  await sodium.ready;
  const verifier = new FakeTokenVerifier();
  const store = new InMemoryObjectStore();
  const anchors = new InMemoryAnchorStore();
  const mailer = new InMemoryMailer();
  const logs: string[] = [];
  const config = testConfig();
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(APP_CONFIG)
    .useValue(config)
    .overrideProvider(TokenVerifier)
    .useValue(verifier)
    .overrideProvider(ObjectStore)
    .useValue(store)
    .overrideProvider(AnchorStore)
    .useValue(anchors)
    .overrideProvider(Mailer)
    .useValue(mailer)
    .compile();
  const app = moduleRef.createNestApplication({
    bodyParser: false,
    logger: new SafeLogger((_level, line) => logs.push(line)),
  });
  configureApp(app);
  await app.init();
  const owner = new pg.Pool({ connectionString: inject('ownerUrl'), max: 4 });
  const api = new pg.Pool({ connectionString: inject('apiUrl'), max: 4 });
  return {
    app,
    http: app.getHttpServer(),
    verifier,
    store,
    anchors,
    mailer,
    owner,
    api,
    logs,
    config,
    async close() {
      await app.close();
      await owner.end();
      await api.end();
    },
  };
}

/* ------------------------------ users and keys ------------------------------ */

export interface TestUser {
  id: string;
  email: string;
  token: string;
  roles: string[];
  edPk: Uint8Array;
  edSk: Uint8Array;
  xPk: Uint8Array;
  xSk: Uint8Array;
}

const enc = (s: string) => new TextEncoder().encode(s);
export const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64');
export const uuidBytes = (u: string) => Buffer.from(u.replace(/-/g, ''), 'hex');

export function makeUser(ctx: TestCtx, name: string, roles: string[] = []): TestUser {
  const id = randomUUID();
  const email = `${name}.${id.slice(0, 8)}@seyf.local`;
  const token = ctx.verifier.issue({ sub: id, email, displayName: `${name} ${id.slice(0, 4)}`, roles });
  const ed = sodium.crypto_sign_keypair();
  const x = sodium.crypto_box_keypair();
  return { id, email, token, roles, edPk: ed.publicKey, edSk: ed.privateKey, xPk: x.publicKey, xSk: x.privateKey };
}

export function keyRecord(u: Pick<TestUser, 'id' | 'edPk' | 'xPk' | 'edSk'>, userIdInRecord = u.id) {
  const created = Buffer.alloc(8);
  created.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 1000)));
  const kr = Buffer.concat([Buffer.from(enc('seyf/v1/keyrecord\n')), uuidBytes(userIdInRecord), u.edPk, u.xPk, created]);
  const sig = sodium.crypto_sign_detached(kr, u.edSk);
  return { keyRecord: b64(kr), krSig: b64(sig), backup: b64(sodium.randombytes_buf(104)) };
}

export const auth = (u: { token: string }) => ({ Authorization: `Bearer ${u.token}` });

export async function enroll(ctx: TestCtx, u: TestUser) {
  const r = await request(ctx.http).post('/api/keys').set(auth(u)).send(keyRecord(u));
  if (r.status !== 201) throw new Error(`enroll failed ${r.status} ${JSON.stringify(r.body)}`);
}

export async function newEnrolledUser(ctx: TestCtx, name: string, roles: string[] = []) {
  const u = makeUser(ctx, name, roles);
  await enroll(ctx, u);
  return u;
}

/* ------------------------------ transfers ------------------------------ */

export interface TransferOpts {
  transferId?: string;
  label?: Label;
  maxOpens?: number;
  expiresAt?: string;
  ctLen?: number;
  verdict?: Verdict;
  verdictRules?: PolicyRule[];
  override?: { reason: OverrideReason };
  /** mutate the manifest object before it is serialised and signed */
  mutateManifest?: (m: Record<string, unknown>) => void;
  signer?: Uint8Array;
  requestReceipt?: boolean;
  parts?: number[];
}

export function isoIn(ms: number): string {
  return new Date(Date.now() + ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export function buildTransfer(sender: TestUser, recipients: TestUser[], o: TransferOpts = {}): CreateTransferRequest {
  const transferId = o.transferId ?? randomUUID();
  const label = o.label ?? 'confidential';
  const maxOpens = o.maxOpens ?? 1;
  const expiresAt = o.expiresAt ?? isoIn(3_600_000);
  const ctLen = o.ctLen ?? (o.parts ? o.parts.reduce((a, b) => a + b, 0) : 1024);
  const K = sodium.randombytes_buf(32);
  const manifestObj: Record<string, unknown> = {
    v: o.parts ? 2 : 1,
    suite: 'seyf-v1',
    transfer_id: transferId,
    created_at: isoIn(0),
    expires_at: expiresAt,
    max_opens: maxOpens,
    label,
    sender: { id: sender.id, ed_pk: b64(sender.edPk) },
    recipients: recipients.map((r) => ({ id: r.id, x_fp: b64(sodium.randombytes_buf(32)) })),
    chunk_size: 65536,
    ct_len: ctLen,
    ...(o.parts ? { parts: o.parts } : {}),
    ct_hash: b64(sodium.randombytes_buf(32)),
    meta_hash: b64(sodium.randombytes_buf(32)),
    key_commit: b64(sodium.randombytes_buf(32)),
  };
  o.mutateManifest?.(manifestObj);
  const manifest = Buffer.from(JSON.stringify(manifestObj), 'utf8');
  const sig = sodium.crypto_sign_detached(Buffer.concat([Buffer.from('seyf/v1/manifest\n'), manifest]), o.signer ?? sender.edSk);
  return {
    transferId,
    manifest: b64(manifest),
    manifestSig: b64(sig),
    metaCt: b64(sodium.randombytes_buf(80)),
    ctLen,
    label,
    expiresAt,
    maxOpens,
    verdict: o.verdict ?? 'clean',
    verdictRules: o.verdictRules ?? [],
    ...(o.override ? { override: o.override } : {}),
    ...(o.requestReceipt !== undefined ? { requestReceipt: o.requestReceipt } : {}),
    recipients: recipients.map((r) => ({
      userId: r.id,
      sealedKey: b64(
        sodium.crypto_box_seal(Buffer.concat([Buffer.from([1]), uuidBytes(transferId), uuidBytes(r.id), K]), r.xPk),
      ),
    })),
  };
}

export function objectKeyFromUrl(url: string): string {
  const m = /^memory:\/\/put\/([0-9a-f-]{36})\?/.exec(url);
  if (!m) throw new Error('unexpected upload url');
  return m[1]!;
}

/** Create, "upload" and complete a transfer; returns the transfer id and object key. */
export async function sendTransfer(ctx: TestCtx, sender: TestUser, recipients: TestUser[], o: TransferOpts = {}) {
  const body = buildTransfer(sender, recipients, o);
  const r = await request(ctx.http).post('/api/transfers').set(auth(sender)).send(body);
  if (r.status !== 201) throw new Error(`create failed ${r.status} ${JSON.stringify(r.body)}`);
  const objectKey = objectKeyFromUrl(r.body.upload.url);
  ctx.store.put(objectKey, Buffer.alloc(body.ctLen, 7));
  const c = await request(ctx.http).post(`/api/transfers/${body.transferId}/complete`).set(auth(sender));
  if (c.status !== 200) throw new Error(`complete failed ${c.status} ${JSON.stringify(c.body)}`);
  return { transferId: body.transferId, objectKey, body };
}

export async function approveTransfer(ctx: TestCtx, approver: TestUser, transferId: string) {
  const r = await request(ctx.http).post(`/api/approvals/${transferId}/approve`).set(auth(approver));
  if (r.status !== 204) throw new Error(`approve failed ${r.status} ${JSON.stringify(r.body)}`);
}

/* ------------------------------ database snapshots ------------------------------ */

const TABLES = [
  'app_user',
  'user_key',
  'key_transparency',
  'transfer',
  'recipient',
  'audit_event',
  'watermark_code',
  'drive_file',
  'drive_chunk',
  'drive_token',
  'guest_link',
  'receipt',
  'request_link',
  'request_challenge',
  'recovery_setup',
  'recovery_share',
  'recovery_request',
  'recovery_approval',
  'transfer_canary',
  'sandbox_submission',
] as const;

/** A digest of every row of every table: equal digests mean the database did not change. */
export async function dbDigest(ctx: TestCtx): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const t of TABLES) {
    // Table names come from the constant list above, never from input.
    const r = await ctx.owner.query<{ d: string | null; n: number }>(
      `SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) AS d, count(*)::int AS n FROM ${t} x`,
    );
    out[t] = `${r.rows[0]!.n}:${r.rows[0]!.d}`;
  }
  return out;
}

export async function auditCount(ctx: TestCtx, action?: string, transferId?: string): Promise<number> {
  const r = await ctx.owner.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM audit_event
      WHERE ($1::text IS NULL OR action = $1) AND ($2::text IS NULL OR detail->>'transferId' = $2)`,
    [action ?? null, transferId ?? null],
  );
  return r.rows[0]!.n;
}

export async function recipientRow(ctx: TestCtx, transferId: string, userId: string) {
  const r = await ctx.owner.query(
    'SELECT opens_used, max_opens, revoked_at, last_open_at, sealed_key FROM recipient WHERE transfer_id = $1 AND user_id = $2',
    [transferId, userId],
  );
  return r.rows[0] as
    | { opens_used: number; max_opens: number; revoked_at: Date | null; last_open_at: Date | null; sealed_key: Buffer | null }
    | undefined;
}

export const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
