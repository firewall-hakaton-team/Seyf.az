ALTER TABLE app_user ADD COLUMN is_approver boolean NOT NULL DEFAULT false;

ALTER TABLE transfer
  ADD COLUMN approval_state text CHECK (approval_state IN ('pending', 'approved', 'rejected')),
  ADD COLUMN decided_by     uuid REFERENCES app_user (id),
  ADD COLUMN decided_at     timestamptz,
  ADD COLUMN reject_reason  text CHECK (reject_reason IN ('wrong-recipient', 'wrong-label', 'not-authorised', 'needs-more-information')),
  ADD CONSTRAINT transfer_decision_check CHECK (
    (approval_state IN ('approved', 'rejected')) = (decided_by IS NOT NULL AND decided_at IS NOT NULL)
    AND (reject_reason IS NULL OR approval_state = 'rejected')
    AND (approval_state <> 'rejected' OR reject_reason IS NOT NULL)
  ),
  ADD CONSTRAINT transfer_four_eyes_check CHECK (decided_by IS NULL OR decided_by <> owner_id);

CREATE INDEX transfer_pending_approval_idx ON transfer (created_at) WHERE approval_state = 'pending';

ALTER TABLE audit_event DROP CONSTRAINT audit_event_action_check;
ALTER TABLE audit_event ADD CONSTRAINT audit_event_action_check CHECK (action IN (
  'KEY_REGISTERED', 'KEY_CHANGED', 'KEY_RESET', 'RECOVERY_USED', 'TRANSFER_CREATED',
  'TRANSFER_COMPLETED', 'POLICY_OVERRIDE', 'UNVERIFIED_RECIPIENT_OVERRIDE', 'OPEN_GRANTED',
  'OPEN_DENIED', 'DOWNLOAD_URL_ISSUED', 'RECIPIENT_REVOKED', 'TRANSFER_DELETED',
  'DECRYPT_FAILED', 'AUDIT_VERIFIED', 'WATERMARK_LOOKUP',
  'GUEST_OPEN_GRANTED', 'GUEST_OPEN_DENIED', 'GUEST_REVOKED', 'RECEIPT_SIGNED',
  'APPROVAL_REQUESTED', 'APPROVED', 'REJECTED'));
