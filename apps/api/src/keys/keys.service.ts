import { Injectable } from '@nestjs/common';
import { SIZES, type MyKeysResponse, type RegisterKeysResponse } from '@seyf/contracts';
import { AuditService } from '../audit/audit.service.js';
import { TransparencyService } from '../transparency/transparency.service.js';
import type { Principal } from '../identity/principal.js';
import { decodeB64Strict } from '../platform/b64.js';
import { Db } from '../platform/db.js';
import { ed25519Verify } from '../platform/ed25519.js';
import { conflict, notFound, validation } from '../platform/errors.js';
import { requireUser, sameId } from '../policy/policy.js';
import type { RegisterKeysDto } from './keys.dto.js';
import { parseKeyRecord } from './key-record.js';

@Injectable()
export class KeysService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly transparency: TransparencyService,
  ) {}

  /** Create-only. The user id comes from the token; the record's embedded id must equal it. */
  async register(p: Principal, body: RegisterKeysDto): Promise<RegisterKeysResponse> {
    requireUser(p);
    const kr = decodeB64Strict(body.keyRecord);
    const sig = decodeB64Strict(body.krSig);
    const backup = decodeB64Strict(body.backup);
    if (!kr || kr.length !== SIZES.KEY_RECORD) throw validation('keyRecord must be 106 bytes of standard base64');
    if (!sig || sig.length !== SIZES.SIGNATURE) throw validation('krSig must be 64 bytes of standard base64');
    if (!backup || backup.length !== SIZES.BACKUP) throw validation('backup must be 104 bytes of standard base64');
    const parsed = parseKeyRecord(kr);
    if (!parsed) throw validation('keyRecord malformed');
    if (!sameId(parsed.userId, p.userId)) throw validation('keyRecord user id does not match the caller');
    if (!ed25519Verify(parsed.edPk, kr, sig)) throw validation('krSig does not verify');

    const created = await this.db.tx(async (c) => {
      const r = await c.query(
        `INSERT INTO user_key (user_id, key_record, kr_sig, backup) VALUES ($1, $2, $3, $4)
         ON CONFLICT (user_id) DO NOTHING RETURNING user_id`,
        [p.userId, kr, sig, backup],
      );
      if (r.rowCount !== 1) return false;
      await this.audit.append(c, { actor: p.userId, action: 'KEY_REGISTERED', detail: { userId: p.userId } });
      await this.transparency.append(c, p.userId, 'REGISTERED', kr);
      return true;
    });
    if (!created) throw conflict('keys already registered');
    return { userId: p.userId };
  }

  async mine(p: Principal): Promise<MyKeysResponse> {
    requireUser(p);
    const r = await this.db.query<{ key_record: Buffer; kr_sig: Buffer; backup: Buffer }>(
      'SELECT key_record, kr_sig, backup FROM user_key WHERE user_id = $1',
      [p.userId],
    );
    const row = r.rows[0];
    if (!row) throw notFound();
    return {
      keyRecord: row.key_record.toString('base64'),
      krSig: row.kr_sig.toString('base64'),
      backup: row.backup.toString('base64'),
    };
  }
}
