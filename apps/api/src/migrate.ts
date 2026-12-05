/**
 * Forward-only migrations: applies apps/api/migrations/*.sql in lexical order as the schema owner
 * (DATABASE_OWNER_URL), each in its own transaction, recording file name and SHA-256 in
 * schema_migrations. A changed, already-applied file stops the run. Never drops anything.
 *
 *   node dist/migrate.js
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';

const MIGRATION_LOCK = 4242000;

export const DEFAULT_MIGRATIONS_DIR =
  typeof __dirname === 'string' ? path.resolve(__dirname, '..', 'migrations') : path.resolve('migrations');

export async function runMigrations(
  ownerUrl: string,
  dir: string = DEFAULT_MIGRATIONS_DIR,
  log: (m: string) => void = () => undefined,
): Promise<string[]> {
  const files = readdirSync(dir)
    .filter((f) => /^\d{3,}_[a-z0-9_]+\.sql$/.test(f))
    .sort();
  const client = new pg.Client({ connectionString: ownerUrl, application_name: 'seyf-migrate' });
  await client.connect();
  const applied: string[] = [];
  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK]);
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name       text PRIMARY KEY,
      sha256     text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT clock_timestamp()
    )`);
    const done = new Map(
      (await client.query<{ name: string; sha256: string }>('SELECT name, sha256 FROM schema_migrations')).rows.map(
        (r) => [r.name, r.sha256],
      ),
    );
    for (const f of files) {
      const sql = readFileSync(path.join(dir, f), 'utf8');
      const sha = createHash('sha256').update(sql).digest('hex');
      const prev = done.get(f);
      if (prev !== undefined) {
        if (prev !== sha) throw new Error(`migration ${f} changed after it was applied; add a new migration instead`);
        continue;
      }
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (name, sha256) VALUES ($1, $2)', [f, sha]);
        await client.query('COMMIT');
      } catch (e) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw new Error(`migration ${f} failed: ${(e as Error).message}`);
      }
      applied.push(f);
      log(`applied ${f}`);
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK]).catch(() => undefined);
    await client.end();
  }
  return applied;
}

if (typeof require !== 'undefined' && require.main === module) {
  const url = process.env.DATABASE_OWNER_URL;
  if (!url) {
    process.stderr.write('DATABASE_OWNER_URL is required\n');
    process.exit(1);
  }
  runMigrations(url, DEFAULT_MIGRATIONS_DIR, (m) => process.stdout.write(m + '\n'))
    .then((a) => {
      process.stdout.write(`migrations complete (${a.length} applied)\n`);
    })
    .catch((e: Error) => {
      process.stderr.write(`${e.message}\n`);
      process.exit(1);
    });
}
