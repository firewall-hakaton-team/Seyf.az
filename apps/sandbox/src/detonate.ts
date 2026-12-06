/**
 * Dynamic analysis in Windows Sandbox (#67), used when the service runs on a Windows host with
 * DETONATE=wsb. Each job gets a fresh disposable VM via the `wsb` CLI:
 *
 *   - networking, vGPU, clipboard, audio, video, printer redirection off;
 *   - C:\seyf\in  = sample + job.json + monitor.ps1, mapped READ-ONLY;
 *   - C:\seyf\out = report.json, the only writable mapping;
 *   - `wsb exec` runs the monitor inside the VM (as SYSTEM; with DETONATE_SHOW=1 in the visible desktop session); it starts the sample, watches its process tree, Run keys, scheduled
 *     tasks and dropped executables, then writes the report; the VM is stopped and discarded.
 *
 * DETONATE_SHOW=1 (demo): the VM window opens on the host's desktop (`wsb connect`) and the monitor and the sample
 * run in the sandbox's logged-on session, so the run can be watched. Same isolation; the window closes with the VM.
 *
 * The host never runs or opens the sample. Windows Sandbox allows one VM at a time, so jobs queue.
 * Host files are deleted after every job, whatever happened.
 */
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DYNAMIC_FINDINGS = [
  'DYN_EXECUTED',
  'DYN_CHILD_PROCESS',
  'DYN_PERSISTENCE_RUN_KEY',
  'DYN_PERSISTENCE_TASK',
  'DYN_PERSISTENCE_STARTUP',
  'DYN_DROPPED_EXECUTABLE',
] as const;
export type DynamicFinding = (typeof DYNAMIC_FINDINGS)[number];

/** These alone make a file malicious: it tried to survive a reboot. */
export const DYNAMIC_MALICIOUS: ReadonlySet<DynamicFinding> = new Set(['DYN_PERSISTENCE_RUN_KEY', 'DYN_PERSISTENCE_TASK', 'DYN_PERSISTENCE_STARTUP']);

const RUNNABLE = /\.(exe|scr|com|bat|cmd|ps1|js|jse|vbs|vbe|wsf|hta)$/i;
const MONITOR = fileURLToPath(new URL('./monitor.ps1', import.meta.url));
const MONITOR_CMD = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\\seyf\\in\\monitor.ps1';

export interface Report {
  started?: boolean;
  processes?: string[];
  runKeys?: string[];
  scheduledTasks?: string[];
  droppedFiles?: string[];
  startupFiles?: string[];
}

export interface DetonateOptions {
  runSeconds: number;
  /** boot + shutdown allowance on top of runSeconds */
  bootSeconds: number;
  /** open the VM window (DETONATE_SHOW=1) */
  show?: boolean;
}

/** Demo: open the VM window and run the sample in its visible session. */
export function showEnabled(): boolean {
  return process.env.DETONATE_SHOW === '1';
}

/** Who runs the monitor: SYSTEM in a headless VM, the logged-on sandbox user when the window is shown. */
export function runAs(show: boolean): 'System' | 'ExistingLogin' {
  return show ? 'ExistingLogin' : 'System';
}

export function wsbEnabled(): boolean {
  return process.platform === 'win32' && process.env.DETONATE === 'wsb';
}

/** Run it only when Windows would: an executable by magic, or a script/executable extension. */
export function isRunnable(bytes: Buffer, filename: string): boolean {
  return (bytes.length >= 2 && bytes[0] === 0x4d && bytes[1] === 0x5a) || RUNNABLE.test(filename);
}

/** A name safe for the sandbox file system that keeps the extension Windows dispatches on. */
export function sandboxName(bytes: Buffer, filename: string): string {
  const ext = /\.([A-Za-z0-9]{1,8})$/.exec(filename)?.[1]?.toLowerCase() ?? (bytes[0] === 0x4d && bytes[1] === 0x5a ? 'exe' : 'bin');
  return `sample.${ext}`;
}

