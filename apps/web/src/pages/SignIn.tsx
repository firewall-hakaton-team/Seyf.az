import { useEffect, useRef, useState, type FormEvent, type RefObject } from 'react';
import { BrandMark } from '../components/Icons';
import { signIn } from '../lib/auth';

/*
 * Sign-in screen (from the Figma "Sign in" frames, in the dashboard's black and lime).
 * This app never sees a password: both buttons start the OpenID Connect redirect and the identity provider
 * (Keycloak) asks for it on its own page. The email only becomes a `login_hint` that pre-fills that page.
 * Classes only (no style attributes: CSP style-src 'self').
 */
const SQUARES = Array.from({ length: 9 }, (_, i) => i);

/** One layer of nested diamonds (every other ring); each layer turns as a whole, so nothing is redrawn. */
function Layer({ odd }: { odd: boolean }) {
  return (
    <svg className={`si-squares ${odd ? 'si-cw' : 'si-ccw'}`} viewBox="0 0 600 600" aria-hidden="true" focusable="false">
      <g transform="rotate(45 300 300)">
        {SQUARES.filter((i) => i % 2 === (odd ? 0 : 1)).map((i) => {
          const size = 400 - i * 40;
          return <rect key={i} className="si-sq" x={300 - size / 2} y={300 - size / 2} width={size} height={size} rx={36 - i * 3} />;
        })}
      </g>
    </svg>
  );
}

/** Hovering the art makes both layers turn faster, eased in and out (WAAPI playbackRate, no styles). */
const FAST = 4;
const RAMP_MS = 900;
function useSpeedUpOnHover(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = ref.current;
    if (!el || !window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;
    let rate = 1;
    let frame = 0;
    const rampTo = (target: number) => {
      cancelAnimationFrame(frame);
      const from = rate;
      const start = performance.now();
      const step = (now: number) => {
        const t = Math.min(1, (now - start) / RAMP_MS);
        rate = from + (target - from) * (1 - Math.pow(1 - t, 3));
        // set directly: keeps every ring's position continuous (updatePlaybackRate per frame made it skip)
        for (const a of el.getAnimations({ subtree: true })) a.playbackRate = rate;
        if (t < 1) frame = requestAnimationFrame(step);
      };
      frame = requestAnimationFrame(step);
    };
    const fast = () => rampTo(FAST);
    const slow = () => rampTo(1);
    el.addEventListener('pointerenter', fast);
    el.addEventListener('pointerleave', slow);
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener('pointerenter', fast);
      el.removeEventListener('pointerleave', slow);
    };
  }, [ref]);
}

function Art() {
  return (
    <>
      <Layer odd />
      <Layer odd={false} />
    </>
  );
}

export function SignInPage() {
  const [email, setEmail] = useState('');
  const art = useRef<HTMLDivElement>(null);
  useSpeedUpOnHover(art);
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
      setError('That does not look like an email address.');
      return;
    }
    void go(v || undefined);
  };

  return (
    <main className="si">
      <div className="si-art" aria-hidden="true" ref={art}>
        <Art />
        <p className="si-art-kicker">Encrypted in your browser</p>
        <p className="si-art-title">The server sees nothing</p>
      </div>

      <div className="si-side">
        <div className="si-brand">
          <BrandMark className="si-mark" />
          <span>Seyf</span>
        </div>
        <h1 className="si-title">Welcome back!</h1>
        <p className="si-sub">Enter your company email to sign in.</p>

        <form className="si-card" onSubmit={submit} noValidate>
          <label className="si-field">
            <span>Email</span>
            <input className="input" type="email" name="email" autoComplete="username" inputMode="email" placeholder="name@company.com" value={email} onChange={(e) => setEmail(e.target.value)} aria-invalid={error ? true : undefined} aria-describedby={error ? 'si-err' : undefined} />
          </label>
          {error ? (
            <p className="si-err" id="si-err" role="alert">
              {error}
            </p>
          ) : null}
          <p className="si-note">You enter your password on your company's sign-in page, never here.</p>
          <button type="submit" className="si-primary" disabled={busy}>
            {busy ? 'Opening sign-in…' : 'Sign in'}
          </button>
          <div className="si-or" aria-hidden="true">
            <span>or</span>
          </div>
          <button type="button" className="si-ghost" disabled={busy} onClick={() => void go()}>
            Continue with company SSO
          </button>
          <p className="si-lost">
            Lost your keys?{' '}
            <button type="button" className="si-link" disabled={busy} onClick={() => void go(email.trim() || undefined, '/recover')}>
              Restore with a code
            </button>
          </p>
        </form>

      </div>
    </main>
  );
}
