/**
 * File reputation (#67): what the antivirus engines on VirusTotal already know about these exact bytes.
 *
 * Only the SHA-256 is sent, never the file: VirusTotal shares uploaded files with its partners, which
 * would break Seyf's end-to-end promise. A file nobody has uploaded is simply "not seen". The lookup
 * runs only when VT_API_KEY is set and only for a file the recipient chose to check.
 */

export interface Reputation {
  source: 'virustotal';
  status: 'found' | 'not-found' | 'unavailable';
  /** engines that flagged it as malicious / suspicious, and how many gave an answer */
  malicious?: number;
  suspicious?: number;
  engines?: number;
  /** VirusTotal's family label, e.g. "trojan.emotet/doc" */
  label?: string | null;
  /** when VirusTotal last scanned it (ISO 8601) */
  scannedAt?: string | null;
  link?: string;
}

/** Engines flagging it before reputation alone raises the verdict. */
export const REPUTATION_MALICIOUS_AT = 5;

const VT = 'https://www.virustotal.com';
const SHA256 = /^[0-9a-f]{64}$/;

export function reputationEnabled(): boolean {
  return !!process.env.VT_API_KEY;
}

const count = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);

/** The parts of a VirusTotal v3 file object Seyf shows; anything unexpected is dropped. */
export function fromVirusTotal(sha256: string, body: unknown): Reputation {
  const attrs = (body as { data?: { attributes?: Record<string, unknown> } } | null)?.data?.attributes ?? {};
  const stats = (attrs.last_analysis_stats ?? {}) as Record<string, unknown>;
  // engines that gave a verdict; unsupported types, timeouts and failures are not answers
  const engines = count(stats.malicious) + count(stats.suspicious) + count(stats.undetected) + count(stats.harmless);
  const rawLabel = (attrs.popular_threat_classification as { suggested_threat_label?: unknown } | undefined)?.suggested_threat_label;
  const label = typeof rawLabel === 'string' ? rawLabel.replace(/[^\x20-\x7e]+/g, ' ').trim().slice(0, 80) || null : null;
  const date = count(attrs.last_analysis_date);
  return {
    source: 'virustotal',
    status: 'found',
    malicious: count(stats.malicious),
    suspicious: count(stats.suspicious),
    engines,
    label,
    scannedAt: date ? new Date(date * 1000).toISOString() : null,
    link: `${VT}/gui/file/${sha256}`,
  };
}

/** Never throws: no key means null (not configured); any failure is "unavailable". */
export async function lookupReputation(sha256: string, fetchImpl: typeof fetch = fetch): Promise<Reputation | null> {
  const key = process.env.VT_API_KEY;
  if (!key) return null;
  if (!SHA256.test(sha256)) return { source: 'virustotal', status: 'unavailable' };
  try {
    const res = await fetchImpl(`${VT}/api/v3/files/${sha256}`, {
      headers: { 'x-apikey': key, accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status === 404) return { source: 'virustotal', status: 'not-found', link: `${VT}/gui/file/${sha256}` };
    if (!res.ok) return { source: 'virustotal', status: 'unavailable' };
    return fromVirusTotal(sha256, await res.json());
  } catch {
    return { source: 'virustotal', status: 'unavailable' };
  }
}
