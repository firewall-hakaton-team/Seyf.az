/**
 * Write-once storage for audit anchors, outside the database. The demo uses a separate bucket in the
 * same object store; production should point S3_ANCHOR_BUCKET at a bucket with object lock
 * (compliance mode) under credentials the database operator does not hold.
 */
import { CreateBucketCommand, GetObjectCommand, HeadBucketCommand, ListObjectsV2Command, PutObjectCommand } from '@aws-sdk/client-s3';
import type { S3Client } from '@aws-sdk/client-s3';
import type { AppConfig } from './config.js';
import { makeS3Client } from './object-store.js';

export abstract class AnchorStore {
  /** false when the key already exists (write-once). */
  abstract put(key: string, body: Buffer): Promise<boolean>;
  /** The newest `limit` anchors (keys sort by sequence), with their bodies. */
  abstract list(limit: number): Promise<{ key: string; body: Buffer }[]>;
}

const status = (e: unknown) => (e as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;

export class S3AnchorStore extends AnchorStore {
  private readonly client: S3Client;
  private ready = false;

  constructor(private readonly config: AppConfig) {
    super();
    this.client = makeS3Client(config.s3.internalEndpoint, config.s3.accessKey, config.s3.secretKey);
  }

  private async ensure(): Promise<void> {
    if (this.ready) return;
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.config.anchor.bucket }));
    } catch (e) {
      if (status(e) !== 404 && (e as { name?: string })?.name !== 'NotFound') throw e;
      await this.client.send(new CreateBucketCommand({ Bucket: this.config.anchor.bucket }));
    }
    this.ready = true;
  }

  async put(key: string, body: Buffer): Promise<boolean> {
    await this.ensure();
    try {
      await this.client.send(
        new PutObjectCommand({ Bucket: this.config.anchor.bucket, Key: key, Body: body, ContentType: 'application/json', IfNoneMatch: '*' }),
      );
      return true;
    } catch (e) {
      if (status(e) === 412 || status(e) === 409) return false;
      throw e;
    }
  }

  async list(limit: number): Promise<{ key: string; body: Buffer }[]> {
    await this.ensure();
    const keys: string[] = [];
    let token: string | undefined;
    do {
      const r = await this.client.send(
        new ListObjectsV2Command({ Bucket: this.config.anchor.bucket, Prefix: 'audit/', ContinuationToken: token, MaxKeys: 1000 }),
      );
      for (const o of r.Contents ?? []) if (o.Key) keys.push(o.Key);
      token = r.IsTruncated ? r.NextContinuationToken : undefined;
    } while (token && keys.length < 100_000);
    keys.sort();
    const out: { key: string; body: Buffer }[] = [];
    for (const key of keys.slice(-limit).reverse()) {
      const r = await this.client.send(new GetObjectCommand({ Bucket: this.config.anchor.bucket, Key: key }));
      const bytes = await r.Body?.transformToByteArray();
      if (bytes) out.push({ key, body: Buffer.from(bytes) });
    }
    return out;
  }
}

/** In-memory fake for tests; write-once like the bucket. */
export class InMemoryAnchorStore extends AnchorStore {
  readonly objects = new Map<string, Buffer>();
  async put(key: string, body: Buffer): Promise<boolean> {
    if (this.objects.has(key)) return false;
    this.objects.set(key, Buffer.from(body));
    return true;
  }
  async list(limit: number): Promise<{ key: string; body: Buffer }[]> {
    return [...this.objects.keys()].sort().slice(-limit).reverse().map((key) => ({ key, body: Buffer.from(this.objects.get(key)!) }));
  }
}
