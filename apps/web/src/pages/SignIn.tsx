import { useState, type FormEvent } from 'react';
import { Dial } from '../components/Dial';
import { Logo } from '../components/Icons';
import { signIn } from '../lib/auth';

/*
 * Sign-in page. Shown only when nobody is signed in: the app first asks the identity provider silently
 * (lib/bootauth.ts), so a signed-in user never lands here. This app never sees a password: the button starts
 * the OpenID Connect redirect and the identity provider asks for it on its own page. The optional e-mail only
 * becomes a `login_hint` that pre-fills that page.
 */
export function SignInPage() {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const go = async (hint?: string, returnTo = location.pathname) => {
    setBusy(true);
    setError(null);
    try {
      await signIn(returnTo, hint);
    } catch {
      setBusy(false);
      setError('Could not reach the sign-in service. Try again in a moment.');
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const v = email.trim();
    if (v && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) {
      setError('That does not look like an e-mail address.');
      return;
    }
    void go(v || undefined);
  };

  return (
    <main className="signin" data-signin="">
      <section className="signin-door on-enamel" aria-label="Seyf">
        <Logo className="signin-logo" />
        <Dial className="signin-dial dial-turn" />
        <p className="signin-claim">
          Files leave your browser already locked.
          <span>Only the people you send them to can open them.</span>
        </p>
      </section>
      <div className="signin-box">
        <h1>Sign in to Seyf</h1>
        <p className="muted">Use your company account. You enter your password on your company’s sign-in page, not here.</p>

        <form className="stack" onSubmit={submit} noValidate>
          <label className="field">
            <span className="field-label">
              Work e-mail <span className="muted">(optional)</span>
            </span>
            <input
              className="input"
              type="email"
              name="email"
              autoComplete="username"
              inputMode="email"
              placeholder="name@company.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? 'signin-err' : undefined}
            />
          </label>
          {error ? (
            <p className="field-error" id="signin-err" role="alert">
              {error}
            </p>
          ) : null}
          <button type="submit" className="btn btn-primary btn-block btn-lg" disabled={busy} aria-busy={busy || undefined}>
            {busy ? <span className="spinner" aria-hidden="true" /> : null}
            Sign in
          </button>
        </form>

        <p className="signin-alt small">
          Lost your keys?{' '}
          <button type="button" className="text-btn" disabled={busy} onClick={() => void go(email.trim() || undefined, '/recover')}>
            Restore with a recovery code
          </button>
        </p>
      </div>
    </main>
  );
}
