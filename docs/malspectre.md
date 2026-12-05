# MalSpectre: recipient-consented detonation (#67)

A recipient who has opened a file and is unsure can send the decrypted copy, with explicit consent, to
the organisation's own sandbox. In this project that sandbox is **MalSpectre** (Windows Sandbox analysis
on the demo host). Seyf only calls MalSpectre's API; it never changes MalSpectre. The API side is in #67.

## Which MalSpectre Seyf talks to

| Where | MalSpectre | How |
|---|---|---|
| CI, local runs, the live server | the bundled mock, `infra/sandbox-mock/` | `COMPOSE_PROFILES=sandbox-mock` in `.env` |
| Demo host | the real MalSpectre on the same machine | the overlay `infra/malspectre/compose.malspectre.yaml` |

The mock has the three routes Seyf uses (`POST /api/auth/login`, `POST /api/analyses`, `GET /api/analyses/{id}`)
with MalSpectre's shapes. EICAR is `malicious`, an `MZ` header is `suspicious`, anything else is `clean`, and
every analysis is `complete` at once. It runs from the stock Node image with the script mounted read-only,
on an internal network shared with the API only.

## Credentials

`MALSPECTRE_USER` and `MALSPECTRE_PASSWORD` live in `.env` only (`infra/scripts/gen-env.sh --add-missing`
generates a pair for the mock). On the demo host, replace them with the dedicated MalSpectre account
(L1 role) for Seyf. Never commit them.

## Demo host: let the API reach MalSpectre

The API container sits on internal Docker networks only, so by itself it cannot reach anything outside
Docker. The overlay adds one ordinary bridge network and maps `host.docker.internal` to the host.

1. **Start MalSpectre on port 8000.** Bound to `127.0.0.1` is enough with Docker Desktop and is the safer
   choice: `host.docker.internal` reaches services on the host's loopback, and nothing is open to the LAN.
2. **Only if step 5 fails** (some Docker setups do not forward to the host's loopback): bind MalSpectre to
   `0.0.0.0:8000` and allow that port from Docker only, not from the LAN (PowerShell as administrator):
   ```powershell
   New-NetFirewallRule -DisplayName "MalSpectre from Docker" -Direction Inbound -Protocol TCP `
     -LocalPort 8000 -RemoteAddress 172.16.0.0/12,192.168.65.0/24 -Action Allow
   ```
3. **Set the account** in `.env`: `MALSPECTRE_USER`, `MALSPECTRE_PASSWORD`. `MALSPECTRE_URL` is optional
   (default `http://host.docker.internal:8000`). Leave `COMPOSE_PROFILES` without `sandbox-mock`.
4. **Start Seyf with the overlay:**
   ```sh
   docker compose -f compose.yaml -f infra/malspectre/compose.malspectre.yaml up -d
   ```
5. **Check from inside the API container** (prints `200`; `401` means wrong account, an error means no route):
   ```sh
   docker compose -f compose.yaml -f infra/malspectre/compose.malspectre.yaml exec api node -e \
     "fetch(process.env.MALSPECTRE_URL+'/api/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:process.env.MALSPECTRE_USER,password:process.env.MALSPECTRE_PASSWORD})}).then(r=>console.log(r.status),e=>console.log('no route:',e.cause?.code??e.message))"
   ```

Checked on Docker Desktop for macOS: a container on internal networks only cannot reach the host
(`Network unreachable`); with the extra bridge it reaches a host service bound to `127.0.0.1`. **Not yet
checked on the Windows demo host.**

## What leaves end-to-end encryption

Detonation is the one place where plaintext leaves the browser, and only after the recipient consents.
The bytes go through the API to MalSpectre and are not stored by Seyf; the audit chain records
`SANDBOX_SUBMITTED` and `SANDBOX_RESULT` with ids, a hash and the verdict only.
