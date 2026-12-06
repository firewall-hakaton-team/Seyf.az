import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { fromVirusTotal, lookupReputation } from '../src/reputation.ts';
import { withReputation } from '../src/server.ts';

const H = 'a'.repeat(64);
const VT_BODY = {
  data: {
    attributes: {
      last_analysis_stats: { malicious: 61, suspicious: 2, undetected: 9, harmless: 0, timeout: 1, 'type-unsupported': 3, failure: 0 },
      popular_threat_classification: { suggested_threat_label: 'virus.eicar/test\u0007' },
      last_analysis_date: 1764979200,
    },
  },
};

afterEach(() => delete process.env.VT_API_KEY);

function fakeFetch(status: number, body: unknown, seen: { url?: string; init?: RequestInit } = {}): typeof fetch {
  return (async (url: string, init?: RequestInit) => {
    seen.url = url;
    seen.init = init;
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
}

test('VirusTotal answer: counts engines that gave a verdict, cleans the label, links the report', () => {
  const r = fromVirusTotal(H, VT_BODY);
  assert.deepEqual(r, {
    source: 'virustotal',
    status: 'found',
    malicious: 61,
    suspicious: 2,
    engines: 72,
    label: 'virus.eicar/test',
    scannedAt: '2025-12-06T00:00:00.000Z',
    link: `https://www.virustotal.com/gui/file/${H}`,
  });
  assert.deepEqual(fromVirusTotal(H, { junk: true }), { source: 'virustotal', status: 'found', malicious: 0, suspicious: 0, engines: 0, label: null, scannedAt: null, link: `https://www.virustotal.com/gui/file/${H}` });
});

test('lookup sends only the hash, with the key in a header; no key means no lookup', async () => {
  assert.equal(await lookupReputation(H, fakeFetch(200, VT_BODY)), null);
  process.env.VT_API_KEY = 'k';
  const seen: { url?: string; init?: RequestInit } = {};
  const r = await lookupReputation(H, fakeFetch(200, VT_BODY, seen));
  assert.equal(r?.status, 'found');
  assert.equal(seen.url, `https://www.virustotal.com/api/v3/files/${H}`);
  assert.equal((seen.init?.headers as Record<string, string>)['x-apikey'], 'k');
  assert.equal(seen.init?.body, undefined);
});

test('unknown file is "not seen"; errors and bad hashes are "unavailable"', async () => {
  process.env.VT_API_KEY = 'k';
  assert.equal((await lookupReputation(H, fakeFetch(404, {})))?.status, 'not-found');
  assert.equal((await lookupReputation(H, fakeFetch(429, {})))?.status, 'unavailable');
  const boom = (async () => { throw new Error('offline'); }) as unknown as typeof fetch;
  assert.equal((await lookupReputation(H, boom))?.status, 'unavailable');
  assert.equal((await lookupReputation('../../etc', fakeFetch(200, VT_BODY)))?.status, 'unavailable');
});

test('reputation only raises the verdict', () => {
  const clean = { verdict: 'clean' as const, findings: [] };
  const found = (malicious: number, suspicious = 0) => ({ source: 'virustotal' as const, status: 'found' as const, malicious, suspicious, engines: 70 });
  assert.deepEqual(withReputation(clean, found(0)), clean);
  assert.deepEqual(withReputation(clean, found(2)), { verdict: 'suspicious', findings: ['REPUTATION_FLAGGED'] });
  assert.deepEqual(withReputation(clean, found(0, 1)), { verdict: 'suspicious', findings: ['REPUTATION_FLAGGED'] });
  assert.deepEqual(withReputation(clean, found(5)), { verdict: 'malicious', findings: ['REPUTATION_MALICIOUS'] });
  assert.equal(withReputation({ verdict: 'malicious', findings: ['EICAR'] }, found(2)).verdict, 'malicious');
  assert.deepEqual(withReputation(clean, { source: 'virustotal', status: 'not-found' }), clean);
  assert.deepEqual(withReputation(clean, null), clean);
});
