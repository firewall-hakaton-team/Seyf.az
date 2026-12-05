<div align="center">

# 🔐 Seyf

**Encrypted file exchange that runs on your own servers.**
*Seyf (S-E-Y-F): Azerbaijani for "a safe".*

Built at **FireWall 26** · Baku · 5–6 December 2026 · Task **C2**

![status](https://img.shields.io/badge/status-in%20development-orange)
![encryption](https://img.shields.io/badge/encryption-in%20the%20browser-blue)
![deploy](https://img.shields.io/badge/deploy-on--prem-green)

</div>

---

## The problem
Sensitive documents leave organisations as e-mail attachments and messenger messages. Nobody can say who opened them, how many times, or where they are stored.

## What Seyf does
- **Encrypts in the sender's browser.** The server stores ciphertext and sealed keys only.
- **One key per file, sealed to each recipient.** Only the people you choose can open it.
- **Expiring and one-time links**, enforced by the server.
- **Tamper-evident audit log.** Editing a past entry breaks the chain.
- **Policy check before sending.** Flags Azerbaijani identifiers (FIN, IBAN) on the sender's device, before encryption.
- **Watermarked viewer.** The recipient sees their name on the document.
- **Runs on your infrastructure** with your own identity system (Keycloak).

## How the key reaches the recipient
```
Sender's browser                     Server                     Recipient's browser
────────────────                     ──────                     ───────────────────
file ──encrypt(K)──► ciphertext ──────► object store ──────────► decrypt(K) ──► file
K ──seal(recipient public key)──► sealed key ──► database ──► open with private key ──► K
sign(manifest) ─────────────────────────────────────────────► verify sender signature
```
The server never holds `K` or any usable private key. It still sees metadata: who sent to whom, when, and the file size.

## Architecture
| Component | Technology |
|---|---|
| Web app | React + Vite (strict CSP) |
| Encryption | libsodium (in a Web Worker) |
| API | NestJS + PostgreSQL |
| Identity | Keycloak (OIDC + PKCE) |
| Object store | RustFS (S3-compatible) |
| Edge | Caddy (TLS 1.3) |
| Delivery | Docker Compose, one command |

## Quick start
> 🚧 Being built during the hackathon. Instructions land here with the first working version.

```bash
git clone https://github.com/firewall-hakaton-team/Seyf.az.git
cd Seyf.az
docker compose up
```

## Security
- Authentication on every non-public endpoint (global guard, deny by default)
- Authorization checked on the server for every request
- Validated input, parameterized SQL only
- No secrets in the repository; no sensitive data in logs
- Dependency and image scanning in CI
- Threat model: `docs/THREAT_MODEL.md` *(in progress)*

Known limits are stated in the threat model, not hidden.

## Docs
- [Build plan](docs/plan.md)

## Team
| Name | Role |
|---|---|
| Umud | Team lead, UI |
| Nijat | Cryptography and keys |
| Aliyyiakbar | Backend |
| Artoghrul | Platform, security and compliance |
