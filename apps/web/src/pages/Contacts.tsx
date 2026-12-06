import { useCallback, useEffect, useState } from 'react';
import { IconUsers } from '../components/Icons';
import { Badge, Button, Empty, Fingerprint, Loading, PageHead } from '../components/ui';
import { GuardianSetupCard } from '../components/GuardianSetup';
import { KeyExportCard } from '../components/KeyExportCard';
import { VerifyDialog } from '../components/VerifyDialog';
import { useApp } from '../lib/context';
import type { ContactPin, KeyLogEntry } from '../lib/db';
import { formatDateTime } from '../lib/format';
import { setVerified } from '../lib/trust';
import type { TransparencyEntry } from '@seyf/contracts';
import { fromB64, sha256, toB64 } from '@seyf/crypto';
import { api } from '../lib/api';
import { historyOf } from '../lib/transparency';

const LOG_TEXT: Record<KeyLogEntry['kind'], string> = {
  'first-contact': 'First contact, key pinned',
  'key-change-accepted': 'Changed key accepted',
  'key-change-blocked': 'Changed key blocked',
  'sender-key-changed': 'Sender key changed, open blocked',
  'marked-verified': 'Marked verified',
  'unmarked-verified': 'Verification removed',
};

export function ContactsPage() {
  const { db, ownFp, me } = useApp();
  const [contacts, setContacts] = useState<ContactPin[] | null>(null);
  const [log, setLog] = useState<KeyLogEntry[]>([]);
  const [confirm, setConfirm] = useState<ContactPin | null>(null);

  const load = useCallback(() => {
    void db.listContacts().then(setContacts);
    void db.listLog().then((l) => setLog(l.slice(0, 50)));
  }, [db]);
  useEffect(load, [load]);

  const [history, setHistory] = useState<TransparencyEntry[] | null>(null);
  const [ownHash, setOwnHash] = useState<string | null>(null);
  useEffect(() => {
    void historyOf(me.userId).then(setHistory, () => setHistory([]));
    void api.myKeys().then(async (k) => setOwnHash(toB64(await sha256(fromB64(k.keyRecord)))), () => setOwnHash(null));
  }, [me.userId]);

  const unmark = async (c: ContactPin) => {
    await setVerified(db, c, false);
    load();
  };

  return (
    <>
      <PageHead
        title="Contacts & keys"
        sub="Keys are pinned on first contact. A changed key stops you."
      />

      <div className="stack-lg">
        <section className="card card-pad">
          <div className="stack">
            <div>
              <h2 className="card-title">Your fingerprint</h2>
              <p className="muted small mt-4">Read it to a colleague so they can verify you.</p>
            </div>
            <Fingerprint value={ownFp} size="lg" />
            <div className="muted small">{me.email}</div>
          </div>
        </section>

        <KeyExportCard />

        <GuardianSetupCard contacts={contacts} />

        <section className="card">
          <div className="card-head">
            <h3>Your key in the transparency log</h3>
            <span className="muted small">Signed by the server, checked on this device</span>
          </div>
          <div className="card-body">
            {history === null ? (
              <p className="muted small">Loading…</p>
            ) : history.length === 0 ? (
              <p className="muted small">No entries.</p>
            ) : (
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
                      <td>
                        {e.kind === 'RESET'
                          ? 'Keys reset by an administrator'
                          : e.krHash === ownHash
                            ? 'Keys registered (the ones on this device)'
                            : 'Keys registered on another device'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <p className="muted small mt-12">If you see a registration you did not make, tell your security team.</p>
          </div>
        </section>

        <section className="card">
          <div className="card-head">
            <h3>Pinned contacts</h3>
            <span className="muted small">{contacts ? `${contacts.length} pinned` : ''}</span>
          </div>
          {contacts === null ? (
            <Loading />
          ) : contacts.length === 0 ? (
            <Empty icon={<IconUsers />} title="No contacts yet" />
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Person</th>
                    <th>Fingerprint</th>
                    <th>First seen</th>
                    <th>Status</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {contacts.map((c) => (
                    <tr key={c.userId}>
                      <td>
                        <div className="strong">{c.displayName || c.email}</div>
                        <div className="muted tiny">{c.email}</div>
                      </td>
                      <td>
                        <Fingerprint value={c.fpText} />
                      </td>
                      <td className="nowrap muted">{formatDateTime(c.firstSeen)}</td>
                      <td>
                        {c.verified ? (
                          <Badge tone="ok">Verified</Badge>
                        ) : (
                          <Badge tone="warn">Not verified</Badge>
                        )}
                      </td>
                      <td className="nowrap">
                        {c.verified ? (
                          <Button size="sm" variant="ghost" onClick={() => void unmark(c)}>
                            Unmark
                          </Button>
                        ) : (
                          <Button size="sm" onClick={() => setConfirm(c)}>
                            Verify
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="card">
          <div className="card-head">
            <h3>Key log on this device</h3>
            <span className="muted small">Newest first</span>
          </div>
          {log.length === 0 ? (
            <div className="card-body muted small">No entries yet.</div>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>When</th>
                    <th>Event</th>
                    <th>Person</th>
                    <th>Fingerprint</th>
                  </tr>
                </thead>
                <tbody>
                  {log.map((l) => (
                    <tr key={l.id}>
                      <td className="nowrap muted">{formatDateTime(l.at)}</td>
                      <td>
                        <Badge tone={l.kind.includes('changed') || l.kind === 'key-change-blocked' ? 'danger' : l.kind === 'marked-verified' ? 'ok' : 'neutral'}>{LOG_TEXT[l.kind]}</Badge>
                      </td>
                      <td>{l.email}</td>
                      <td className="mono tiny">
                        {l.oldFp ? (
                          <>
                            <span className="muted">{l.oldFp.split(' ').slice(0, 2).join(' ')}… → </span>
                          </>
                        ) : null}
                        {l.newFp ? `${l.newFp.split(' ').slice(0, 2).join(' ')}…` : ''}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      <VerifyDialog target={confirm} onClose={() => setConfirm(null)} onVerified={load} />
    </>
  );
}
