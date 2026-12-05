#!/usr/bin/env node
// Attack: flip one byte of a transfer's stored ciphertext, as an operator with
// the store credentials would. The recipient's browser must refuse to decrypt
// (AEAD failure) and report DECRYPT_FAILED; the server cannot tell.
//
//   node tools/attack/flip-byte.mjs <transferId> [byteOffset]
//
// Looks up transfer.object_key in Postgres (psql in the postgres container),
// downloads the object with the operator credentials, XORs one byte with 0x01
// and writes it back. Default offset: the middle of the object.
import { BUCKET, UUID_RE, psql, s3Client } from '../lib/common.mjs';

const [transferId, offsetArg] = process.argv.slice(2);
if (!transferId || !UUID_RE.test(transferId)) {
  console.error('usage: flip-byte.mjs <transferId (lowercase UUIDv4)> [byteOffset]');
  process.exit(2);
}
const q = psql('SELECT object_key FROM transfer WHERE id = :\'tid\'::uuid;\n', { vars: { tid: transferId } });
if (!q.ok) throw new Error(q.err);
if (!q.out) { console.error(`no transfer ${transferId}`); process.exit(1); }
const objectKey = q.out;

const { GetObjectCommand, PutObjectCommand, ListObjectsV2Command } = await import('@aws-sdk/client-s3');
const s3 = await s3Client();
// The API stores the object under object_key, possibly with a prefix: find it.
let Key = objectKey;
const listed = await s3.send(new ListObjectsV2Command({ Bucket: BUCKET }));
const match = (listed.Contents ?? []).map((o) => o.Key).find((k) => k === objectKey || k.endsWith(`/${objectKey}`) || k.includes(objectKey));
if (match) Key = match;

const obj = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key }));
const bytes = Buffer.from(await obj.Body.transformToByteArray());
const at = offsetArg === undefined ? Math.floor(bytes.length / 2) : Number(offsetArg);
if (!Number.isInteger(at) || at < 0 || at >= bytes.length) throw new Error(`offset out of range 0..${bytes.length - 1}`);
const before = bytes[at];
bytes[at] ^= 0x01;
await s3.send(new PutObjectCommand({ Bucket: BUCKET, Key, Body: bytes, ContentType: 'application/octet-stream' }));
console.log(`flipped byte ${at} of s3://${BUCKET}/${Key} (${bytes.length} bytes): 0x${before.toString(16).padStart(2, '0')} -> 0x${bytes[at].toString(16).padStart(2, '0')}`);
console.log('Expected: the recipient\'s browser refuses to decrypt and reports DECRYPT_FAILED; no plaintext is shown.');
