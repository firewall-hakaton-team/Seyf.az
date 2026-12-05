import { useCallback, useEffect, useState } from 'react';
import { IconDevice, IconFingerprint, IconShieldCheck, IconUsers } from '../components/Icons';
import { Badge, Button, Dialog, Empty, Fingerprint, Loading, PageHead } from '../components/ui';
import { useApp } from '../lib/context';
import type { ContactPin, KeyLogEntry } from '../lib/db';
import { formatDateTime } from '../lib/format';
import { setVerified } from '../lib/trust';

const LOG_TEXT: Record<KeyLogEntry['kind'], string> = {
  'first-contact': 'First contact — key pinned',
  'key-change-accepted': 'Changed key accepted',
  'key-change-blocked': 'Changed key blocked',
  'sender-key-changed': 'Sender key changed — open blocked',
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

  const toggle = async (c: ContactPin, v: boolean) => {
    await setVerified(db, c, v);
    setConfirm(null);
    load();
  };

  return (
    <>
      <PageHead
        eyebrow="Trust"
        title="Contacts & keys"
        sub="Seyf pins each colleague’s key the first time you exchange files. If the server ever hands out a different key for them, you are stopped and asked."
      />

      <div className="stack-lg">
        <section className="card card-pad">
          <div className="hero-ok">
            <div className="seal">
              <IconFingerprint />
            </div>
            <div className="stack">
              <div>
                <h2>Your fingerprint</h2>
                <p className="muted small mt-4">
                  Derived on this device from your own keys — never taken from the server. Read it to a colleague in person or on a call so they
                  can mark you as verified.
                </p>
              </div>
              <Fingerprint value={ownFp} size="lg" />
              <div className="row muted small">
                <IconDevice width={15} height={15} /> {me.email} · private keys stored unencrypted in this browser on this device
              </div>
            </div>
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
            <Empty icon={<IconUsers />} title="No contacts yet">
              People are pinned automatically the first time you send to them or open something they sent.
            </Empty>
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
                          <Badge tone="ok" icon={<IconShieldCheck />}>
                            Verified
                          </Badge>
                        ) : (
                          <Badge tone="warn">Not verified</Badge>
                        )}
                      </td>
                      <td className="nowrap">
                        {c.verified ? (
                          <Button size="sm" variant="ghost" onClick={() => void toggle(c, false)}>
                            Unmark
                          </Button>
                        ) : (
                          <Button size="sm" onClick={() => setConfirm(c)}>
                            Mark verified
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
            <span className="muted small">Trust decisions, newest first</span>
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

      <Dialog
        open={confirm !== null}
        onClose={() => setConfirm(null)}
        icon={<IconShieldCheck />}
        title={`Verify ${confirm?.displayName || confirm?.email || ''}`}
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirm(null)}>
              Cancel
            </Button>
            <Button variant="primary" onClick={() => confirm && void toggle(confirm, true)}>
              They match
            </Button>
          </>
        }
      >
        <p>
          Ask {confirm?.displayName || confirm?.email} to open <b>Contacts &amp; keys</b> in their Seyf and read their fingerprint to you — in
          person or on a call where you recognise their voice. Do not use e-mail or chat: whoever controls those could also control the key.
        </p>
        {confirm ? (
          <div className="panel">
            <Fingerprint value={confirm.fpText} size="lg" />
          </div>
        ) : null}
        <p className="small">Mark verified only if every group matches.</p>
      </Dialog>
    </>
  );
}
