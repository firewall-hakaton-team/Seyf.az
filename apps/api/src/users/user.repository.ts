import { Injectable } from '@nestjs/common';
import type { Principal } from '../identity/principal.js';
import { Db } from '../platform/db.js';

@Injectable()
export class UserRepository {
  constructor(private readonly db: Db) {}

  /** id = sub; email and display name from the token. Writes only when something changed. */
  async upsertFromToken(p: Principal): Promise<void> {
    await this.db.query(
      `INSERT INTO app_user (id, email, display_name) VALUES ($1, $2, $3)
       ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, display_name = EXCLUDED.display_name,
                                      updated_at = clock_timestamp()
       WHERE app_user.email IS DISTINCT FROM EXCLUDED.email
          OR app_user.display_name IS DISTINCT FROM EXCLUDED.display_name`,
      [p.userId, p.email, p.displayName],
    );
  }
}