export function findingsFromReport(r: Report): DynamicFinding[] {
  const f = new Set<DynamicFinding>();
  if (r.started) f.add('DYN_EXECUTED');
  if (r.processes?.length) f.add('DYN_CHILD_PROCESS');
  if (r.runKeys?.length) f.add('DYN_PERSISTENCE_RUN_KEY');
  if (r.scheduledTasks?.length) f.add('DYN_PERSISTENCE_TASK');
  if (r.startupFiles?.length) f.add('DYN_PERSISTENCE_STARTUP');
  if (r.droppedFiles?.length) f.add('DYN_DROPPED_EXECUTABLE');
  return DYNAMIC_FINDINGS.filter((x) => f.has(x));
}

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function wsbConfig(inDir: string, outDir: string): string {
  return [
    '<Configuration>',
    '<Networking>Disable</Networking>',
    '<vGPU>Disable</vGPU>',
    '<ClipboardRedirection>Disable</ClipboardRedirection>',
    '<AudioInput>Disable</AudioInput>',
    '<VideoInput>Disable</VideoInput>',
    '<PrinterRedirection>Disable</PrinterRedirection>',
    '<ProtectedClient>Enable</ProtectedClient>',
    '<MappedFolders>',
    `<MappedFolder><HostFolder>${xml(inDir)}</HostFolder><SandboxFolder>C:\\seyf\\in</SandboxFolder><ReadOnly>true</ReadOnly></MappedFolder>`,
    `<MappedFolder><HostFolder>${xml(outDir)}</HostFolder><SandboxFolder>C:\\seyf\\out</SandboxFolder><ReadOnly>false</ReadOnly></MappedFolder>`,
    '</MappedFolders>',
    '</Configuration>',
  ].join('');
}

function wsb(args: string[], timeoutMs = 120_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('wsb', args, { timeout: timeoutMs, windowsHide: true }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let queue: Promise<unknown> = Promise.resolve();

/** Detonate one file; resolves with its dynamic findings, or null when the run produced no report. */
export function detonate(bytes: Buffer, filename: string, opts: DetonateOptions): Promise<DynamicFinding[] | null> {
  const run = queue.then(() => runOne(bytes, filename, opts));
  queue = run.catch(() => undefined);
  return run;
}

async function runOne(bytes: Buffer, filename: string, opts: DetonateOptions): Promise<DynamicFinding[] | null> {
  const root = join(tmpdir(), 'seyf-detonate', randomUUID());
  const inDir = join(root, 'in');
  const outDir = join(root, 'out');
  let id: string | null = null;
  try {
    await mkdir(inDir, { recursive: true });
    await mkdir(outDir, { recursive: true });
    const name = sandboxName(bytes, filename);
    await writeFile(join(inDir, name), bytes);
    const show = opts.show === true;
    await writeFile(join(inDir, 'job.json'), JSON.stringify({ name, runSeconds: opts.runSeconds, show }));
    await copyFile(MONITOR, join(inDir, 'monitor.ps1'));

    const started = await wsb(['start', '--raw', '--config', wsbConfig(inDir, outDir)]);
    id = parseId(started);
    // The window is a remote session to the VM; it logs the sandbox user on, which ExistingLogin needs.
    if (show) spawn('wsb', ['connect', '--id', id], { detached: true, stdio: 'ignore' }).unref();
    const report = join(outDir, 'report.json');
    // A CLI-started sandbox has no logged-on user, so the monitor runs through `wsb exec` as SYSTEM;
    // shown, it runs in the session the window logged on.
    // exec fails until the VM has booted; after that it blocks until the monitor is done.
    const bootDeadline = Date.now() + opts.bootSeconds * 1000;
    for (;;) {
      try {
        await wsb(['exec', '--id', id, '--run-as', runAs(show), '--command', MONITOR_CMD], (opts.runSeconds + 90) * 1000);
        break;
      } catch {
        if (Date.now() > bootDeadline) return null;
        await sleep(3000);
      }
    }
    if (!existsSync(report)) return null;
    const text = (await readFile(report, 'utf8')).replace(/^\uFEFF/, '');
    return findingsFromReport(JSON.parse(text) as Report);
  } catch {
    return null;
  } finally {
    if (id) await wsb(['stop', '--id', id], 60_000).catch(() => undefined);
    // The VM is gone; give its file handles a moment before removing the job folder.
    await sleep(1500);
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }).catch(() => undefined);
  }
}

/** `wsb start --raw` prints JSON with the new environment's Id. */
export function parseId(out: string): string {
  try {
    const j = JSON.parse(out) as Record<string, unknown>;
    const v = j.Id ?? j.id ?? (j as { SandboxId?: unknown }).SandboxId;
    if (typeof v === 'string' && /^[0-9A-Fa-f-]{8,64}$/.test(v)) return v;
  } catch {}
  const m = /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/.exec(out);
  if (m) return m[0];
  throw new Error('no sandbox id');
}
