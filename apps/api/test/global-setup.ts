/**
 * Starts a throwaway PostgreSQL 18.7 container, creates the infra roles (seyf_owner, seyf_api) and
 * database `seyf` exactly as infra does, applies the migrations as the owner, and removes the
 * container at the end. Nothing here ever runs against SQLite.
 */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import pg from 'pg';
import type { TestProject } from 'vitest/node';
import { runMigrations } from '../src/migrate';

const NAME = 'seyf-api-test-pg';
const PORT = 55432;
const IMAGE = 'postgres:18.7-alpine';

function docker(args: string[], allowFail = false): string {
  try {
    return execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    if (allowFail) return '';
    throw e;
  }
}

async function waitFor(url: string) {
  const deadline = Date.now() + 60_000;
  for (;;) {
    const c = new pg.Client({ connectionString: url });
    try {
      await c.connect();
      await c.query('SELECT 1');
      await c.end();
      return;
    } catch {
      await c.end().catch(() => undefined);
      if (Date.now() > deadline) throw new Error('test postgres did not become ready');
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}

export default async function setup(project: TestProject) {
  const superPw = randomBytes(18).toString('hex');
  const ownerPw = randomBytes(18).toString('hex');
  const apiPw = randomBytes(18).toString('hex');

  docker(['rm', '-f', NAME], true);
  docker(['run', '-d', '--name', NAME, '-e', `POSTGRES_PASSWORD=${superPw}`, '-p', `127.0.0.1:${PORT}:5432`, IMAGE]);

  const superUrl = `postgres://postgres:${superPw}@127.0.0.1:${PORT}/postgres`;
  await waitFor(superUrl);
  // The entrypoint restarts the server once after init; wait for the final instance.
  await new Promise((r) => setTimeout(r, 1500));
  await waitFor(superUrl);

  const su = new pg.Client({ connectionString: superUrl });
  await su.connect();
  await su.query(`CREATE ROLE seyf_owner LOGIN PASSWORD '${ownerPw}'`);
  await su.query(`CREATE ROLE seyf_api LOGIN PASSWORD '${apiPw}'`);
  await su.query('CREATE DATABASE seyf OWNER seyf_owner');
  await su.end();

  const ownerUrl = `postgres://seyf_owner:${ownerPw}@127.0.0.1:${PORT}/seyf`;
  const apiUrl = `postgres://seyf_api:${apiPw}@127.0.0.1:${PORT}/seyf`;
  await runMigrations(ownerUrl, path.resolve(__dirname, '..', 'migrations'));

  project.provide('ownerUrl', ownerUrl);
  project.provide('apiUrl', apiUrl);

  return () => {
    docker(['rm', '-f', NAME], true);
  };
}

declare module 'vitest' {
  export interface ProvidedContext {
    ownerUrl: string;
    apiUrl: string;
  }
}
