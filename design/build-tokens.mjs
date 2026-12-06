// Writes apps/web/src/styles/tokens.css from design/tokens.json and checks text contrast (WCAG AA).
// Usage: node design/build-tokens.mjs [--check]   (--check: fail if the generated file is out of date)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const t = JSON.parse(fs.readFileSync(path.join(here, 'tokens.json'), 'utf8'));
const out = path.join(here, '../apps/web/src/styles/tokens.css');

const vars = (o, prefix) => Object.entries(o).filter(([k]) => !k.startsWith('$')).map(([k, v]) => `  --${prefix}${k}: ${v};`);
const px = (o, prefix) => Object.entries(o).filter(([k]) => !k.startsWith('$')).map(([k, v]) => `  --${prefix}${k}: ${v}px;`);
const typeVars = Object.entries(t.type).filter(([k]) => !k.startsWith('$')).flatMap(([k, v]) => (Array.isArray(v) ? [`  --text-${k}: ${v[0]}px;`, `  --leading-${k}: ${v[1]}px;`] : [`  --${k.replace('weight-', 'weight-')}: ${v};`]));
const scheme = (name) => [...vars(t.color[name], ''), ...vars(t.shadow[name], 'shadow-')];

const css = `/* Generated from design/tokens.json by design/build-tokens.mjs. Do not edit by hand. */
:root {
${vars(t.font, 'font-').join('\n')}
${typeVars.join('\n')}
${px(t.space, 'space-').join('\n')}
${px(t.radius, 'radius-').join('\n')}
${vars(t.motion, 'motion-').join('\n')}
${px(t.layout, 'layout-').join('\n')}
${vars(t.color.enamel, '').join('\n')}
}

:root,
[data-theme='light'] {
  color-scheme: light;
${scheme('light').join('\n')}
}

[data-theme='dark'] {
  color-scheme: dark;
${scheme('dark').join('\n')}
}

@media (prefers-reduced-motion: reduce) {
  :root {
    --motion-fast: 0ms;
    --motion-base: 0ms;
    --motion-slow: 0ms;
  }
}
`;

// WCAG 2.x contrast for the pairs the UI actually uses.
const lum = (hex) => {
  const n = parseInt(hex.slice(1), 16);
  const c = [n >> 16, (n >> 8) & 255, n & 255].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const PAIRS = [
  ['text', 'bg'], ['text', 'surface'], ['text-2', 'surface'], ['muted', 'surface'], ['muted', 'bg'], ['muted', 'surface-2'],
  ['accent', 'surface'], ['accent', 'bg'], ['accent-ink', 'accent'], ['accent', 'accent-soft'],
  ['ok', 'surface'], ['ok', 'ok-soft'], ['warn', 'surface'], ['warn', 'warn-soft'], ['danger', 'surface'], ['danger', 'danger-soft'],
  ['label-public', 'surface'], ['label-internal', 'surface'], ['label-confidential', 'surface'], ['label-strict', 'surface'],
];
let bad = 0;
for (const s of ['light', 'dark']) for (const [f, b] of PAIRS) {
  const r = ratio(t.color[s][f], t.color[s][b]);
  if (r < 4.5) { bad++; console.error(`AA FAIL ${s}: ${f} on ${b} = ${r.toFixed(2)}`); }
}
// The sidebar is enamel in both themes.
const E = t.color.enamel;
for (const [f, b] of [['enamel-text', 'enamel'], ['enamel-muted', 'enamel'], ['enamel-text', 'enamel-3'], ['brass', 'enamel'], ['brass', 'enamel-3'], ['brass-ink', 'brass']]) {
  const r = ratio(E[f], E[b]);
  if (r < 4.5) { bad++; console.error(`AA FAIL enamel: ${f} on ${b} = ${r.toFixed(2)}`); }
}
if (bad) process.exit(1);

if (process.argv.includes('--check')) {
  if (!fs.existsSync(out) || fs.readFileSync(out, 'utf8') !== css) { console.error('tokens.css is out of date: run node design/build-tokens.mjs'); process.exit(1); }
  console.log('tokens.css up to date; contrast AA ok');
} else {
  fs.writeFileSync(out, css);
  console.log(`wrote ${path.relative(process.cwd(), out)}; contrast AA ok (${PAIRS.length * 2 + 6} pairs)`);
}
