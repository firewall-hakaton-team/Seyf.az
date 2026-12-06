import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import type { InboxItem } from '@seyf/contracts';
import { QrCode } from './FpQr';
import { IconDownload } from './Icons';
import { PersonArt } from './PersonArt';
import { Countdown, LabelChip, Link, type Tone } from './ui';
import { formatDateTime, formatRemaining } from '../lib/format';

/*
 * The inbox as people-on-a-line badges, rebuilt from a reference clip (frame by frame):
 * a light stage; a wire with a pin per card; a string from each pin to a clip on a card that hangs a little
 * crooked; the cards sway on their clips. Pointing at a card makes a holographic sheen follow the pointer;
 * a click or tap (Enter / Space) turns the card over, with a swing that dies down. The back is the file's
 * details and a QR of its link; "Open file" on either face opens it.
 * Only the words are Seyf's. State is classes; the pointer position goes in through CSS variables set from
 * script (CSSOM), so it needs no style attribute (CSP style-src 'self').
 */

const PASTELS = ['pk', 'lv', 'am', 'li'] as const;

/*
 * The cards hang from a pin and swing like pendulums. Moving the pointer across a card pushes it (the lower
 * the push, the harder), so it rocks about its pin and settles; a flip kicks it too. A damped spring per card,
 * stepped on rAF only while it is moving, written to the element's transform through CSSOM (no style attribute).
 */
const K = 58; // stiffness: ~0.8 s per swing
const C = 3.2; // damping: rings a few times
function useSwing() {
  const hang = useRef<HTMLDivElement>(null);
  const st = useRef({
    a: 0,
    v: 0,
    y: 0,
    vy: 0,
    raf: 0,
    t: 0,
    lx: 0,
    ly: 0,
    has: false,
  });
  const still = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

  const step = (now: number) => {
    const s = st.current;
    const el = hang.current;
    if (!el) return;
    const dt = Math.min(0.032, (now - s.t) / 1000 || 0.016);
    s.t = now;
    s.v += (-K * s.a - C * s.v) * dt;
    s.vy += (-K * 1.4 * s.y - C * 1.2 * s.vy) * dt;
    s.a += s.v * dt;
    s.y += s.vy * dt;
    el.style.transform = `rotate(${s.a.toFixed(2)}deg) rotateY(${s.y.toFixed(2)}deg)`;
    if (Math.abs(s.a) + Math.abs(s.v) + Math.abs(s.y) + Math.abs(s.vy) < 0.05) {
      s.a = s.v = s.y = s.vy = 0;
      el.style.transform = '';
      s.raf = 0;
      return;
    }
    s.raf = requestAnimationFrame(step);
  };
  const wake = () => {
    const s = st.current;
    if (!s.raf) {
      s.t = performance.now();
      s.raf = requestAnimationFrame(step);
    }
  };
  /** push: `dx` px of sideways movement, `depth` 0 (at the pin) to 1 (at the bottom edge) */
  const push = (dx: number, depth: number) => {
    if (still) return;
    const s = st.current;
    s.v = Math.max(-95, Math.min(95, s.v - dx * (0.3 + depth * 0.8)));
    s.vy = Math.max(-70, Math.min(70, s.vy - dx * 0.3));
    s.a = Math.max(-24, Math.min(24, s.a));
    wake();
  };
  const kick = (dir: number) => {
    if (still) return;
    const s = st.current;
    s.v += 120 * dir;
    s.vy += 90 * dir;
    wake();
  };
  const move = (e: PointerEvent<HTMLElement>) => {
    const s = st.current;
    const r = e.currentTarget.getBoundingClientRect();
    if (s.has) push(e.clientX - s.lx, Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)));
    s.lx = e.clientX;
    s.ly = e.clientY;
    s.has = true;
  };
  const leave = () => {
    st.current.has = false;
  };
  useEffect(() => () => cancelAnimationFrame(st.current.raf), []);
  return { hang, kick, move, leave };
}

function Arrow() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" className="lc-arrow">
      <path d="M7 17 17 7M9 7h8v8" />
    </svg>
  );
}

