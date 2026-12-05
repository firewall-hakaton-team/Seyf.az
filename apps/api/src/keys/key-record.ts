import { SIZES } from '@seyf/contracts';
import { bytesToUuid } from '../platform/b64.js';

export const KR_LABEL = Buffer.from('seyf/v1/keyrecord\n', 'utf8'); // 18 bytes

export interface ParsedKeyRecord {
  userId: string;
  edPk: Buffer;
  xPk: Buffer;
  createdAt: bigint;
}

/** KR = "seyf/v1/keyrecord\n"(18) ‖ user_id(16) ‖ ed_pk(32) ‖ x_pk(32) ‖ created_at u64 BE(8) */
export function parseKeyRecord(kr: Buffer): ParsedKeyRecord | null {
  if (kr.length !== SIZES.KEY_RECORD) return null;
  if (!kr.subarray(0, 18).equals(KR_LABEL)) return null;
  return {
    userId: bytesToUuid(kr.subarray(18, 34)),
    edPk: Buffer.from(kr.subarray(34, 66)),
    xPk: Buffer.from(kr.subarray(66, 98)),
    createdAt: kr.readBigUInt64BE(98),
  };
}
