import type { IncomingMessage } from 'node:http';
import { validation } from '../platform/errors.js';

export const CHUNK_CONTENT_TYPE = 'application/octet-stream';
export const DRAIN_LIMIT = 16 * 1024 * 1024;

const tooLarge = () => validation('chunk size exceeds the maximum');

export function readChunkBody(req: IncomingMessage, max: number): Promise<Buffer> {
  const type = String(req.headers['content-type'] ?? '')
    .split(';')[0]!
    .trim()
    .toLowerCase();
  if (type !== CHUNK_CONTENT_TYPE) return Promise.reject(validation('content-type must be application/octet-stream'));
  const declared = req.headers['content-length'];
  if (declared !== undefined && !/^[0-9]{1,15}$/.test(declared)) return Promise.reject(validation('malformed request body'));
  if (declared !== undefined && Number(declared) > max + DRAIN_LIMIT) {
    req.destroy();
    return Promise.reject(tooLarge());
  }
  if (req.readableEnded) return Promise.reject(validation('no file data received'));
  return new Promise<Buffer>((resolve, reject) => {
    const parts: Buffer[] = [];
    let total = 0;
    let over = false;
    const cleanup = () => {
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('error', onError);
      req.off('aborted', onError);
    };
    const onData = (part: Buffer) => {
      total += part.length;
      if (total > max + DRAIN_LIMIT) {
        cleanup();
        req.destroy();
        reject(tooLarge());
        return;
      }
      if (total > max) {
        over = true;
        parts.length = 0;
        return;
      }
      parts.push(part);
    };
    const onEnd = () => {
      cleanup();
      if (over) reject(tooLarge());
      else resolve(Buffer.concat(parts, total));
    };
    const onError = () => {
      cleanup();
      reject(validation('malformed request body'));
    };
    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
    req.on('aborted', onError);
  });
}
