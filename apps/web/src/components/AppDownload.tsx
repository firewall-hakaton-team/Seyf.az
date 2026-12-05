import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { IconDownload } from './Icons';

/* "Get the app": the native builds are not published yet, so every entry is listed but not a link.
   When a build exists, give its entry an `href` and drop `soon`.
   Motion (motion/react): the button springs on hover and press and its arrow nudges down; the glass
   panel springs open from its corner, its rows rise one after another, and it leaves the same way it came.
   Motion writes through CSSOM / WAAPI, which the page's CSP (style-src 'self') allows. */
const PLATFORMS: { name: string; note: string; href?: string; soon?: boolean }[] = [
  { name: 'Windows', note: 'Windows 10 and later', soon: true },
  { name: 'macOS', note: 'Apple silicon and Intel', soon: true },
  { name: 'Android', note: 'Android 9 and later', soon: true },
  { name: 'App Store', note: 'iPhone and iPad', soon: true },
];

const ORIGIN = { transformOrigin: 'top right' } as const;

export function AppDownload() {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const id = useId();
  const still = useReducedMotion();

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);

  const panel = useMemo(
    () => ({
      hidden: still ? { opacity: 0 } : { opacity: 0, y: -8, scale: 0.96 },
      show: {
        opacity: 1,
        y: 0,
        scale: 1,
        transition: { type: 'spring' as const, stiffness: 420, damping: 32, mass: 0.8, staggerChildren: still ? 0 : 0.045, delayChildren: 0.05 },
      },
      exit: still ? { opacity: 0, transition: { duration: 0.1 } } : { opacity: 0, y: -6, scale: 0.97, transition: { duration: 0.14, ease: [0.23, 1, 0.32, 1] as const } },
    }),
    [still],
  );
  const row = useMemo(
    () => ({
      hidden: still ? { opacity: 0 } : { opacity: 0, y: 8 },
      show: { opacity: 1, y: 0, transition: { type: 'spring' as const, stiffness: 500, damping: 34 } },
    }),
    [still],
  );

  return (
    <div className="appdl" ref={box}>
      <motion.button
        type="button"
        className="appdl-btn"
        aria-label="Get the app"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((o) => !o)}
        whileHover={still ? undefined : { y: -1 }}
        whileTap={still ? undefined : { scale: 0.95 }}
        transition={{ type: 'spring', stiffness: 480, damping: 22 }}
      >
        <span className="appdl-ico" aria-hidden="true">
          <IconDownload />
        </span>
        <span className="appdl-text">Get the app</span>
      </motion.button>
      <AnimatePresence>
        {open ? (
          <motion.div className="appdl-pop" id={id} role="group" aria-label="Get the Seyf app" style={ORIGIN} variants={panel} initial="hidden" animate="show" exit="exit">
            <motion.div className="appdl-head" variants={row}>
              Seyf for your devices
            </motion.div>
            {PLATFORMS.map((p) => {
              const inner = (
                <>
                  <span className="appdl-name">{p.name}</span>
                  <span className="appdl-note">{p.note}</span>
                  {p.soon ? <span className="appdl-soon">Coming soon</span> : null}
                </>
              );
              return p.href && !p.soon ? (
                <motion.a className="appdl-row" href={p.href} key={p.name} rel="noopener" variants={row} whileTap={still ? undefined : { scale: 0.98 }}>
                  {inner}
                </motion.a>
              ) : (
                <motion.div className="appdl-row off" aria-disabled="true" key={p.name} variants={row}>
                  {inner}
                </motion.div>
              );
            })}
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
