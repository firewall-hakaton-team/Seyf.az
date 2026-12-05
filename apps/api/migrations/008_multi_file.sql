ALTER TABLE transfer DROP CONSTRAINT transfer_ct_len_check;
ALTER TABLE transfer ADD CONSTRAINT transfer_ct_len_check CHECK (ct_len >= 0 AND ct_len <= 262144000);
