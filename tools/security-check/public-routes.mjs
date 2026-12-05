// Public (unauthenticated) routes: guest links (#20) and file-request links (#25). Issue #39.
//
// Every route must: answer an unknown id with 404, a wrong method with 405, an unknown/forged token
// with 410, grant nothing more to a caller that sends a bearer token, throttle, and never return a
// file name or plaintext. The request-link flow is run end to end with a throwaway Keycloak user so
// that a spent upload token can be checked; the user is deleted afterwards.
import { randomBytes, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { ROOT, ORIGINS, readEnv, compose, request } from '../lib/common.mjs';

const json = { 'content-type': 'application/json' };
const post = (path, body, headers = {}) => request(`${ORIGINS.app}${path}`, { method: 'POST', headers: { ...json, ...headers }, body: JSON.stringify(body) });
const get = (path, opts = {}) => request(`${ORIGINS.app}${path}`, opts);
const forged = `Bearer ${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from('{"sub":"x"}').toString('base64url')}.`;

/** No response body may carry a file name or plaintext. */
function clean(r, res, what, secrets) {
  const text = res.body.toString('utf8');
  const hit = secrets.find((s) => text.includes(s));
  r.check(!hit, `${what}: response names no file and holds no plaintext`, hit ? 'leaked' : '');
}

export async function publicRouteChecks(r, guard) {
  r.section('Public routes: guest links and file-request links');
  const rid = randomUUID();
  // A run less than a minute ago may still hold this address's rate-limit budget: wait it out.
  if ((await get(`/api/guest/${rid}`)).status === 429 || (await post(`/api/request/${rid}/email`, { email: 'nobody@seyf.local' })).status === 429) {
    r.info('public routes still rate limited from an earlier run; waiting 61 s');
    await new Promise((res) => setTimeout(res, 61_000));
  }

  await guard('guest routes', async () => {
    const land = await get(`/api/guest/${rid}`);
    r.check(land.status === 404, 'GET /api/guest/:unknown -> 404', String(land.status));
    r.check((await get('/api/guest/not-a-uuid')).status === 400, 'GET /api/guest/:malformed -> 400');
    for (const method of ['GET', 'HEAD']) {
      const res = await get(`/api/guest/${rid}/open`, { method });
      r.check(res.status === 405, `${method} /api/guest/:id/open -> 405`, String(res.status));
    }
    const open = await post(`/api/guest/${rid}/open`, { proof: Buffer.alloc(32).toString('base64') });
    r.check(open.status === 400 || open.status === 404 || open.status === 410, 'POST /api/guest/:unknown/open releases nothing', String(open.status));
    const withTok = await post(`/api/guest/${rid}/open`, { proof: Buffer.alloc(32).toString('base64') }, { authorization: forged });
    r.check(withTok.status === open.status, 'a bearer token changes nothing on POST /api/guest/:id/open', `${open.status} vs ${withTok.status}`);
  });

  // The request routes exist only from #25 on: skip (not fail) on a stack without them.
  const probe = await get(`/api/request/${rid}/email`);
  if (probe.status !== 405) {
    r.skip(`file-request routes (GET /api/request/:id/email answered ${probe.status}, not 405; routes not deployed)`);
  } else {
    await guard('request routes, unknown link', async () => {
      r.check((await get(`/api/request/${rid}`)).status === 404, 'GET /api/request/:unknown -> 404');
      for (const method of ['GET', 'HEAD']) {
        const res = await get(`/api/request/${rid}/email`, { method });
        r.check(res.status === 405, `${method} /api/request/:id/email -> 405`, String(res.status));
      }
      const em = await post(`/api/request/${rid}/email`, { email: 'nobody@seyf.local' });
      r.check(em.status === 404, 'POST /api/request/:unknown/email -> 404 (no mail)', String(em.status));
      const ve = await post(`/api/request/${rid}/verify`, { email: 'nobody@seyf.local', code: '123456' });
      r.check(ve.status === 404, 'POST /api/request/:unknown/verify -> 404', String(ve.status));
      const tok = randomBytes(32).toString('base64url');
      const co = await post(`/api/request/${rid}/uploads/${randomUUID()}/complete`, { uploadToken: tok });
      r.check(co.status === 410, 'POST /api/request/:id/uploads/:tid/complete with an unknown token -> 410', String(co.status));
      const withTok = await post(`/api/request/${rid}/email`, { email: 'nobody@seyf.local' }, { authorization: forged });
      r.check(withTok.status === em.status, 'a bearer token changes nothing on POST /api/request/:id/email', `${em.status} vs ${withTok.status}`);
    });
    await guard('request link, end to end', () => requestFlow(r));
  }

  // Last: it spends the per-address budget of one route for a minute.
  await guard('throttling', async () => {
    const id = randomUUID();
    let limited = false;
    for (let i = 0; i < 65 && !limited; i++) limited = (await get(`/api/guest/${id}`)).status === 429;
    r.check(limited, 'GET /api/guest/:id is rate limited (429 within 65 requests)');
  });
}

/* ---------------------------------------------------------------- the full flow, throwaway member */
async function requestFlow(r) {
  const env = readEnv();
  const user = `seccheck-${randomBytes(4).toString('hex')}`;
  const kc = (script) => {
    const res = compose(['exec', '-T', '-e', `ADMIN_USER=${env.KC_BOOTSTRAP_ADMIN_USERNAME}`, '-e', `ADMIN_PW=${env.KC_BOOTSTRAP_ADMIN_PASSWORD}`, '-e', `U=${user}`, '-e', `PW=${env.DEMO_USER_PASSWORD}`, 'keycloak', 'bash', '-s'], {
      input: `set -e
K=/opt/keycloak/bin/kcadm.sh; C=$(mktemp /tmp/kc.XXXXXX); trap 'rm -f $C' EXIT
$K config credentials --config $C --server http://localhost:8080 --realm master --user "$ADMIN_USER" --password "$ADMIN_PW" >/dev/null
${script}`,
    });
    if (res.status !== 0) throw new Error(`keycloak admin step failed: ${res.stderr.split('\n')[0]}`);
    return res;
  };
  kc(`$K create users -r seyf --config $C -s username="$U" -s email="$U@seyf.local" -s firstName=Security -s lastName=Check -s enabled=true -s emailVerified=true >/dev/null
$K set-password -r seyf --config $C --username "$U" --new-password "$PW"`);
  try {
    const login = spawnSync(process.execPath, [join(ROOT, 'tools/smoke/oidc-login.mjs'), user, '--print-token'], { encoding: 'utf8' });
    if (login.status !== 0) throw new Error('throwaway user could not sign in');
    const auth = { authorization: `Bearer ${login.stdout.trim()}` };
    const me = JSON.parse((await get('/api/me', { headers: auth })).body.toString());

    const c = await import('@seyf/crypto');
    await c.ready();
    const id = c.generateIdentity(me.userId);
    const rc = c.generateRecoveryCode();
    const reg = await post('/api/keys', { keyRecord: c.toB64(id.keyRecord), krSig: c.toB64(id.krSig), backup: c.toB64(c.wrapBackup(id.keys, rc.code)) }, auth);
    if (reg.status !== 201) throw new Error(`key registration failed (${reg.status})`);

    const requestId = c.randomUuidV4();
    const expiresAt = new Date(Date.now() + 3_600_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const cr = await post('/api/requests', { requestId, label: 'internal', maxUploads: 3, expiresAt }, auth);
    if (cr.status !== 201) throw new Error(`request link not created (${cr.status})`);

    const land = await get(`/api/request/${requestId}`);
    r.check(land.status === 200, 'GET /api/request/:id of a live link -> 200', String(land.status));
    const external = `${user}-ext@seyf.local`;
    const em = await post(`/api/request/${requestId}/email`, { email: external });
    r.check(em.status === 204, 'POST /api/request/:id/email -> 204', String(em.status));

    // Read the code from the demo mail catcher.
    const mailAuth = { authorization: `Basic ${Buffer.from(`demo:${env.MAIL_UI_PASSWORD}`).toString('base64')}` };
    let code = null;
    for (let i = 0; i < 20 && !code; i++) {
      const list = JSON.parse((await request(`${ORIGINS.mail}/api/v1/search?query=${encodeURIComponent(`to:${external}`)}`, { headers: mailAuth })).body.toString());
      const m = list.messages?.[0];
      if (m) code = /\b(\d{6})\b/.exec(JSON.parse((await request(`${ORIGINS.mail}/api/v1/message/${m.ID}`, { headers: mailAuth })).body.toString()).Text ?? '')?.[1] ?? null;
      if (!code) await new Promise((res) => setTimeout(res, 500));
    }
    if (!code) throw new Error('no code mail arrived');
    const wrong = await post(`/api/request/${requestId}/verify`, { email: external, code: code === '000000' ? '000001' : '000000' });
    r.check(wrong.status === 422, 'POST /api/request/:id/verify with a wrong code -> 422, no token', String(wrong.status));
    const ok = await post(`/api/request/${requestId}/verify`, { email: external, code });
    r.check(ok.status === 200, 'POST /api/request/:id/verify with the mailed code -> 200', String(ok.status));
    const token = JSON.parse(ok.body.toString()).uploadToken;
    const again = await post(`/api/request/${requestId}/verify`, { email: external, code });
    r.check(again.status === 410, 'the same code a second time -> 410 (one token per code)', String(again.status));

    // Upload once, exactly as the browser does.
    const fileName = `seccheck-${randomBytes(6).toString('hex')}.txt`;
    const plaintext = `SECCHECK-PLAINTEXT-${randomBytes(8).toString('hex')}`;
    const secrets = [fileName, plaintext];
    const upload = (tid, out) =>
      post(`/api/request/${requestId}/uploads`, {
        uploadToken: token,
        transferId: tid,
        manifest: c.toB64(out.manifestBytes),
        manifestSig: c.toB64(out.manifestSig),
        metaCt: c.toB64(out.metaCt),
        ctLen: out.ctLen,
        expiresAt,
        maxOpens: 3,
        verdict: 'clean',
        verdictRules: [],
        sealedKey: c.toB64(out.sealedKeys[0].sealedKey),
        senderEdPk: c.toB64(out.senderEdPk),
        senderTag: c.toB64(out.senderTag),
      });
    const encrypt = (tid) =>
      c.encryptRequestUpload({
        requestId,
        fragment: c.requestLinkFragment(id.keys, requestId),
        member: { userId: me.userId, edPk: id.keys.edPk, xPk: id.keys.xPk },
        transferId: tid,
        createdAt: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
        expiresAt,
        maxOpens: 3,
        label: 'internal',
        file: new TextEncoder().encode(plaintext),
        meta: { name: fileName, type: 'text/plain', size: plaintext.length },
      });
    const tid = c.randomUuidV4();
    const out = encrypt(tid);
    const up = await upload(tid, out);
    r.check(up.status === 201, 'POST /api/request/:id/uploads with a fresh token -> 201', String(up.status));
    clean(r, up, 'upload', secrets);
    const target = JSON.parse(up.body.toString()).upload;
    const put = await request(target.url, { method: 'PUT', headers: { ...target.headers, 'content-length': String(out.object.length) }, body: Buffer.from(out.object) });
    r.check(put.status === 200, 'ciphertext PUT to the presigned URL -> 200', String(put.status));
    const done = await post(`/api/request/${requestId}/uploads/${tid}/complete`, { uploadToken: token });
    r.check(done.status === 200, 'POST …/uploads/:tid/complete -> 200', String(done.status));
    clean(r, done, 'complete', secrets);

    const tid2 = c.randomUuidV4();
    const spent = await upload(tid2, encrypt(tid2));
    r.check(spent.status === 410, 'a spent upload token -> 410', String(spent.status));
    clean(r, land, 'landing', secrets);

    await request(`${ORIGINS.app}/api/requests/${requestId}`, { method: 'DELETE', headers: auth });
  } finally {
    kc(`ID=$($K get users -r seyf --config $C -q username="$U" -q exact=true --fields id --format csv --noquotes); [ -n "$ID" ] && $K delete users/$ID -r seyf --config $C`);
  }
}
