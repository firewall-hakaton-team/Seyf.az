#!/usr/bin/env node
// Signs a demo user in through the real public client `seyf-web` with the
// Authorization Code flow and PKCE S256, exactly as the browser does (no
// direct grant exists or is needed), then checks the access token's claims.
//
//   node tools/smoke/oidc-login.mjs leyla                 prints the decoded claims (no token)
//   TOKEN=$(node tools/smoke/oidc-login.mjs rauf --print-token)
//
// The password is DEMO_USER_PASSWORD from .env. Exit 1 if a claim is wrong.
import { createHash, randomBytes } from 'node:crypto';
import { ORIGINS, readEnv, request } from '../lib/common.mjs';

const user = process.argv[2];
const printToken = process.argv.includes('--print-token');
if (!user || user.startsWith('--')) {
  console.error('usage: oidc-login.mjs <leyla|rauf|kamran|audit|admin> [--print-token]');
  process.exit(2);
}
const log = printToken ? (...a) => console.error(...a) : (...a) => console.log(...a);

const ISSUER = `${ORIGINS.auth}/realms/seyf`;
const CLIENT = 'seyf-web';
const REDIRECT = `${ORIGINS.app}/callback`;
const b64u = (b) => Buffer.from(b).toString('base64url');

const jar = new Map();
const keep = (res) => {
  for (const c of [].concat(res.headers['set-cookie'] || [])) {
    const [pair] = c.split(';');
    const i = pair.indexOf('=');
    jar.set(pair.slice(0, i).trim(), pair.slice(i + 1));
  }
};
const cookie = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');

const verifier = b64u(randomBytes(32));
const challenge = b64u(createHash('sha256').update(verifier).digest());
const state = b64u(randomBytes(16));
const nonce = b64u(randomBytes(16));

const auth = new URL(`${ISSUER}/protocol/openid-connect/auth`);
auth.search = new URLSearchParams({
  client_id: CLIENT, response_type: 'code', scope: 'openid', redirect_uri: REDIRECT,
  state, nonce, code_challenge: challenge, code_challenge_method: 'S256',
}).toString();

let res = await request(auth.href);
keep(res);
if (res.status !== 200) throw new Error(`login page: HTTP ${res.status}`);
const html = res.body.toString();
const action = /<form[^>]*id="kc-form-login"[^>]*action="([^"]+)"/.exec(html)?.[1]
  ?? /<form[^>]*action="([^"]+)"[^>]*id="kc-form-login"/.exec(html)?.[1];
if (!action) throw new Error('login form not found');
const formUrl = action.replace(/&amp;/g, '&');

const password = readEnv().DEMO_USER_PASSWORD;
res = await request(formUrl, {
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: cookie() },
  body: new URLSearchParams({ username: user, password, credentialId: '' }).toString(),
});
keep(res);
const location = res.headers.location;
if (res.status !== 302 || !location?.startsWith(REDIRECT)) {
  const err = /kc-feedback-text[^>]*>([^<]+)/.exec(res.body.toString())?.[1]?.trim();
  throw new Error(`login did not redirect to the app (HTTP ${res.status}${err ? `: ${err}` : ''})`);
}
const back = new URL(location);
if (back.searchParams.get('state') !== state) throw new Error('state mismatch');
const code = back.searchParams.get('code');

res = await request(`${ISSUER}/protocol/openid-connect/token`, {
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded', origin: ORIGINS.app },
  body: new URLSearchParams({ grant_type: 'authorization_code', client_id: CLIENT, code, redirect_uri: REDIRECT, code_verifier: verifier }).toString(),
});
if (res.status !== 200) throw new Error(`token exchange: HTTP ${res.status} ${res.body}`);
const tok = JSON.parse(res.body.toString());
const claims = JSON.parse(Buffer.from(tok.access_token.split('.')[1], 'base64url').toString());
const header = JSON.parse(Buffer.from(tok.access_token.split('.')[0], 'base64url').toString());

const aud = [].concat(claims.aud ?? []);
const roles = claims.realm_access?.roles ?? [];
const checks = [
  ['alg is RS256', header.alg === 'RS256'],
  [`iss is ${ISSUER}`, claims.iss === ISSUER],
  ['aud includes seyf-api', aud.includes('seyf-api')],
  ['aud does not include account', !aud.includes('account')],
  ['azp is seyf-web', claims.azp === 'seyf-web'],
  ['sub is present', typeof claims.sub === 'string' && claims.sub.length > 0],
  [`lifetime is 300 s`, claims.exp - claims.iat === 300],
  ['CORS: token response allows the app origin', res.headers['access-control-allow-origin'] === ORIGINS.app],
];
if (user === 'audit') checks.push(['realm_access.roles has seyf-auditor', roles.includes('seyf-auditor')]);
if (user === 'admin') checks.push(['realm_access.roles has seyf-admin', roles.includes('seyf-admin')]);
if (!['audit', 'admin'].includes(user)) checks.push(['no seyf roles for an ordinary user', !roles.some((r) => r.startsWith('seyf-'))]);

log(`PKCE login as ${user}: ok`);
log(JSON.stringify({ header, claims: { ...claims, sid: undefined, session_state: undefined } }, null, 2));
let bad = 0;
for (const [name, ok] of checks) { log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}`); if (!ok) bad++; }
if (printToken) process.stdout.write(tok.access_token + '\n');
process.exit(bad ? 1 : 0);
