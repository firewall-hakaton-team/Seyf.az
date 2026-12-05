// Runs the C# live API tests (apps/windows/Seyf.Core.Tests, Category=Live) against the compose stack as Leyla.
//
//   node tools/windows-e2e/seed.mjs && node tools/windows-e2e/run-live-api.mjs
//
// The token and recovery code go to the test process through its environment only; nothing is printed or written.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, caddyCA } from '../lib/common.mjs';
import { login } from './lib.mjs';

const user = process.env.SEYF_USER ?? 'leyla';
caddyCA(); // writes infra/data/caddy-local-root.crt
const codes = JSON.parse(fs.readFileSync(path.join(ROOT, 'infra/data/e2e-recovery-codes.json'), 'utf8'));
const r = spawnSync('dotnet', ['test', path.join(ROOT, 'apps/windows/Seyf.Core.Tests'), '--filter', 'Category=Live', '--logger', 'console;verbosity=normal'], {
  stdio: 'inherit',
  env: {
    ...process.env,
    SEYF_LIVE_TOKEN: await login(user),
    SEYF_RECOVERY_CODE: process.env.SEYF_RECOVERY_CODE ?? codes[user],
    SEYF_CA_FILE: path.join(ROOT, 'infra/data/caddy-local-root.crt'),
  },
});
process.exit(r.status ?? 1);
