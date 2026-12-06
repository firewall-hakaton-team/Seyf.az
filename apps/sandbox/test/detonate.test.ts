import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findingsFromReport, isRunnable, parseId, runAs, sandboxName, wsbConfig } from '../src/detonate.ts';
import { combine } from '../src/server.ts';

const MZ = Buffer.from([0x4d, 0x5a, 0, 0]);
const TXT = Buffer.from('hello');

test('runs executables by magic and scripts by extension, nothing else', () => {
  assert.equal(isRunnable(MZ, 'report.pdf'), true);
  assert.equal(isRunnable(TXT, 'run.ps1'), true);
  assert.equal(isRunnable(TXT, 'x.BAT'), true);
  assert.equal(isRunnable(TXT, 'notes.txt'), false);
  assert.equal(isRunnable(TXT, 'a.docx'), false);
});

test('sandbox file name keeps only the extension', () => {
  assert.equal(sandboxName(TXT, '..\\..\\evil name.PS1'), 'sample.ps1');
  assert.equal(sandboxName(MZ, 'noext'), 'sample.exe');
  assert.equal(sandboxName(TXT, 'noext'), 'sample.bin');
});

test('config: no network, read-only input, writable output only', () => {
  const c = wsbConfig('D:/jobs/in', 'D:/jobs/out & <x>');
  assert.match(c, /<Networking>Disable<\/Networking>/);
  assert.match(c, /<ClipboardRedirection>Disable<\/ClipboardRedirection>/);
  assert.ok(c.includes(String.raw`<HostFolder>D:/jobs/in</HostFolder><SandboxFolder>C:\seyf\in</SandboxFolder><ReadOnly>true</ReadOnly>`));
  assert.ok(c.includes(String.raw`<HostFolder>D:/jobs/out &amp; &lt;x&gt;</HostFolder><SandboxFolder>C:\seyf\out</SandboxFolder><ReadOnly>false</ReadOnly>`));
  assert.doesNotMatch(c, /LogonCommand/);
});

test('report to findings', () => {
  assert.deepEqual(findingsFromReport({ started: true }), ['DYN_EXECUTED']);
  assert.deepEqual(
    findingsFromReport({ started: true, processes: ['reg.exe'], runKeys: ['HKCU/Run/x'], scheduledTasks: ['/t'], startupFiles: ['s.lnk'], droppedFiles: ['a.exe'] }),
    ['DYN_EXECUTED', 'DYN_CHILD_PROCESS', 'DYN_PERSISTENCE_RUN_KEY', 'DYN_PERSISTENCE_TASK', 'DYN_PERSISTENCE_STARTUP', 'DYN_DROPPED_EXECUTABLE'],
  );
});

test('verdict: persistence is malicious, a quiet executable is not', () => {
  assert.equal(combine({ verdict: 'malicious', findings: ['EXECUTABLE_PE'] }, ['DYN_EXECUTED']).verdict, 'suspicious');
  assert.equal(combine({ verdict: 'malicious', findings: ['EXECUTABLE_PE'] }, ['DYN_EXECUTED', 'DYN_PERSISTENCE_RUN_KEY']).verdict, 'malicious');
  assert.equal(combine({ verdict: 'clean', findings: [] }, ['DYN_EXECUTED']).verdict, 'clean');
  const failed = combine({ verdict: 'malicious', findings: ['EXECUTABLE_PE'] }, null);
  assert.equal(failed.verdict, 'malicious');
  assert.deepEqual(failed.findings, ['EXECUTABLE_PE', 'DYN_NOT_RUN']);
});

test('parses the id from wsb start --raw', () => {
  assert.equal(parseId('{ "Id": "41854dab-928c-424b-831a-4bcdc98c10fc" }'), '41854dab-928c-424b-831a-4bcdc98c10fc');
  assert.throws(() => parseId('error'));
});

test('the monitor runs as SYSTEM headless, in the logged-on session only when the window is shown', () => {
  assert.equal(runAs(false), 'System');
  assert.equal(runAs(true), 'ExistingLogin');
});
