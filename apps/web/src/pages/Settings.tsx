import { useEffect, useState } from 'react';
import type { TransparencyEntry } from '@seyf/contracts';
import { fromB64, sha256, toB64 } from '@seyf/crypto';
import { GuardianSetupCard } from '../components/GuardianSetup';
import { KeyExportCard } from '../components/KeyExportCard';
import { Fingerprint, PageHead } from '../components/ui';
import { api } from '../lib/api';
import { useApp } from '../lib/context';
import type { ContactPin } from '../lib/db';
import { formatDateTime } from '../lib/format';
import type { ThemePref } from '../lib/theme';
import { historyOf } from '../lib/transparency';

/* Settings: Security (what proves your files are yours alone), Devices (the Windows app), Appearance. */

function AnchorLine() {
  const { anchor } = useApp();
  switch (anchor.status) {
    case 'ok':
      return <p className="status ok">Audit anchor #{anchor.seq} matches.</p>;
    case 'first':
      return <p className="status">Recorded on this visit. It is checked the next time you open Seyf here.</p>;
    case 'changed':
      return (
        <p className="status bad" role="alert">
          The audit history changed: entry #{anchor.seq} {anchor.detail}. Tell your security team.
        </p>
      );
    case 'error':
      return <p className="status">Not checked this time: the server did not answer. It is checked again next time.</p>;
    default:
      return <p className="status">Checking…</p>;
  }
}

function KeyHistory() {
  const { me } = useApp();
  const [history, setHistory] = useState<TransparencyEntry[] | null>(null);
  const [ownHash, setOwnHash] = useState<string | null>(null);
  useEffect(() => {
    void historyOf(me.userId).then(setHistory, () => setHistory([]));
    void api.myKeys().then(async (k) => setOwnHash(toB64(await sha256(fromB64(k.keyRecord)))), () => setOwnHash(null));
  }, [me.userId]);
  if (history === null) return <p className="muted small">Loading…</p>;
  if (history.length === 0) return <p className="muted small">No entries.</p>;
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th>When</th>
            <th>Entry</th>
            <th>What</th>
          </tr>
        </thead>
        <tbody>
          {history.map((e) => (
            <tr key={e.seq}>
              <td className="nowrap muted">{formatDateTime(e.ts)}</td>
              <td className="num">#{e.seq}</td>
              <td>{e.kind === 'RESET' ? 'Keys reset by an administrator' : e.krHash === ownHash ? 'Keys registered (the ones on this device)' : 'Keys registered on another device'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const THEMES: { v: ThemePref; t: string }[] = [
  { v: 'system', t: 'Match the system' },
  { v: 'light', t: 'Light' },
  { v: 'dark', t: 'Dark' },
];

export function SettingsPage({ section }: { section: 'security' | 'devices' | null }) {
  const { ownFp, me, db, theme, setTheme } = useApp();
  const [contacts, setContacts] = useState<ContactPin[] | null>(null);
  useEffect(() => {
    void db.listContacts().then(setContacts);
  }, [db]);
  useEffect(() => {
    if (section) document.getElementById(section)?.scrollIntoView({ block: 'start' });
  }, [section]);

  return (
    <>
      <PageHead title="Settings" />
      <div className="settings">
        <section className="settings-sec" id="security" aria-labelledby="security-title">
          <h2 id="security-title">Security</h2>

          <div className="card card-pad stack">
            <h3>Your key fingerprint</h3>
            <p className="muted">People who send you files compare this with you, in person or on a call, to be sure only you can open them.</p>
            <Fingerprint value={ownFp} size="lg" />
            <p className="muted small">{me.email}</p>
          </div>

          <div className="card card-pad stack">
            <h3>Audit log check</h3>
            <p className="muted">Each time you open Seyf, this device checks that the server’s audit log still has the entry it saw last time, so its history cannot be quietly rewritten.</p>
            <AnchorLine />
          </div>

          <div className="card card-pad stack">
            <h3>Your key history</h3>
            <p className="muted">Every time keys are registered for you, the server records it in a signed log, which this device checks. If you see a registration you did not make, tell your security team.</p>
            <KeyHistory />
          </div>

          <GuardianSetupCard contacts={contacts} />
        </section>

        <section className="settings-sec" id="devices" aria-labelledby="devices-title">
          <h2 id="devices-title">Devices</h2>
          <div className="card card-pad stack">
            <h3>This browser</h3>
            <p className="muted">Your private keys are stored in this browser. Files are encrypted and decrypted here; the server only stores encrypted data.</p>
          </div>
          <KeyExportCard />
        </section>

        <section className="settings-sec" id="appearance" aria-labelledby="appearance-title">
          <h2 id="appearance-title">Appearance</h2>
          <div className="card card-pad">
            <fieldset className="field">
              <legend className="field-label">Theme</legend>
              <div className="segmented" role="radiogroup" aria-label="Theme">
                {THEMES.map((o) => (
                  <label className="seg" key={o.v}>
                    <input type="radio" name="theme" checked={theme === o.v} onChange={() => setTheme(o.v)} />
                    <span>{o.t}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          </div>
        </section>
      </div>
    </>
  );
}
