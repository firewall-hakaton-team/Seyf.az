import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { auditCount, auth, createTestApp, dbDigest, newEnrolledUser, sendTransfer, type TestCtx, type TestUser } from './helpers';

describe('dual control for strictly-confidential transfers', () => {
  let ctx: TestCtx;
  let leyla: TestUser;
  let rauf: TestUser;
  let nigar: TestUser;
  let elnur: TestUser;

  beforeAll(async () => {
    ctx = await createTestApp();
    leyla = await newEnrolledUser(ctx, 'leyla', ['seyf-approver']);
    rauf = await newEnrolledUser(ctx, 'rauf');
    nigar = await newEnrolledUser(ctx, 'nigar', ['seyf-approver']);
    elnur = await newEnrolledUser(ctx, 'elnur', ['seyf-approver']);
  });
  afterAll(async () => {
    await ctx.close();
  });
  beforeEach(() => {
    ctx.mailer.sent.length = 0;
  });

  const open = (u: TestUser, id: string) => request(ctx.http).post(`/api/transfers/${id}/open`).set(auth(u));
  const list = (u: TestUser) => request(ctx.http).get('/api/approvals').set(auth(u));
  const approve = (u: TestUser, id: string) => request(ctx.http).post(`/api/approvals/${id}/approve`).set(auth(u));
  const reject = (u: TestUser, id: string, body: unknown) =>
    request(ctx.http).post(`/api/approvals/${id}/reject`).set(auth(u)).send(body as object);
  const strict = () =>
    sendTransfer(ctx, leyla, [rauf], { label: 'strictly-confidential', maxOpens: 1, verdict: 'flagged', verdictRules: ['AZ_IBAN'], override: { reason: 'business-need-approved' } });

  async function refusedUnchanged(call: () => Promise<request.Response>, status: number) {
    const before = await dbDigest(ctx);
    const r = await call();
    expect(r.status, JSON.stringify(r.body)).toBe(status);
    expect(await dbDigest(ctx)).toEqual(before);
    return r;
  }

  async function lastDenial(transferId: string) {
    const r = await ctx.owner.query(
      "SELECT detail->>'reason' AS reason FROM audit_event WHERE action = 'OPEN_DENIED' AND detail->>'transferId' = $1 ORDER BY seq DESC LIMIT 1",
      [transferId],
    );
    return r.rows[0]?.reason as string | undefined;
  }

  it('holds a strictly-confidential transfer until a second person approves it', async () => {
    const t = await strict();
    expect(await auditCount(ctx, 'APPROVAL_REQUESTED', t.transferId)).toBe(1);
    const approverMail = ctx.mailer.sent.map((m) => m.to);
    expect(approverMail).toEqual(expect.arrayContaining([elnur.email, nigar.email]));
    expect(approverMail).not.toContain(leyla.email);
    expect(approverMail).not.toContain(rauf.email);
    for (const m of ctx.mailer.sent) {
      expect(m.subject).toMatch(/^Approval needed for a file from .+ in Seyf$/);
      expect(m.text).toContain('https://seyf.test/approvals');
      expect(m.text).not.toContain(String(t.body.ctLen));
      expect(m.text).not.toContain(t.body.metaCt);
    }

    const landing = await request(ctx.http).get(`/api/transfers/${t.transferId}`).set(auth(rauf));
    expect(landing.body.approval).toBe('pending');
    expect(landing.body.self.openable).toBe(false);
    const inbox = await request(ctx.http).get('/api/transfers/inbox').set(auth(rauf));
    expect(inbox.body.find((i: { transferId: string }) => i.transferId === t.transferId)).toMatchObject({ approval: 'pending', openable: false });

    expect((await open(rauf, t.transferId)).status).toBe(410);
    expect(await lastDenial(t.transferId)).toBe('AWAITING_APPROVAL');

    ctx.mailer.sent.length = 0;
    expect((await approve(nigar, t.transferId)).status).toBe(204);
    expect(await auditCount(ctx, 'APPROVED', t.transferId)).toBe(1);
    expect(ctx.mailer.sent.map((m) => m.to)).toEqual([rauf.email]);

    const opened = await open(rauf, t.transferId);
    expect(opened.status).toBe(200);
    expect(opened.body.sealedKey).toBeTruthy();

    const sent = await request(ctx.http).get('/api/transfers/sent').set(auth(leyla));
    const item = sent.body.find((s: { transferId: string }) => s.transferId === t.transferId);
    expect(item.approval.state).toBe('approved');
    expect(item.approval.decidedAt).toEqual(expect.any(String));
    expect(item.approval.reason).toBeNull();

    await refusedUnchanged(() => approve(elnur, t.transferId), 404);
  });

  it('never lets the sender approve or reject their own transfer, even as an approver', async () => {
    const t = await strict();
    expect((await list(leyla)).body.map((i: { transferId: string }) => i.transferId)).not.toContain(t.transferId);
    await refusedUnchanged(() => approve(leyla, t.transferId), 404);
    await refusedUnchanged(() => reject(leyla, t.transferId, { reason: 'wrong-label' }), 404);
    expect((await open(rauf, t.transferId)).status).toBe(410);

    const bypass = ctx.owner.query('UPDATE transfer SET approval_state = $2, decided_by = owner_id, decided_at = now() WHERE id = $1', [
      t.transferId,
      'approved',
    ]);
    await expect(bypass).rejects.toThrow(/transfer_four_eyes_check/);
  });

  it('refuses people without the approver role', async () => {
    const t = await strict();
    await refusedUnchanged(() => list(rauf), 403);
    await refusedUnchanged(() => approve(rauf, t.transferId), 403);
    await refusedUnchanged(() => reject(rauf, t.transferId, { reason: 'wrong-label' }), 403);
  });

  it('shows the approver the label, people, size and override reason, but no content or keys', async () => {
    const t = await strict();
    const items = (await list(nigar)).body as Record<string, unknown>[];
    const item = items.find((i) => i.transferId === t.transferId)!;
    expect(item).toMatchObject({
      label: 'strictly-confidential',
      senderId: leyla.id,
      ctLen: t.body.ctLen,
      maxOpens: 1,
      verdict: 'flagged',
      verdictRules: ['AZ_IBAN'],
      overrideReason: 'business-need-approved',
      recipients: [{ userId: rauf.id, email: rauf.email, displayName: expect.any(String) }],
    });
    expect(Object.keys(item).sort()).toEqual(
      ['createdAt', 'ctLen', 'expiresAt', 'label', 'maxOpens', 'overrideReason', 'recipients', 'senderDisplayName', 'senderEmail', 'senderId', 'transferId', 'verdict', 'verdictRules'].sort(),
    );
  });

  it('a rejection ends the transfer with a reason, and recipients can never open it', async () => {
    const t = await strict();
    ctx.mailer.sent.length = 0;
    await refusedUnchanged(() => reject(nigar, t.transferId, {}), 400);
    await refusedUnchanged(() => reject(nigar, t.transferId, { reason: 'because' }), 400);
    expect((await reject(nigar, t.transferId, { reason: 'wrong-recipient' })).status).toBe(204);
    expect(await auditCount(ctx, 'REJECTED', t.transferId)).toBe(1);
    expect(await auditCount(ctx, 'TRANSFER_DELETED', t.transferId)).toBe(1);
    expect(ctx.mailer.sent).toHaveLength(0);

    expect((await open(rauf, t.transferId)).status).toBe(410);
    expect(await lastDenial(t.transferId)).toBe('REJECTED');
    const keys = await ctx.owner.query('SELECT count(*)::int AS n FROM recipient WHERE transfer_id = $1 AND sealed_key IS NOT NULL', [t.transferId]);
    expect(keys.rows[0].n).toBe(0);

    const sent = await request(ctx.http).get('/api/transfers/sent').set(auth(leyla));
    const item = sent.body.find((s: { transferId: string }) => s.transferId === t.transferId);
    expect(item).toMatchObject({ deleted: true, approval: { state: 'rejected', reason: 'wrong-recipient' } });
    await refusedUnchanged(() => approve(elnur, t.transferId), 404);
  });

  it('lower labels need no approval and cannot be approved', async () => {
    const t = await sendTransfer(ctx, leyla, [rauf], { label: 'confidential' });
    expect(ctx.mailer.sent.map((m) => m.to)).toEqual([rauf.email]);
    await refusedUnchanged(() => approve(nigar, t.transferId), 404);
    const sent = await request(ctx.http).get('/api/transfers/sent').set(auth(leyla));
    expect(sent.body.find((s: { transferId: string }) => s.transferId === t.transferId).approval).toBeNull();
    expect((await open(rauf, t.transferId)).status).toBe(200);
  });

  it('refuses decisions on an expired or unknown transfer', async () => {
    const t = await strict();
    await ctx.owner.query("UPDATE transfer SET expires_at = now() - interval '1 minute' WHERE id = $1", [t.transferId]);
    expect((await list(nigar)).body.map((i: { transferId: string }) => i.transferId)).not.toContain(t.transferId);
    await refusedUnchanged(() => approve(nigar, t.transferId), 404);
    await refusedUnchanged(() => approve(nigar, '6f1d2a8e-1b7c-4c3e-9a5f-2d4b6c8e0a1f'), 404);
  });
});
