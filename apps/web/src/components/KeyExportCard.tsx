/** Settings → Devices: Seyf for Windows, and a passphrase-wrapped copy of the keys for it (docs/windows-client.md). */
import { useState } from 'react';
import { useApp } from '../lib/context';
import { ENV } from '../lib/env';
import { IconDownload } from './Icons';
import { exportKeys, KEY_EXPORT_MIN_PASSPHRASE, keyExportFileName } from '../lib/keyexport';
import { Banner, Button } from './ui';

export function KeyExportCard() {
  const { keys, me } = useApp();
  const [open, setOpen] = useState(false);
  const [pass, setPass] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const long = [...pass].length >= KEY_EXPORT_MIN_PASSPHRASE;
  const same = pass === again;

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      const file = await exportKeys(keys, pass);
      const url = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2)], { type: 'application/octet-stream' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = keyExportFileName(me.email);
      a.rel = 'noopener';
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setPass('');
      setAgain('');
      setOpen(false);
      setDone(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The export failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card">
      <div className="card-head">
        <h3 id="windows-app">Seyf for Windows</h3>
      </div>
      <div className="card-body stack">
        <p>Shows My files as drive S: in File Explorer. Files are encrypted on your PC the same way they are here.</p>
        <div className="row wrap">
          {ENV.WINDOWS_APP_URL ? (
            <a className="btn btn-secondary" href={ENV.WINDOWS_APP_URL} rel="noopener">
              <IconDownload /> Download for Windows
            </a>
          ) : (
            <p className="muted small">Your IT team provides the installer. Windows 10 or later.</p>
          )}
        </div>
        <p className="muted small">
          The app needs your keys: enter your recovery code there, or export them here under a passphrase. The file is useless without the passphrase.
          Import it once, then delete it.
        </p>
        {done ? <Banner tone="ok" title="Key file downloaded. Import it in Seyf for Windows, then delete it from Downloads." /> : null}
        {open ? (
          <>
            <label className="field">
              <span className="field-label">Passphrase (at least {KEY_EXPORT_MIN_PASSPHRASE} characters)</span>
              <input className="input" type="password" autoComplete="new-password" value={pass} onChange={(e) => setPass(e.target.value)} />
            </label>
            <label className="field">
              <span className="field-label">Passphrase again</span>
              <input className="input" type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} />
            </label>
            {pass && !long ? <span className="field-hint">Too short.</span> : null}
            {again && !same ? <span className="field-hint">The two passphrases differ.</span> : null}
          </>
        ) : null}
        {error ? <Banner tone="danger" title={error} /> : null}
      </div>
      <div className="card-foot row">
        <span className="spacer" />
        {open ? (
          <>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" busy={busy} disabled={!long || !same} onClick={() => void run()}>
              Download key file
            </Button>
          </>
        ) : (
          <Button
            onClick={() => {
              setDone(false);
              setOpen(true);
            }}
          >
            Export for Windows
          </Button>
        )}
      </div>
    </section>
  );
}