function Card({ item, n, now, stateOf }: { item: InboxItem; n: number; now: number; stateOf: (i: InboxItem, now: number) => { text: string; tone: Tone } }) {
  const [flipped, setFlipped] = useState(false);
  const sw = useSwing();
  const box = useRef<HTMLDivElement>(null);
  const [free, setFree] = useState(false);
  const [snap, setSnap] = useState(false);
  const [hung, setHung] = useState(false);
  const drag = useRef({ id: -1, sx: 0, sy: 0, ox: 0, oy: 0, x: 0, y: 0, moved: false });

  /** put the card at (x, y) from its pin, kept inside the stage */
  const place = (x: number, y: number) => {
    const el = box.current;
    if (!el) return;
    const stage = el.closest('.lanyard')?.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const d = drag.current;
    if (stage) {
      x = Math.max(x, d.x + (stage.left + 8 - r.left));
      x = Math.min(x, d.x + (stage.right - 8 - r.right));
      y = Math.max(y, d.y + (stage.top + 8 - r.top));
      y = Math.min(y, d.y + (stage.bottom - 8 - r.bottom));
    }
    d.x = x;
    d.y = y;
    el.style.translate = `${Math.round(x)}px ${Math.round(y)}px`;
  };
  const pinBack = () => {
    const el = box.current;
    if (!el) return;
    setSnap(true);
    drag.current.x = drag.current.y = 0;
    el.style.translate = '0px 0px';
    setFree(false);
    setHung(false);
    sw.kick(1);
    window.setTimeout(() => {
      setSnap(false);
      el.style.translate = '';
    }, 420);
  };
  /** dropped away from its own pin: hang from the nearest wire, right where it was let go */
  const rehang = (): boolean => {
    const el = box.current;
    const stage = el?.closest('.lanyard');
    if (!el || !stage) return false;
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    let best: { y: number; d: number } | null = null;
    stage.querySelectorAll('.lc-wire').forEach((w) => {
      const wr = w.getBoundingClientRect();
      const y = wr.top; // the clothespin's top meets the rope, as on its own pin
      const d = Math.abs(r.top - y);
      if (cx >= wr.left && cx <= wr.right && (!best || d < best.d)) best = { y, d };
    });
    const hit = best as { y: number; d: number } | null;
    if (!hit || hit.d > 230) return false;
    const d = drag.current;
    setSnap(true);
    d.y += hit.y - r.top;
    el.style.translate = `${Math.round(d.x)}px ${Math.round(d.y)}px`;
    setFree(false);
    setHung(true);
    sw.kick(1);
    window.setTimeout(() => setSnap(false), 420);
    return true;
  };
  const down = (e: PointerEvent<HTMLElement>) => {
    if ((e.target as HTMLElement).closest('a,button') || e.button !== 0) return;
    const d = drag.current;
    d.id = e.pointerId;
    d.sx = e.clientX;
    d.sy = e.clientY;
    d.ox = d.x;
    d.oy = d.y;
    d.moved = false;
  };
  const dragMove = (e: PointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (d.id !== e.pointerId) return;
    const dx = e.clientX - d.sx;
    const dy = e.clientY - d.sy;
    if (!d.moved) {
      if (Math.hypot(dx, dy) < 6) return;
      d.moved = true;
      e.currentTarget.setPointerCapture(e.pointerId);
      setFree(true);
      setSnap(false);
    }
    place(d.ox + dx, d.oy + dy);
  };
  const up = (e: PointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (d.id !== e.pointerId) return;
    d.id = -1;
    if (d.moved) {
      if (Math.hypot(d.x, d.y) < 64)
        pinBack(); // dropped by its own pin: it hangs there again
      else rehang(); // anywhere else on a wire: it hangs from a new pin there
      window.setTimeout(() => (d.moved = false), 0); // swallow the click that follows a drag
    }
  };
  const st = stateOf(item, now);
  const left = Math.max(0, item.maxOpens - item.opensUsed);
  const who = item.external ? item.external.email : item.senderDisplayName || item.senderEmail;
  const ms = new Date(item.expiresAt).getTime() - now;
  const no = String(n + 1).padStart(2, '0');
  const href = `/t/${item.transferId}`;
  const label = `${who}. ${st.text}. ${ms > 0 ? `Expires in ${formatRemaining(ms)}` : 'Expired'}. ${left} of ${item.maxOpens} opens left. ${flipped ? 'Showing details.' : 'Press to see details. Drag to move it, or Shift and arrow keys.'}`;

  const flip = () => {
    if (drag.current.moved) return;
    setFlipped((f) => !f);
    sw.kick(flipped ? -1 : 1);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.target !== e.currentTarget) return; // a link inside handles its own keys
    const step = e.shiftKey ? 40 : 0;
    const arrows: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (step && arrows[e.key]) {
      e.preventDefault();
      const [mx, my] = arrows[e.key]!;
      setFree(true);
      setSnap(false);
      place(drag.current.x + mx, drag.current.y + my);
      return;
    }
    if (e.key === 'Escape' && (free || hung)) {
      pinBack();
      return;
    }
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      flip();
    }
  };
  const track = (e: PointerEvent<HTMLElement>) => {
    sw.move(e);
    const r = e.currentTarget.getBoundingClientRect();
    e.currentTarget.style.setProperty('--mx', `${Math.round(((e.clientX - r.left) / r.width) * 100)}%`);
    e.currentTarget.style.setProperty('--my', `${Math.round(((e.clientY - r.top) / r.height) * 100)}%`);
  };

  return (
    <li className="lc-cell">
      <span className="lc-wire" aria-hidden="true">
        <svg viewBox="0 0 100 12" preserveAspectRatio="none" focusable="false">
          <path d="M0 5 Q50 8 100 5" />
        </svg>
        <i className="lc-pin" />
      </span>
      <div
        ref={box}
        className={`lc ${PASTELS[n % PASTELS.length]}${flipped ? ' flipped' : ''}${free ? ' free' : ''}${hung ? ' hung' : ''}${snap ? ' snap' : ''}${st.tone === 'accent' ? ' ready' : ''}`}
        role="button"
        tabIndex={0}
        aria-pressed={flipped}
        aria-label={label}
        onClick={(e) => {
          if ((e.target as HTMLElement).closest('a')) return; // the links open the file
          flip();
        }}
        onKeyDown={onKey}
        onPointerDown={down}
        onPointerMove={(e) => {
          dragMove(e);
          track(e);
        }}
        onPointerUp={up}
        onPointerCancel={up}
        onPointerLeave={sw.leave}
      >
        <div className="lc-hang" ref={sw.hang}>
          <i className="lc-pin2" aria-hidden="true" />
          <span className="lc-string" aria-hidden="true">
            <Peg />
          </span>
          <div className="lc-tilt">
            <span className="lc-clip" aria-hidden="true" />
            <div className="lc-flip">
              {/* front */}
              <div className="lc-face lc-front" inert={flipped}>
                <div className="lc-meta">
                  <span>Files · Inbox</span>
                  {free || hung ? (
                    <button type="button" className="lc-unpin" onClick={pinBack}>
                      Pin back
                    </button>
                  ) : (
                    <span>#{no}</span>
                  )}
                </div>
                <div className="lc-art" aria-hidden="true">
                  <PersonArt seed={who} />
                </div>
                <div className="lc-name">{who}</div>
                <div className="lc-role">
                  {st.text} · <Countdown until={item.expiresAt} now={now} short />
                </div>
                <div className="lc-foot">
                  <Link to={href} className="lc-open">
                    Open file
                    <span className="lc-btn">
                      <Arrow />
                    </span>
                  </Link>
                </div>
                <Link to={href} className="gbtn lc-install">
                  <i className="gbtn-hi" aria-hidden="true" />
                  <IconDownload className="gbtn-ico" />
                  <span>Download</span>
                </Link>
                <i className="lc-sheen" aria-hidden="true" />
              </div>

              {/* back */}
              <div className="lc-face lc-back" inert={!flipped}>
                <div className="lc-meta">
                  <span>File / {no}</span>
                  <span className="lc-turn" aria-hidden="true">
                    ↺
                  </span>
                </div>
                <div className="lc-who">
                  <span className="lc-av" aria-hidden="true">
                    <PersonArt seed={who} head />
                  </span>
                  <span>
                    <b>{who}</b>
                    <i>
                      <LabelChip label={item.label} />
                    </i>
                  </span>
                </div>
                <div className="lc-loc">{item.external ? 'external, through your file request' : item.senderEmail}</div>
                <p className="lc-bio">Received {formatDateTime(item.createdAt)}. Only this browser can open it.</p>
                <div className="lc-k">What the sender allowed</div>
                <ul className="lc-list">
                  <li>
                    Expires <Countdown until={item.expiresAt} now={now} short />
                  </li>
                  <li>
                    {left} of {item.maxOpens} opens left
                  </li>
                </ul>
                <div className="lc-bottom">
                  <div>
                    <div className="lc-k">Open the file</div>
                    <Link to={href} className="gbtn gbtn-sm">
                      <i className="gbtn-hi" aria-hidden="true" />
                      <IconDownload className="gbtn-ico" />
                      <span>Download</span>
                    </Link>
                  </div>
                  <span className="lc-qr">
                    <QrCode text={`${location.origin}${href}`} label={`QR code of the link to this file`} size={44} />
                  </span>
                </div>
                <i className="lc-sheen" aria-hidden="true" />
              </div>
            </div>
          </div>
        </div>
      </div>
    </li>
  );
}

