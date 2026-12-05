import { useLayoutEffect, type RefObject } from 'react';
import { animate as tweenNumber } from 'motion';
import { animate } from 'motion/mini';
import { COUNT_FORMATS, type CountFormat } from './charts';

/*
 * Entrance choreography, timed from the design reference video (measured at 10 fps):
 *  - on app load the frame opens downward from a line at the top, then the top bar and the
 *    rail icons come in, top to bottom;
 *  - each card comes in as a blurred shell, then its content sharpens into place; cards follow
 *    each other in reading order, about 0.22 s apart;
 *  - inside a card, numbers count up from zero over ~2.6 s with a long ease-out, ring gauges
 *    sweep, the lime bar grows from a pill, list rows rise out of a 4 px blur one after another.
 * It plays on every page, every tab switch and whenever data arrives, by watching the content
 * area: pages need no wrapper components. Motion runs it: motion/mini drives every property
 * through WAAPI (off the main thread, in step), motion's animate() counts the numbers. Styles are
 * set through the CSSOM, which CSP style-src 'self' allows, and removed when each animation ends.
 */

type Bezier = [number, number, number, number];
/** Strong ease-out, same curve as --ease-out in styles/app.css. */
export const EASE_OUT: Bezier = [0.23, 1, 0.32, 1];
const EASE_IN_OUT: Bezier = [0.77, 0, 0.175, 1];

/** Pieces that enter on their own, in reading order. */
const BLOCKS = '.page-head, .card, .banner, .tabs, .empty, p.tiny, p.small';
/** Rows that slide up inside their block. */
const ROWS = '.list-row, .dl-row, .table tbody tr';
const STEP_MS = 220;
const MAX_LEAD_MS = 2000;
/** Hidden content comes back by itself this long after its animation should have ended. */
const FAILSAFE_MS = 600;
const COUNT_S = 2.6;

let nextAt = 0; // when the next block may start (performance.now() ms)
let holdUntil = 0; // content waits for the shell's own entrance on app load
const startsAt = new WeakMap<Element, number>(); // block -> when its entrance starts (ms)

const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const camel = (k: string) => k.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());

/** Animates CSS properties from `from` to `to`; the start values hold through the delay. */
function tween(el: Element, from: Record<string, string>, to: Record<string, string>, delay: number, duration: number, ease: Bezier = EASE_OUT) {
  const s = (el as HTMLElement | SVGElement).style;
  const kf: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(from)) {
    s.setProperty(k, v); // before the first paint, so nothing flashes
    kf[camel(k)] = [v, to[k] ?? v];
  }
  const clear = () => Object.keys(from).forEach((k) => s.removeProperty(k));
  // if the animation never runs or never ends (throws, tab throttled, element detached), the content still shows
  window.setTimeout(clear, (delay + duration) * 1000 + FAILSAFE_MS);
  try {
    void animate(el, kf, { delay, duration, ease }).finished.then(clear, clear);
  } catch {
    clear();
  }
}

function countUp(el: HTMLElement | SVGElement, delay: number) {
  const target = Number(el.dataset.count);
  const fmt = COUNT_FORMATS[(el.dataset.format as CountFormat) ?? 'int'] ?? COUNT_FORMATS.int;
  if (!Number.isFinite(target) || target === 0) return;
  el.textContent = fmt(0);
  void tweenNumber(0, target, {
    delay,
    duration: COUNT_S,
    ease: EASE_OUT,
    onUpdate: (v: number) => (el.textContent = fmt(v)),
    // the value React last rendered, in case it changed while counting
    onComplete: () => (el.textContent = el.dataset.text ?? fmt(target)),
  });
}

/** One block: shell first, then its content, counters, charts and rows. `t` in seconds. */
function enter(block: HTMLElement, t: number) {
  if (reduced()) {
    tween(block, { opacity: '0' }, { opacity: '1' }, t * 0.25, 0.25);
    block.querySelectorAll<HTMLElement>(ROWS).forEach((row) => row.style.removeProperty('opacity'));
    return;
  }
  if (block.classList.contains('card')) {
    tween(block, { opacity: '0', filter: 'blur(12px)' }, { opacity: '1', filter: 'blur(0px)' }, t, 0.7);
    for (const child of Array.from(block.children)) {
      tween(child, { opacity: '0', filter: 'blur(6px)', transform: 'translateY(6px)' }, { opacity: '1', filter: 'blur(0px)', transform: 'translateY(0px)' }, t + 0.2, 0.6);
    }
  } else {
    tween(block, { opacity: '0', filter: 'blur(8px)', transform: 'translateY(8px)' }, { opacity: '1', filter: 'blur(0px)', transform: 'translateY(0px)' }, t, 0.6);
  }
  block.querySelectorAll<HTMLElement>(ROWS).forEach((row, j) => {
    tween(row, { opacity: '0', transform: 'translateY(14px)', filter: 'blur(4px)' }, { opacity: '1', transform: 'translateY(0px)', filter: 'blur(0px)' }, t + 0.35 + Math.min(j, 8) * 0.1, 0.6);
  });
  block.querySelectorAll<HTMLElement | SVGElement>('[data-count]').forEach((el) => countUp(el, t + 0.3));
  block.querySelectorAll('.ring-val').forEach((ring) => {
    const end = Number(ring.getAttribute('stroke-dashoffset') ?? 100);
    tween(ring, { 'stroke-dashoffset': '100px' }, { 'stroke-dashoffset': `${end}px` }, t + 0.35, 1.6);
  });
  block.querySelectorAll('.bars .bar.on rect').forEach((bar) => {
    tween(bar, { 'clip-path': 'inset(100% 0% 0% 0% round 17px)' }, { 'clip-path': 'inset(0% 0% 0% 0% round 17px)' }, t + 0.45, 1.1);
  });
  block.querySelectorAll('.bars .bar.on .bar-tip').forEach((tip) => tween(tip, { opacity: '0' }, { opacity: '1' }, t + 1.2, 0.3));
}

