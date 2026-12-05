import { useId, type ReactNode } from 'react';
import { formatBytes } from '../lib/format';

/*
 * Dashboard pieces from the Vision UI dashboard (Figma), in Seyf's colours: mini statistics card,
 * gauge ring, "active users" bar chart and its progress lines. They render their final state; the
 * entrance (count from zero, ring sweep, lime bar growing) is played by components/reveal.ts.
 * SVG attributes only (no style attributes: CSP style-src 'self').
 */

export type CountFormat = 'int' | 'bytes';
export const COUNT_FORMATS: Record<CountFormat, (n: number) => string> = {
  int: (n) => String(Math.round(n)),
  bytes: (n) => formatBytes(Math.round(n)),
};

/** A number that counts up from zero when its card comes in. */
export function CountUp({ value, format = 'int', svg }: { value: number; format?: CountFormat; svg?: boolean }) {
  const text = COUNT_FORMATS[format](value);
  const data = { 'data-count': value, 'data-format': format, 'data-text': text };
  return svg ? <tspan {...data}>{text}</tspan> : <span className="num" {...data}>{text}</span>;
}

/** Vision "statistics" card: label, value with a delta, icon tile on the right. */
export function StatCard({
  label,
  value,
  format,
  delta,
  down,
  icon,
}: {
  label: string;
  value: number;
  format?: CountFormat;
  delta?: ReactNode;
  down?: boolean;
  icon: ReactNode;
}) {
  return (
    <div className="card vstat">
      <div className="vstat-text">
        <span className="vstat-label">{label}</span>
        <span className="vstat-value">
          <CountUp value={value} format={format} />
          {delta != null ? <span className={down ? 'vstat-delta down' : 'vstat-delta'}>{delta}</span> : null}
        </span>
      </div>
      <span className="icon-tile" aria-hidden="true">
        {icon}
      </span>
    </div>
  );
}

/** Gauge ring, 0–100, with a caption, a value and a sub line inside, as Vision's "Safety" score. */
export function Ring({ value, label, caption, sub, size = 170 }: { value: number; label: ReactNode; caption: string; sub?: string; size?: number }) {
  const v = Math.max(0, Math.min(100, value));
  const id = useId();
  return (
    <figure className="ring">
      <svg width={size} height={size} viewBox="0 0 100 100" role="img" aria-label={`${caption}: ${Math.round(v)}%`}>
        <defs>
          <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#daf43f" />
            <stop offset="1" stopColor="#daf43f" stopOpacity="0.15" />
          </linearGradient>
        </defs>
        <circle className="ring-track" cx="50" cy="50" r="44" pathLength={100} />
        <circle className="ring-val" cx="50" cy="50" r="44" pathLength={100} stroke={`url(#${id})`} strokeDasharray="100" strokeDashoffset={100 - v} transform="rotate(-90 50 50)" />
      </svg>
      <figcaption className="ring-center">
        <span className="ring-cap">{caption}</span>
        <span className="ring-label">{label}</span>
        {sub ? <span className="ring-sub">{sub}</span> : null}
      </figcaption>
    </figure>
  );
}

/** Vision "Active Users" chart: thin bars on a dark panel; the highlighted bar is lime and carries its value. */
export function Bars({ data, highlight }: { data: { label: string; value: number }[]; highlight: number }) {
  const max = Math.max(1, ...data.map((d) => d.value));
  const H = 120;
  const W = 7;
  const gap = 41;
  return (
    <div className="bars">
      <svg viewBox={`-14 0 ${data.length * (W + gap) - gap + 28} ${H + 26}`} role="img" aria-label={data.map((d) => `${d.label} ${d.value}`).join(', ')}>
        {data.map((d, i) => {
          // a floor height so an empty day still reads as a bar
          const h = Math.max(28, (d.value / max) * (H - 22));
          const x = i * (W + gap);
          const on = i === highlight;
          return (
            <g key={d.label + i} className={on ? 'bar on' : 'bar'}>
              <rect x={x} y={H - h} width={W} height={h} rx={W / 2} />
              {on ? (
                <text x={x + W / 2} y={Math.max(10, H - h - 8)} textAnchor="middle" className="bar-tip">
                  <CountUp value={d.value} svg />
                </text>
              ) : null}
              <text x={x + W / 2} y={H + 20} textAnchor="middle" className="bar-label">
                {d.label}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

/** Vision's thin progress line under a figure. */
export function Meter({ value }: { value: number }) {
  const v = Math.max(0, Math.min(100, value));
  return (
    <svg className="meter" viewBox="0 0 100 3" preserveAspectRatio="none" aria-hidden="true">
      <rect width="100" height="3" rx="1.5" className="meter-track" />
      <rect width={v} height="3" rx="1.5" className="meter-val" />
    </svg>
  );
}
