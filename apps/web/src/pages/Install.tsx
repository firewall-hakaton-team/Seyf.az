import { PageHead } from '../components/ui';

/*
 * "Get the app": one tile per platform (after the "hover cards" board). A flat coloured tile rests a little
 * low; on hover or focus it rises and a white face slides out from behind it with the name and a line of
 * text, under a deep soft shadow. On touch screens both faces are simply shown. The native builds are not
 * published yet, so every card says so and none is a link; give a card an `href` when a build exists.
 * Classes and transitions on transform only; the faces use the app's own glass; no style attributes (CSP style-src 'self').
 */

type Platform = { id: 'win' | 'lin' | 'and' | 'ios'; name: string; note: string; logo: string; href?: string };

/* The logos are the platforms' own marks (public/logos): Windows 11, Linux, Google Play, App Store. */
const PLATFORMS: Platform[] = [
  { id: 'win', name: 'Windows', note: 'Windows 10 and 11, 64-bit.', logo: '/logos/windows-11.png' },
  { id: 'lin', name: 'Linux', note: 'Most current distributions.', logo: '/logos/linux.png' },
  { id: 'and', name: 'Google Play', note: 'Android 9 and later.', logo: '/logos/google-play.png' },
  { id: 'ios', name: 'App Store', note: 'iPhone and iPad.', logo: '/logos/app-store.png' },
];

function PlatformCard({ p }: { p: Platform }) {
  const inner = (
    <>
      <div className="ins-f1">
        <img className="ins-logo" src={p.logo} alt="" loading="lazy" decoding="async" draggable={false} />
      </div>
      <div className="ins-f2">
        <h3>{p.name}</h3>
        <p>{p.note}</p>
        <span className="ins-tag">{p.href ? 'Download' : 'Coming soon'}</span>
      </div>
    </>
  );
  return p.href ? (
    <a className={`ins-card ${p.id}`} href={p.href} rel="noopener">
      {inner}
    </a>
  ) : (
    <div className={`ins-card ${p.id}`} tabIndex={0} role="group" aria-label={`${p.name}: coming soon`}>
      {inner}
    </div>
  );
}

export function InstallPage() {
  return (
    <>
      <PageHead title="Get the app" sub="Seyf for your devices. The native apps are not published yet." />
      <section className="ins-stage" aria-label="Platforms">
        {PLATFORMS.map((p) => (
          <PlatformCard key={p.id} p={p} />
        ))}
      </section>
      <p className="muted small ins-note">
        Until then Seyf works in any current browser: files are encrypted on this device before they leave it, and the keys never do.
      </p>
    </>
  );
}
