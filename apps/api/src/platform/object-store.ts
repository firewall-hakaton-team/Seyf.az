import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListBucketsCommand,
  PutBucketCorsCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Logger } from '@nestjs/common';
import type { AppConfig } from './config.js';

export const PUT_URL_TTL_S = 300;
export const GET_URL_TTL_S = 90;

export interface ObjectHead {
  size: number;
  etag: string | null;
}

/** Port: the store holds opaque ciphertext objects addressed by a random UUID key. */
export abstract class ObjectStore {
  /** Presigned PUT bound to content-type, content-length and If-None-Match: * (write-once). */
  abstract presignPut(key: string, contentLength: number): Promise<string>;
  /** Presigned GET, short-lived. */
  abstract presignGet(key: string): Promise<string>;
  /** null when the object does not exist. */
  abstract head(key: string): Promise<ObjectHead | null>;
  /** Idempotent. */
  abstract delete(key: string): Promise<void>;
  abstract putObject(key: string, data: Buffer): Promise<void>;
  abstract getObject(key: string): Promise<Buffer | null>;
}

const SIGNED = new Set(['content-type', 'content-length', 'if-none-match']);

function isNotFound(e: unknown): boolean {
  const err = e as { name?: string; $metadata?: { httpStatusCode?: number } };
  return err?.name === 'NotFound' || err?.name === 'NoSuchKey' || err?.$metadata?.httpStatusCode === 404;
}

export function makeS3Client(endpoint: string, accessKeyId: string, secretAccessKey: string): S3Client {
  return new S3Client({
    endpoint,
    region: 'us-east-1',
    forcePathStyle: true,
    credentials: { accessKeyId, secretAccessKey },
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
}

export class S3ObjectStore extends ObjectStore {
  private readonly log = new Logger('ObjectStore');
  /** Used only for presigning: the browser calls this URL and it is inside the signature. */
  readonly publicClient: S3Client;
  /** HEAD, DELETE and bucket setup over the internal network. */
  readonly internalClient: S3Client;
  private readonly bucket: string;

  constructor(private readonly config: AppConfig) {
    super();
    const { s3 } = config;
    this.bucket = s3.bucket;
    this.publicClient = makeS3Client(s3.publicEndpoint, s3.accessKey, s3.secretKey);
    this.internalClient = makeS3Client(s3.internalEndpoint, s3.accessKey, s3.secretKey);
  }

  presignPut(key: string, contentLength: number): Promise<string> {
    return getSignedUrl(
      this.publicClient,
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ContentType: 'application/octet-stream',
        ContentLength: contentLength,
        IfNoneMatch: '*',
      }),
      { expiresIn: PUT_URL_TTL_S, signableHeaders: SIGNED, unhoistableHeaders: SIGNED },
    );
  }

  presignGet(key: string): Promise<string> {
    return getSignedUrl(this.publicClient, new GetObjectCommand({ Bucket: this.bucket, Key: key }), {
      expiresIn: GET_URL_TTL_S,
    });
  }

  async head(key: string): Promise<ObjectHead | null> {
    try {
      const r = await this.internalClient.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return { size: Number(r.ContentLength ?? -1), etag: r.ETag ?? null };
    } catch (e) {
      if (isNotFound(e)) return null;
      throw e;
    }
  }

  async delete(key: string): Promise<void> {
    try {
      await this.internalClient.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
    } catch (e) {
      if (!isNotFound(e)) throw e;
    }
  }

  async putObject(key: string, data: Buffer): Promise<void> {
    await this.internalClient.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: data,
        ContentType: 'application/octet-stream',
        ContentLength: data.length,
      }),
    );
  }

  async getObject(key: string): Promise<Buffer | null> {
    try {
      const r = await this.internalClient.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
      if (!r.Body) return null;
      return Buffer.from(await r.Body.transformToByteArray());
    } catch (e) {
      if (isNotFound(e)) return null;
      throw e;
    }
  }

  /**
   * Boot-time preparation: refuse to run if the store accepts the RustFS default credentials,
   * then make sure the bucket exists with CORS for the app origin only. Retries while the store starts.
   */
  async prepare(attempts = 30, delayMs = 2000): Promise<void> {
    let last: unknown;
    for (let i = 0; i < attempts; i++) {
      try {
        await this.assertDefaultCredentialsRejected();
        await this.ensureBucket();
        return;
      } catch (e) {
        if (e instanceof DefaultCredentialsAccepted) throw e;
        last = e;
        this.log.warn(`object store not ready (${(e as Error)?.name ?? 'Error'}); retrying`);
        await new Promise((r) => setTimeout(r, delayMs));
      }
    }
    throw last instanceof Error ? last : new Error('object store not ready');
  }

  private async assertDefaultCredentialsRejected(): Promise<void> {
    const probe = makeS3Client(this.config.s3.internalEndpoint, 'rustfsadmin', 'rustfsadmin');
    try {
      await probe.send(new ListBucketsCommand({}));
    } catch (e) {
      const status = (e as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;
      if (status === 401 || status === 403) return; // rejected: good
      throw e; // network or other error: not decided yet, retry
    } finally {
      probe.destroy();
    }
    throw new DefaultCredentialsAccepted();
  }

  private async ensureBucket(): Promise<void> {
    try {
      await this.internalClient.send(new HeadBucketCommand({ Bucket: this.bucket }));
    } catch (e) {
      if (!isNotFound(e)) throw e;
      await this.internalClient.send(new CreateBucketCommand({ Bucket: this.bucket }));
    }
    await this.internalClient.send(
      new PutBucketCorsCommand({
        Bucket: this.bucket,
        CORSConfiguration: {
          CORSRules: [
            {
              AllowedOrigins: [this.config.appOrigin],
              AllowedMethods: ['GET', 'PUT', 'HEAD'],
              AllowedHeaders: ['content-type', 'content-length', 'if-none-match', 'x-amz-*'],
              ExposeHeaders: ['ETag'],
              MaxAgeSeconds: 600,
            },
          ],
        },
      }),
    );
  }
}

export class DefaultCredentialsAccepted extends Error {
  constructor() {
    super('object store accepts the default rustfsadmin credentials; refusing to boot');
    this.name = 'DefaultCredentialsAccepted';
  }
}

/** In-memory fake for tests. Behaves like the store for the API's purposes (write-once, size checks happen at complete). */
export class InMemoryObjectStore extends ObjectStore {
  readonly objects = new Map<string, Buffer>();
  readonly deleted: string[] = [];

  async presignPut(key: string, contentLength: number): Promise<string> {
    return `memory://put/${key}?len=${contentLength}`;
  }
  async presignGet(key: string): Promise<string> {
    return `memory://get/${key}`;
  }
  async head(key: string): Promise<ObjectHead | null> {
    const o = this.objects.get(key);
    return o ? { size: o.length, etag: `"etag-${o.length}"` } : null;
  }
  async delete(key: string): Promise<void> {
    if (this.objects.delete(key)) this.deleted.push(key);
  }
  async putObject(key: string, data: Buffer): Promise<void> {
    this.objects.set(key, Buffer.from(data));
  }
  async getObject(key: string): Promise<Buffer | null> {
    const o = this.objects.get(key);
    return o ? Buffer.from(o) : null;
  }
  /** Simulates the browser's PUT (If-None-Match: * semantics). */
  put(key: string, data: Buffer): boolean {
    if (this.objects.has(key)) return false;
    this.objects.set(key, data);
    return true;
  }
}
