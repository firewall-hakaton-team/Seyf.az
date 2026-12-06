/*
 * The safe's combination dial: Seyf's one signature element. It turns once on the sign-in page (the
 * product's one authored motion), and in small form it is the send progress: ticks light up as the files
 * are encrypted and uploaded. Drawn as a few SVG paths (no inline styles, CSP style-src 'self').
 */

const C = 100;

function ticks(n: number, from: number, inner: number, outer: number, every = 0, longInner = inner): string {
  let d = '';
  for (let i = 0; i < from; i++) {
    const a = (i / n) * Math.PI * 2;
    const r0 = every && i % every === 0 ? longInner : inner;
    const s = Math.sin(a);
    const c = -Math.cos(a);
    d += `M${(C + s * r0).toFixed(2)} ${(C + c * r0).toFixed(2)}L${(C + s * outer).toFixed(2)} ${(C + c * outer).toFixed(2)}`;
  }
  return d;
}

const FACE_MINOR = ticks(100, 100, 80, 87);
const FACE_MAJOR = ticks(10, 10, 72, 87);
const NUMERALS = Array.from({ length: 10 }, (_, i) => {
  const a = (i / 10) * Math.PI * 2;
  return { n: i * 10, x: C + Math.sin(a) * 61, y: C - Math.cos(a) * 61 };
});

/** The large dial for the sign-in page. Decorative. */
export function Dial({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 200 200" className={`dial${className ? ` ${className}` : ''}`} aria-hidden="true" focusable="false">
      <circle className="dial-bezel" cx={C} cy={C} r={97} />
      <g className="dial-face">
        <circle className="dial-plate" cx={C} cy={C} r={90} />
        <path className="dial-minor" d={FACE_MINOR} />
        <path className="dial-major" d={FACE_MAJOR} />
        {NUMERALS.map((p) => (
          <text key={p.n} className="dial-num" x={p.x} y={p.y} textAnchor="middle" dominantBaseline="central">
            {p.n}
          </text>
        ))}
        <circle className="dial-knob" cx={C} cy={C} r={40} />
        <circle className="dial-grip" cx={C} cy={C} r={33} />
        <path className="dial-knob-mark" d={`M${C} ${C - 40}V${C - 26}`} />
      </g>
      <path className="dial-index" d={`M${C - 5} 1H${C + 5}L${C} 10Z`} />
    </svg>
  );
}

const SMALL_N = 36;
const SMALL_ALL = ticks(SMALL_N, SMALL_N, 70, 94);

/** The small dial in the send button: ticks light up with progress (0 to 1). */
export function DialProgress({ value, className }: { value: number; className?: string }) {
  const lit = Math.round(Math.max(0, Math.min(1, value)) * SMALL_N);
  return (
    <svg viewBox="0 0 200 200" className={`dial-progress${className ? ` ${className}` : ''}`} aria-hidden="true" focusable="false">
      <path className="dial-progress-track" d={SMALL_ALL} />
      <path className="dial-progress-lit" d={ticks(SMALL_N, lit, 70, 94)} />
    </svg>
  );
}
