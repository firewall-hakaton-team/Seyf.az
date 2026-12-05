import { SIZES } from '@seyf/contracts';
import { decodeB64Strict, isUuidV4 } from '../platform/b64.js';
import { manifestKeys, PolicyDenied, type Manifest } from '../policy/policy.js';

export const MANIFEST_SIG_LABEL = Buffer.from('seyf/v1/manifest\n', 'utf8');

const bad = (m: string): never => {
  throw new PolicyDenied('VALIDATION', m);
};

function b64Len(v: unknown, len: number, what: string): void {
  const b = decodeB64Strict(v);
  if (!b || b.length !== len) bad(`manifest ${what}`);
}

/** Parses the verbatim manifest bytes: JSON object, exact key set in the fixed order, typed fields. */
export function parseManifest(bytes: Buffer): Manifest {
  if (bytes.length < 2 || bytes.length > SIZES.MANIFEST_MAX) bad('manifest size');
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return bad('manifest is not UTF-8');
  }
  let m: unknown;
  try {
    m = JSON.parse(text);
  } catch {
    return bad('manifest is not JSON');
  }
  if (!m || typeof m !== 'object' || Array.isArray(m)) bad('manifest is not an object');
  const o = m as Record<string, unknown>;
  const keys = Object.keys(o);
  const expected = manifestKeys(o.v);
  if (keys.length !== expected.length || keys.some((k, i) => k !== expected[i])) bad('manifest fields');

  if (typeof o.v !== 'number' || typeof o.suite !== 'string') bad('manifest version');
  if (!isUuidV4(o.transfer_id)) bad('manifest transfer_id');
  if (typeof o.created_at !== 'string' || typeof o.expires_at !== 'string') bad('manifest timestamps');
  if (!Number.isSafeInteger(o.max_opens) || typeof o.label !== 'string') bad('manifest label or max_opens');
  const sender = o.sender as Record<string, unknown> | null;
  if (!sender || typeof sender !== 'object' || Array.isArray(sender)) bad('manifest sender');
  const sk = Object.keys(sender!);
  if (sk.length !== 2 || sk[0] !== 'id' || sk[1] !== 'ed_pk' || !isUuidV4(sender!.id)) bad('manifest sender');
  b64Len(sender!.ed_pk, 32, 'sender.ed_pk');
  if (!Array.isArray(o.recipients)) bad('manifest recipients');
  for (const r of o.recipients as unknown[]) {
    if (!r || typeof r !== 'object' || Array.isArray(r)) bad('manifest recipient');
    const rr = r as Record<string, unknown>;
    const rk = Object.keys(rr);
    if (rk.length !== 2 || rk[0] !== 'id' || rk[1] !== 'x_fp' || !isUuidV4(rr.id)) bad('manifest recipient');
    const fp = decodeB64Strict(rr.x_fp);
    if (!fp || fp.length < 16 || fp.length > 64) bad('manifest recipient x_fp');
  }
  if (!Number.isSafeInteger(o.chunk_size) || !Number.isSafeInteger(o.ct_len)) bad('manifest sizes');
  if (o.v === 2 && (!Array.isArray(o.parts) || !(o.parts as unknown[]).every((n) => Number.isSafeInteger(n)))) bad('manifest parts');
  b64Len(o.ct_hash, 32, 'ct_hash');
  b64Len(o.meta_hash, 32, 'meta_hash');
  b64Len(o.key_commit, 32, 'key_commit');
  return o as unknown as Manifest;
}
