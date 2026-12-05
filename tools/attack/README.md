# Attack scripts (operator side)

These replace any demo-mode or tamper endpoint, which must never exist in the
API. They run on the host with the operator's credentials from `.env`.

Get a token for a demo user with the real PKCE flow (no direct grant):

    TOKEN=$(node tools/smoke/oidc-login.mjs kamran --print-token)

| Script | Attack | Expected result |
|---|---|---|
| `node tools/attack/flip-byte.mjs <transferId> [offset]` | Operator flips one ciphertext byte in the store | Recipient's browser refuses to decrypt, reports `DECRYPT_FAILED` |
| `tools/attack/edit-audit-row.sh <seq>` | DB admin disables the trigger and edits one audit row | `GET /api/audit/verify` reports the break at that `seq` |
| `node tools/attack/rebuild-audit-chain.mjs <seq>` | DB admin edits one row and recomputes every hash, so the chain verifies again | `verify` passes, but every earlier external anchor shows **Rewritten** on the auditor page |
| `tools/attack/edit-receipt-row.sh <transferId>` | DB admin moves the signed open time in a stored read receipt | The sender's Sent page shows "Receipt invalid" |
| `TOKEN=… tools/attack/replay-open.sh <transferId>` | Recipient replays the one-time open; `GET`/`HEAD` on it | 2nd and later `POST` 410, `GET`/`HEAD` 405 |
| `TOKEN=… node tools/attack/cross-user-open.mjs <transferId>` | Third user reads/opens someone else's transfer | 404/410 exactly as for a missing id; counters unchanged |