function schedule(blocks: HTMLElement[]) {
  if (!blocks.length) return;
  const now = performance.now();
  let at = Math.max(now + 30, nextAt, holdUntil);
  for (const b of blocks) {
    const start = Math.min(at, now + MAX_LEAD_MS);
    startsAt.set(b, start);
    enter(b, (start - now) / 1000);
    at += reduced() ? 40 : STEP_MS;
  }
  nextAt = at;
}

/** Rows that arrive after their block (data loaded, a tab switched): they slide up in turn. */
function enterRows(rows: HTMLElement[]) {
  const now = performance.now();
  rows.forEach((row, j) => {
    const block = row.closest(BLOCKS);
    const base = Math.max(0, ((block && startsAt.get(block)) ?? now) - now) / 1000;
    if (reduced()) tween(row, { opacity: '0' }, { opacity: '1' }, base, 0.25);
    else tween(row, { opacity: '0', transform: 'translateY(14px)', filter: 'blur(4px)' }, { opacity: '1', transform: 'translateY(0px)', filter: 'blur(0px)' }, base + 0.15 + Math.min(j, 8) * 0.1, 0.6);
  });
}

/** How long to gather blocks that arrive together (a page, then its data) before ordering them. */
const SETTLE_MS = 90;
const SETTLE_MAX_MS = 320;

function within(nodes: Element[], sel: string): HTMLElement[] {
  const out: HTMLElement[] = [];
  for (const n of nodes) {
    if (n.matches(sel)) out.push(n as HTMLElement);
    n.querySelectorAll<HTMLElement>(sel).forEach((el) => out.push(el));
  }
  return out;
}
const readingOrder = (a: Element, b: Element) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);

/** Plays the entrance for every block that appears under `ref`, once per element. */
export function useReveal(ref: RefObject<HTMLElement | null>, path: string) {
  // a new page starts its own sequence instead of queueing behind the old one
  useLayoutEffect(() => {
    nextAt = 0;
  }, [path]);

  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    const seen = new WeakSet<Element>();
    let blocks: HTMLElement[] = [];
    let rows: HTMLElement[] = [];
    let timer = 0;
    let since = 0;

    const flush = () => {
      timer = 0;
      since = 0;
      const set = new Set(blocks.filter((b) => b.isConnected));
      // a block inside another block of this batch comes in as part of its parent
      const top = [...set].filter((b) => !set.has(b.parentElement?.closest(BLOCKS) as HTMLElement));
      for (const b of set) if (!top.includes(b)) b.style.removeProperty('opacity');
      top.sort(readingOrder);
      schedule(top); // also plays the rows inside each block
      const late = rows.filter((r) => r.isConnected && !set.has(r.closest(BLOCKS) as HTMLElement)).sort(readingOrder);
      enterRows(late);
      blocks = [];
      rows = [];
    };

    const add = (nodes: Element[]) => {
      const fresh = within(nodes, BLOCKS).filter((el) => !seen.has(el) && !el.closest('dialog') && !el.querySelector(':scope > .spinner'));
      const freshRows = within(nodes, ROWS).filter((el) => !seen.has(el) && !el.closest('dialog'));
      if (!fresh.length && !freshRows.length) return;
      // hidden at once (MutationObserver callbacks run before the next paint), shown in order
      for (const el of [...fresh, ...freshRows]) {
        seen.add(el);
        el.style.setProperty('opacity', '0');
      }
      blocks.push(...fresh);
      rows.push(...freshRows);
      const now = performance.now();
      since ||= now;
      window.clearTimeout(timer);
      timer = window.setTimeout(flush, now - since > SETTLE_MAX_MS ? 0 : SETTLE_MS);
    };

    // nothing is hidden for reduced motion: the content is simply there
    if (reduced()) return;
    add(Array.from(root.children));
    const mo = new MutationObserver((records) => {
      const added: Element[] = [];
      for (const r of records) r.addedNodes.forEach((n) => n instanceof Element && added.push(n));
      if (added.length) add(added);
    });
    mo.observe(root, { childList: true, subtree: true });
    return () => {
      mo.disconnect();
      window.clearTimeout(timer);
    };
  }, [ref]);
}

/** The shell's entrance on app load: frame opens downward, then the navbar, then the sidebar items top to bottom. */
export function useShellIntro(app: RefObject<HTMLElement | null>, topbar: RefObject<HTMLElement | null>, rail: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const bar = Array.from(topbar.current?.querySelectorAll('.nav-crumbs, .navbar-right > *') ?? []);
    const items = Array.from(rail.current?.querySelectorAll('.sidenav-brand, .sidenav-hr, .nav-item, .nav-section, .help-card') ?? []);
    if (reduced()) return;
    if (app.current) tween(app.current, { 'clip-path': 'inset(0% 0% 100% 0%)' }, { 'clip-path': 'inset(0% 0% 0% 0%)' }, 0.05, 0.7, EASE_IN_OUT);
    bar.forEach((el, i) => tween(el, { opacity: '0', filter: 'blur(8px)' }, { opacity: '1', filter: 'blur(0px)' }, 0.55 + i * 0.05, 0.5));
    items.forEach((el, i) => tween(el, { opacity: '0', transform: 'translateY(-6px)' }, { opacity: '1', transform: 'translateY(0px)' }, 0.7 + i * 0.06, 0.45));
    holdUntil = performance.now() + 450;
    // once per mount of the shell, i.e. a full app load
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
