import { Injectable } from '@nestjs/common';
import type { PublicKeyRecord, UserKeyResponse, UserSearchResponse } from '@seyf/contracts';
import type { Principal } from '../identity/principal.js';
import { Db } from '../platform/db.js';
import { notFound, validation } from '../platform/errors.js';
import { requireUser } from '../policy/policy.js';

interface Row {
  id: string;
  email: string;
  display_name: string;
  key_record: Buffer;
  kr_sig: Buffer;
}

const toRecord = (r: Row): PublicKeyRecord => ({
  userId: r.id,
  email: r.email,
  displayName: r.display_name,
  keyRecord: r.key_record.toString('base64'),
  krSig: r.kr_sig.toString('base64'),
});

export const SEARCH_LIMIT = 20;

function likeEscape(s: string): string {
  return s.replace(/[\\%_]/g, (c) => '\\' + c);
}

@Injectable()
export class UsersService {
  constructor(private readonly db: Db) {}

  /** Enrolled users only, at most 20, no total count. */
  async search(p: Principal, term: string): Promise<UserSearchResponse> {
    requireUser(p);
    const t = term.trim().toLowerCase();
    if (t.length < 3) throw validation('search needs at least 3 characters');
    const r = await this.db.query<Row>(
      `SELECT u.id, u.email, u.display_name, k.key_record, k.kr_sig
         FROM app_user u JOIN user_key k ON k.user_id = u.id
        WHERE lower(u.email) LIKE $1 ESCAPE '\\' OR lower(u.display_name) LIKE $1 ESCAPE '\\'
        ORDER BY lower(u.email) ASC, u.id ASC
        LIMIT $2`,
      [`%${likeEscape(t)}%`, SEARCH_LIMIT],
    );
    return r.rows.map(toRecord);
  }

  async keyOf(p: Principal, userId: string): Promise<UserKeyResponse> {
    requireUser(p);
    const r = await this.db.query<Row>(
      `SELECT u.id, u.email, u.display_name, k.key_record, k.kr_sig
         FROM app_user u JOIN user_key k ON k.user_id = u.id WHERE u.id = $1`,
      [userId],
    );
    const row = r.rows[0];
    if (!row) throw notFound();
    return toRecord(row);
  }
}