/** A wooden clothespin seen from the side: two prongs, the round notch the rope runs through, a steel spring coil with
 *  its wire arms along the wood, and angled jaws that hold the card. Static SVG; ids are not needed (no gradients). */
function Peg() {
  return (
    <svg className="lc-peg" viewBox="0 0 16 48" focusable="false">
      {/* the gap between the prongs */}
      <path className="peg-gap" d="M7 1h2v44H7z" />
      {/* left and right prong: flat heads, angled jaw tips that meet at the bottom */}
      <path className="peg-wood" d="M1.2 1.5Q1.2 .6 2.1 .6H7.3V45.6L5.4 47.4 2.4 40.5 1.2 31Z" />
      <path className="peg-wood peg-wood-r" d="M14.8 1.5Q14.8 .6 13.9 .6H8.7V45.6L10.6 47.4 13.6 40.5 14.8 31Z" />
      {/* grain and the lit edge */}
      <path className="peg-grain" d="M3.2 3v26M5.3 2.5v20M10.6 5v24M12.8 3v22" />
      <path className="peg-edge" d="M1.7 2v28.5M14.3 2v28.5" />
      {/* the round notch the rope runs through */}
      <circle className="peg-hole" cx="8" cy="8.6" r="2.6" />
      {/* the jaw groove */}
      <path className="peg-gap" d="M7.2 38.5h1.6l-.8 3z" />
      {/* the spring: a coil on the side and its two wire arms */}
      <path className="peg-wire" d="M8 21.2 3.6 14.6M8 25.6l4.6 6.2" />
      <circle className="peg-coil" cx="8" cy="23.4" r="2.3" />
      <circle className="peg-coil-in" cx="8" cy="23.4" r="0.9" />
    </svg>
  );
}

export function FileRack({ items, now, stateOf }: { items: InboxItem[]; now: number; stateOf: (i: InboxItem, now: number) => { text: string; tone: Tone } }) {
  return (
    <ul className="lanyard-rack">
      {items.map((i, n) => (
        <Card key={i.transferId} item={i} n={n} now={now} stateOf={stateOf} />
      ))}
    </ul>
  );
}

/** The light stage around the rack: headline, a line of copy, the filter tabs, and the captions. */
export function LanyardStage({ count, tabs, children }: { count: number; tabs: ReactNode; children: ReactNode }) {
  return (
    <section className="lanyard" aria-label="Recent files">
      <header className="ly-head">
        <div>
          <p className="ly-eyebrow">
            <i /> Your inbox
          </p>
          <h2 className="ly-title">
            Recent files
            <br />
            <span>sent to you.</span>
          </h2>
        </div>
        <div className="ly-side">
          <p>Encrypted to your key. Only this browser can open them.</p>
          <p className="ly-count">
            <i /> {count} {count === 1 ? 'file' : 'files'}, one key
          </p>
          {tabs}
        </div>
      </header>
      {children}
    </section>
  );
}
