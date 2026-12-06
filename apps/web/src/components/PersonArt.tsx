import { useId } from 'react';

/*
 * A little clay-style 3D person for each sender, drawn in SVG and picked from the name (the same sender always
 * gets the same one): a big round head with dot eyes and a nose bump, glossy hair with a highlight, a hoodie
 * or a collar, sometimes hoop earrings. Original art, no images to load. `head` crops to the face.
 */
const SKIN = ['#f1b392', '#e79c78', '#d3835e', '#a9674a', '#f5c9ad', '#8a523a'];
const HAIR: [string, string][] = [
  ['#c44bf0', '#ff8a3d'], // purple fading to orange
  ['#2a2231', '#0e0c12'],
  ['#4a2f22', '#26160f'],
  ['#d9822f', '#a55418'],
  ['#14131a', '#050508'],
  ['#e262a8', '#a83a86'],
];
const TOP = ['#a24df0', '#31323d', '#e8799f', '#3fa88c', '#e8ab3f', '#5a8bf0'];

const FEMALE = new Set([
  'leyla',
  'aysel',
  'nigar',
  'aynur',
  'günel',
  'gunel',
  'sevinc',
  'sevda',
  'nərmin',
  'narmin',
  'aytən',
  'ayten',
  'ləman',
  'leman',
  'ulduz',
  'fidan',
  'könül',
  'konul',
  'zeynəb',
  'aygün',
  'aygun',
  'səbinə',
  'ayşən',
  'nərgiz',
  'dilarə',
  'mehriban',
  'lalə',
  'gülnar',
  'arzu',
  'aysu',
  'samirə',
  'vüsalə',
  'şəfa',
]);

/** Azerbaijani surnames end in -ova/-eva/-yeva for women and -ov/-ev/-yev for men; first names are the fallback. */
export function guessGender(name: string): 'm' | 'f' {
  const parts = name.trim().toLowerCase().split(/\s+/);
  const last = parts.length > 1 ? parts[parts.length - 1]! : '';
  if (/(ova|eva|yeva|qızı)$/.test(last)) return 'f';
  if (/(ov|ev|yev|oğlu|zadə|li|lı|lu|lü)$/.test(last)) return 'm';
  const first = parts[0] ?? '';
  return FEMALE.has(first) || /[aə]$/.test(first) ? 'f' : 'm';
}

function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

