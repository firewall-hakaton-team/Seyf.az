# Consented sandbox detonation with Windows Sandbox (#67)

End-to-end encryption stays the default: the server never sees a file. A recipient who has opened a
file and is unsure about it can press **Detonate in sandbox** on the Open page. Only after a consent
dialog does the browser send the decrypted bytes to the API, which passes them to the sandbox
service, keeps only their SHA-256, size and the verdict, and writes `SANDBOX_SUBMITTED` and
`SANDBOX_RESULT` to the audit chain.

## Two modes, one API

`apps/sandbox` answers `POST /submit` and `GET /result/:id` in both modes.

| Mode | Where it runs | What it does |
|---|---|---|
| static (default) | the `sandbox` container, internal network only | static triage: executables, EICAR, Office macros and external relationships, risky PDF actions, script and double extensions |
| `DETONATE=wsb` | the Windows host | static triage, then every runnable file (Windows program by magic, or `.exe .scr .com .bat .cmd .ps1 .js .jse .vbs .vbe .wsf .hta`) runs in a fresh Windows Sandbox |

### What a detonation does

1. Writes the sample, `job.json` and `monitor.ps1` to a new host folder, mapped **read-only** at `C:\seyf\in`; a second empty folder is the only writable mapping (`C:\seyf\out`).
2. `wsb start` with networking, vGPU, clipboard, audio, video and printer redirection disabled.
3. `wsb exec --run-as System` runs the monitor (a CLI-started sandbox has no logged-on user). It copies the sample, starts it, and for `DETONATE_RUN_SECONDS` (default 30) watches its process tree, new Run/RunOnce values, new scheduled tasks, files dropped in the Startup folders and new executables/scripts in AppData, Temp and Public.
   With `-Show` (`DETONATE_SHOW=1`), `wsb connect` first opens the VM window on the host's desktop, and the monitor
   runs with `--run-as ExistingLogin` in the session that window logged on: the sample, its windows and the monitor's
   progress are visible, and the monitor shows what the sample did for 15 s before the VM goes away. Same VM settings.
4. `wsb stop`; the VM is discarded and the host folder deleted. Jobs queue: Windows Sandbox runs one VM at a time.

Findings `DYN_*` join the static ones. Persistence (Run key, scheduled task, Startup folder) is
**malicious**; any other finding, static or dynamic, makes it **suspicious** (so a program that ran
quietly is suspicious, not malicious as static triage alone would say). EICAR stays malicious and is
not run. If the run fails, the static verdict stands with `DYN_NOT_RUN`.

## Reputation (VirusTotal)

With `VT_API_KEY` in `.env`, `start.ps1` gives the detonator a VirusTotal key. While the file is
analysed, the detonator looks up **its SHA-256 only** (`GET /api/v3/files/<sha256>`). The file itself
is never uploaded: VirusTotal shares uploaded files with its partners, which would break end-to-end
encryption. The consent dialog says so.

- **found**: the report shows how many engines flag it, the family label, the last scan and a link.
  5 or more malicious engines make the verdict malicious (`REPUTATION_MALICIOUS`); fewer, or any
  suspicious, make it at least suspicious (`REPUTATION_FLAGGED`). Reputation never lowers a verdict.
- **not-found**: nobody has uploaded these bytes; usual for new or targeted files.
- **unavailable**: no answer (offline, rate limit of the free key, 4 a minute); the other checks stand.

The API keeps only counts, the label and the scan time (`sandbox_submission.reputation`, migration 013)
and rebuilds the link from the hash. The `sandbox` container on the internal network has no internet,
so lookups need the Windows-host detonator.

## Demo on a Windows host

Needs Windows 11 24H2 or later with Windows Sandbox enabled (`wsb.exe` on PATH) and Node 24.

```powershell
powershell -ExecutionPolicy Bypass -File infra\sandbox-host\start.ps1
```

To watch every detonation in the Windows Sandbox window (demo):

```powershell
powershell -ExecutionPolicy Bypass -File infra\sandbox-host\start.ps1 -Show
```

```powershell
docker compose -f compose.yaml -f infra/sandbox-host/compose.wsb.yaml up -d --build --wait
```

The detonator listens on `127.0.0.1:8090` only. `seyf-api` stays on its internal-only networks: the
override turns the `sandbox` service into a relay (`apps/sandbox/src/relay.ts`) that forwards the three
sandbox routes, and nothing else, to `host.docker.internal:8090`.

A harmless sample for the demo: a `.bat` that adds a Run value and copies `cmd.exe` to AppData comes
back **malicious** with `DYN_PERSISTENCE_RUN_KEY` and `DYN_DROPPED_EXECUTABLE` in about 45 seconds.
