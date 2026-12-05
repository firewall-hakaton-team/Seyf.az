import { describe, expect, it } from 'vitest';
import {
  canRevoke,
  checkCreateTransfer,
  hasRole,
  isNamedRecipient,
  isOwner,
  landingRole,
  openDenialReason,
  PolicyDenied,
  sameId,
  type OpenFacts,
} from '../src/policy/policy';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const T = '33333333-3333-4333-8333-333333333333';

describe('policy (A8: never nil == nil)', () => {
  it('sameId rejects null, undefined and empty on either side', () => {
    for (const [a, b] of [
      [null, null],
      [undefined, undefined],
      ['', ''],
      [A, null],
      [null, A],
      [A, undefined],
      [A, B],
    ] as const) {
      expect(sameId(a, b)).toBe(false);
    }
    expect(sameId(A, A)).toBe(true);
  });

  it('ownership and recipient checks reject missing principals and rows', () => {
    expect(isOwner({ userId: null }, { id: T, owner_id: null })).toBe(false);
    expect(isOwner({ userId: undefined }, { id: T, owner_id: undefined })).toBe(false);
    expect(isOwner(undefined, undefined)).toBe(false);
    expect(isOwner({ userId: A }, { id: T, owner_id: A })).toBe(true);
    expect(landingRole({ userId: null }, { id: T, owner_id: null }, [{ transfer_id: T, user_id: null }])).toBeNull();
    expect(landingRole({ userId: B }, { id: T, owner_id: A }, [{ transfer_id: T, user_id: B }])).toBe('recipient');
    expect(landingRole({ userId: B }, { id: T, owner_id: A }, [{ transfer_id: A, user_id: B }])).toBeNull();
    expect(canRevoke({ userId: A }, { id: T, owner_id: A }, { transfer_id: B, user_id: B })).toBe(false);
    expect(canRevoke({ userId: A }, { id: T, owner_id: A }, undefined)).toBe(false);
    expect(canRevoke({ userId: A }, { id: T, owner_id: A }, { transfer_id: T, user_id: B })).toBe(true);
    expect(isNamedRecipient({ userId: undefined }, { id: T }, { transfer_id: T, user_id: undefined })).toBe(false);
  });

  it('roles must be present in the principal', () => {
    expect(hasRole(undefined, 'seyf-auditor')).toBe(false);
    expect(hasRole({ roles: null }, 'seyf-auditor')).toBe(false);
    expect(hasRole({ roles: ['seyf-auditor'] }, '')).toBe(false);
    expect(hasRole({ roles: ['seyf-auditor'] }, 'seyf-auditor')).toBe(true);
  });

  it('label rules', () => {
    const now = new Date('2026-12-05T12:00:00Z');
    const base = {
      callerId: A,
      transferId: T,
      label: 'confidential' as const,
      expiresAt: new Date('2026-12-06T12:00:00Z'),
      maxOpens: 5,
      ctLen: 10,
      verdict: 'clean' as const,
      verdictRules: [],
      override: undefined,
      recipientIds: [B],
    };
    expect(checkCreateTransfer(base, now)).toEqual({ overrideUsed: false });
    expect(() => checkCreateTransfer({ ...base, maxOpens: 6 }, now)).toThrow(PolicyDenied);
    expect(() => checkCreateTransfer({ ...base, expiresAt: new Date('2026-12-12T12:00:01Z') }, now)).toThrow(PolicyDenied);
    expect(checkCreateTransfer({ ...base, expiresAt: new Date('2026-12-12T12:00:00Z') }, now)).toEqual({ overrideUsed: false });
    expect(() => checkCreateTransfer({ ...base, label: 'internal', verdict: 'flagged', verdictRules: ['AZ_FIN'] }, now)).toThrow(PolicyDenied);
    expect(
      checkCreateTransfer({ ...base, label: 'internal', verdict: 'flagged', verdictRules: ['AZ_FIN'], override: { reason: 'false-positive' } }, now),
    ).toEqual({ overrideUsed: true });
    expect(() => checkCreateTransfer({ ...base, recipientIds: [A] }, now)).toThrow(PolicyDenied);

    // Every label × verdict, with and without an override reason
    const labels = ['public', 'internal', 'confidential', 'strictly-confidential'] as const;
    const longEnough = new Date('2026-12-06T11:00:00Z'); // within every label's maximum
    for (const label of labels) {
      const high = label === 'confidential' || label === 'strictly-confidential';
      const b = { ...base, label, expiresAt: longEnough, maxOpens: 1 };
      expect(checkCreateTransfer({ ...b, verdict: 'clean' }, now)).toEqual({ overrideUsed: false });
      expect(() => checkCreateTransfer({ ...b, verdict: 'clean', override: { reason: 'business-need-approved' } }, now)).toThrow(PolicyDenied);
      for (const verdict of ['flagged', 'not-scanned'] as const) {
        const v = { ...b, verdict, verdictRules: verdict === 'flagged' ? (['AZ_IBAN'] as const) : [] };
        if (high) expect(checkCreateTransfer(v, now)).toEqual({ overrideUsed: false });
        else expect(() => checkCreateTransfer(v, now)).toThrow(PolicyDenied);
        expect(checkCreateTransfer({ ...v, override: { reason: 'business-need-approved' } }, now)).toEqual({ overrideUsed: true });
        expect(checkCreateTransfer({ ...v, override: { reason: 'recipient-authorised' } }, now)).toEqual({ overrideUsed: true });
      }
      expect(checkCreateTransfer({ ...b, verdict: 'flagged', verdictRules: ['AZ_IBAN'], override: { reason: 'false-positive' } }, now)).toEqual({ overrideUsed: true });
      expect(() => checkCreateTransfer({ ...b, verdict: 'not-scanned', override: { reason: 'false-positive' } }, now)).toThrow(PolicyDenied);
    }
    expect(() => checkCreateTransfer({ ...base, recipientIds: [B, B] }, now)).toThrow(PolicyDenied);
  });

  it('denial reasons', () => {
    const now = new Date();
    const f: OpenFacts = {
      transfer_exists: true,
      is_recipient: true,
      completed_at: now,
      deleted_at: null,
      approval_state: null,
      expires_at: new Date(now.getTime() + 1000),
      revoked_at: null,
      opens_used: 1,
      max_opens: 1,
      has_key: true,
      now,
    };
    expect(openDenialReason(undefined)).toBe('UNKNOWN_TRANSFER');
    expect(openDenialReason({ ...f, is_recipient: false })).toBe('NOT_RECIPIENT');
    expect(openDenialReason({ ...f, completed_at: null })).toBe('INCOMPLETE');
    expect(openDenialReason({ ...f, approval_state: 'pending' })).toBe('AWAITING_APPROVAL');
    expect(openDenialReason({ ...f, approval_state: 'rejected', deleted_at: now })).toBe('REJECTED');
    expect(openDenialReason({ ...f, revoked_at: now })).toBe('REVOKED');
    expect(openDenialReason({ ...f, expires_at: now })).toBe('EXPIRED');
    expect(openDenialReason(f)).toBe('EXHAUSTED');
    expect(openDenialReason({ ...f, opens_used: 0, has_key: false })).toBe('NO_KEY');
  });
});