export function PersonArt({ seed, head = false }: { seed: string; head?: boolean }) {
  const male = guessGender(seed) === 'm';
  const id = useId().replace(/:/g, '');
  const h = hash(seed || '?');
  const skin = SKIN[h % SKIN.length]!;
  const [h1, h2] = HAIR[male ? 1 + ((h >>> 3) % 4) : (h >>> 3) % HAIR.length]!;
  const top = TOP[(h >>> 6) % TOP.length]!;
  const kind = `${male ? 'm' : 'f'}${(h >>> 9) % 4}`;
  const hoop = !male && (h >>> 12) % 2 === 0;
  const stubble = male && (h >>> 14) % 2 === 0;
  return (
    <svg viewBox={head ? '22 8 56 60' : '0 4 100 78'} preserveAspectRatio="xMidYMid meet" aria-hidden="true" focusable="false" className="person-art">
      <defs>
        <radialGradient id={`s${id}`} cx="40%" cy="32%" r="78%">
          <stop offset="0" stopColor="#fff" stopOpacity=".42" />
          <stop offset=".5" stopColor="#fff" stopOpacity="0" />
          <stop offset="1" stopColor="#5a1a00" stopOpacity=".28" />
        </radialGradient>
        <linearGradient id={`h${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={h1} />
          <stop offset="1" stopColor={h2} />
        </linearGradient>
        <radialGradient id={`c${id}`} cx="35%" cy="15%" r="90%">
          <stop offset="0" stopColor="#fff" stopOpacity=".3" />
          <stop offset=".55" stopColor="#fff" stopOpacity="0" />
          <stop offset="1" stopColor="#000" stopOpacity=".32" />
        </radialGradient>
      </defs>

      {/* hair behind the head (women: long, bob, bun) */}
      {kind === 'f0' ? <path d="M27 46 C22 12 78 12 73 46 C75 62 72 76 66 80 L60 62 L40 62 L34 80 C28 76 25 62 27 46 Z" fill={`url(#h${id})`} /> : null}
      {kind === 'f3' ? <path d="M28 40 C24 14 76 14 72 40 L74 74 C70 80 62 72 62 64 L38 64 C38 72 30 80 26 74 Z" fill={`url(#h${id})`} /> : null}
      {kind === 'f1' ? <path d="M28 44 C24 12 76 12 72 44 L73 62 C66 67 64 54 64 48 L36 48 C36 54 34 67 27 62 Z" fill={`url(#h${id})`} /> : null}
      {kind === 'f2' ? <circle cx="50" cy="10" r="9.5" fill={`url(#h${id})`} /> : null}

      {/* body, hoodie or collar */}
      <path d="M6 100 C6 80 26 72 50 72 C74 72 94 80 94 100 Z" fill={top} />
      <path d="M6 100 C6 80 26 72 50 72 C74 72 94 80 94 100 Z" fill={`url(#c${id})`} />
      <path d="M38 73 C42 80 58 80 62 73 C58 68 42 68 38 73 Z" fill="#000" opacity=".22" />
      <path d="M44 80 L43 92 M56 80 L57 92" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" opacity=".85" />
      <rect x="42.5" y="56" width="15" height="19" rx="7" fill={skin} />
      <rect x="42.5" y="56" width="15" height="19" rx="7" fill="#5a1a00" opacity=".16" />

      {/* head: ears, then a big round head */}
      <ellipse cx="30.5" cy="46" rx="4" ry="5" fill={skin} />
      <ellipse cx="69.5" cy="46" rx="4" ry="5" fill={skin} />
      {hoop ? (
        <g fill="none" stroke="#e9c15a" strokeWidth="1.2">
          <circle cx="30" cy="53" r="3.2" />
          <circle cx="70" cy="53" r="3.2" />
        </g>
      ) : null}
      <ellipse cx="50" cy="44" rx="19.5" ry="21.5" fill={skin} />
      <ellipse cx="50" cy="44" rx="19.5" ry="21.5" fill={`url(#s${id})`} />

      {/* hair on top, with a glossy streak */}
      {kind === 'f0' ? <path d="M29 44 C26 14 74 14 71 44 C66 32 60 26 50 26 C40 26 34 32 29 44 Z" fill={`url(#h${id})`} /> : null}
      {kind === 'f1' || kind === 'f2' ? <path d="M30 44 C27 18 73 18 70 44 C65 33 36 33 30 44 Z" fill={`url(#h${id})`} /> : null}
      {kind === 'f3' ? <path d="M29 42 C27 16 73 16 71 42 L67 30 C58 36 42 36 33 30 Z" fill={`url(#h${id})`} /> : null}
      {kind === 'm0' ? <path d="M29 43 C22 18 52 6 74 20 C79 28 72 36 70 43 C64 30 42 26 29 43 Z" fill={`url(#h${id})`} /> : null}
      {kind === 'm1' ? <path d="M30 42 C28 22 72 22 70 42 C64 33 36 33 30 42 Z" fill={`url(#h${id})`} /> : null}
      {kind === 'm2' ? (
        <g fill={`url(#h${id})`}>
          <circle cx="36" cy="28" r="7.5" />
          <circle cx="45" cy="22" r="8" />
          <circle cx="55" cy="22" r="8" />
          <circle cx="64" cy="28" r="7.5" />
          <path d="M30 42 C29 30 71 30 70 42 C64 35 36 35 30 42 Z" />
        </g>
      ) : null}
      {kind === 'm3' ? <path d="M29 43 C26 18 66 10 72 34 L70 43 C62 31 44 27 29 43 Z" fill={`url(#h${id})`} /> : null}
      <path d="M42 20 C50 16 60 18 65 23" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" fill="none" opacity=".35" />

      {/* face: wide dot eyes, a nose bump, a tiny smile */}
      <circle cx="42" cy="47" r="1.9" fill="#2b1d2e" />
      <circle cx="58" cy="47" r="1.9" fill="#2b1d2e" />
      <circle cx="42.5" cy="46.3" r=".6" fill="#fff" />
      <circle cx="58.5" cy="46.3" r=".6" fill="#fff" />
      <path
        d="M38.5 42 Q42 40.5 45 42 M55 42 Q58 40.5 61.5 42"
        stroke="#2b1d2e"
        strokeWidth={male ? 1.9 : 1.1}
        strokeLinecap="round"
        fill="none"
        opacity={male ? 0.7 : 0.55}
      />
      {stubble ? <path d="M32 50 C35 68 65 68 68 50 C61 61 39 61 32 50 Z" fill="#2b1a12" opacity=".22" /> : null}
      <ellipse cx="50" cy="51.5" rx="3" ry="2.4" fill="#5a1a00" opacity=".2" />
      <ellipse cx="49.4" cy="50.6" rx="2.1" ry="1.6" fill="#fff" opacity=".28" />
      <path d="M46.5 57 Q50 59.6 53.5 57" stroke="#7a3340" strokeWidth="1.3" strokeLinecap="round" fill="none" />
      <circle cx="37.5" cy="53" r="3" fill="#ff6f7e" opacity={male ? 0.1 : 0.2} />
      <circle cx="62.5" cy="53" r="3" fill="#ff6f7e" opacity={male ? 0.1 : 0.2} />
    </svg>
  );
}
