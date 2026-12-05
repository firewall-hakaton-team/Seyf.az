import { CountUp } from './charts';
import { Countdown, Link, initials } from './ui';
import { IconChevronRight } from './Icons';

/*
 * Inbox figures as a bento row (after the "bento grid" component board: one tile per figure, each in its
 * own shape instead of four identical cards): a lime hero tile with a big number, a tile with a
 * sparkline, a tile of seven chips, and a dark tile with two concentric rings. Black and lime.
 * SVG attributes and classes only (no style attributes: CSP style-src 'self').
 */

const clamp01 = (n: number) => Math.max(0, Math.min(1, n));

function Trend() {
  return (
    <svg className="bs-trend" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="m4 16 5-5 4 4 7-8" />
      <path d="M15 7h5v5" />
    </svg>
  );
}

/** A line over the last seven days, its end marked with a dot. */
function Sparkline({ values }: { values: number[] }) {
  const W = 200;
  const H = 56;
  const max = Math.max(1, ...values);
  const pts = values.map((v, i) => [10 + (i / (values.length - 1)) * (W - 20), H - 6 - (v / max) * (H - 14)] as const);
  const d = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');
  const [ex, ey] = pts[pts.length - 1] ?? [W, H];
  return (
    <svg className="bs-spark" viewBox={`-6 0 ${W + 12} ${H}`} preserveAspectRatio="none" aria-hidden="true" focusable="false">
      <path className="bs-spark-fill" d={`${d} L${W - 10} ${H} L10 ${H} Z`} />
      <path className="bs-spark-line" d={d} />
      <circle className="bs-spark-ping" cx={ex} cy={ey} r={4.5} />
      <circle className="bs-spark-dot" cx={ex} cy={ey} r={4.5} />
    </svg>
  );
}

/** Two concentric rings, the outer one `a` full and the inner one `b` full (0–1). */
function Rings({ a, b }: { a: number; b: number }) {
  return (
    <svg className="bs-rings" viewBox="0 0 88 88" aria-hidden="true" focusable="false">
      <circle className="bs-ring-track" cx="44" cy="44" r="38" />
      <circle className="bs-ring-arc" cx="44" cy="44" r="38" pathLength={1} strokeDasharray="1" strokeDashoffset={1 - clamp01(a)} transform="rotate(-90 44 44)" />
      <circle className="bs-ring-track" cx="44" cy="44" r="27" />
      <circle className="bs-ring-arc soft" cx="44" cy="44" r="27" pathLength={1} strokeDasharray="1" strokeDashoffset={1 - clamp01(b)} transform="rotate(-90 44 44)" />
    </svg>
  );
}

export function InboxFigures({
  ready,
  newToday,
  total,
  week,
  opensLeft,
  maxOpens,
  expiring,
  usedPct,
  next,
  now,
}: {
  ready: number;
  newToday: number;
  total: number;
  week: { label: string; value: number }[];
  opensLeft: number;
  maxOpens: number;
  expiring: number;
  usedPct: number;
  next: { id: string; who: string; until: string }[];
  now: number;
}) {
  const lit = maxOpens ? Math.min(7, Math.max(opensLeft ? 1 : 0, Math.round((opensLeft / maxOpens) * 7))) : 0;
  const thisWeek = week.reduce((n, d) => n + d.value, 0);
  return (
    <section className="bstats" aria-label="Figures">
      <div className="card bs bs-hero">
        <div className="bs-head">
          <span className="bs-label">Ready to open</span>
          {newToday ? <span className="bs-chip">+{newToday} today</span> : null}
        </div>
        <div className="bs-big">
          <CountUp value={ready} />
        </div>
        <div className="bs-sub">{ready === 1 ? 'file is waiting for you' : 'files are waiting for you'}</div>
        <div className="bs-next">
          {next.length ? (
            next.map((n) => (
              <Link key={n.id} to={`/t/${n.id}`} className="bs-file">
                <span className="bs-av" aria-hidden="true">
                  {initials(n.who)}
                </span>
                <span className="bs-who">{n.who}</span>
                <span className="bs-left">
                  <Countdown until={n.until} now={now} short />
                </span>
                <IconChevronRight width={16} height={16} />
              </Link>
            ))
          ) : (
            <div className="bs-none">Nothing is waiting right now.</div>
          )}
        </div>
        <div className="bs-meter">
          <span>Opens used</span>
          <b>{Math.round(usedPct)}%</b>
        </div>
        <div className="bs-segs" aria-hidden="true">
          {Array.from({ length: 24 }, (_, i) => (
            <i key={i} className={i < Math.round(clamp01(usedPct / 100) * 24) ? 'on' : undefined} />
          ))}
        </div>
      </div>

      <div className="card bs">
        <div className="bs-head">
          <span className="bs-label">Received in total</span>
          <Trend />
        </div>
        <div className="bs-big">
          <CountUp value={total} />
        </div>
        <div className="bs-sub">{thisWeek} in the last 7 days</div>
        <Sparkline values={week.map((d) => d.value)} />
        <div className="bs-days" aria-hidden="true">
          {week.map((d, i) => (
            <span key={i} className={i === week.length - 1 ? 'today' : undefined}>
              {d.label}
            </span>
          ))}
        </div>
      </div>

      <div className="card bs">
        <div className="bs-head">
          <span className="bs-label">Opens left</span>
        </div>
        <div className="bs-big">
          <CountUp value={opensLeft} />
          {maxOpens ? <small>of {maxOpens}</small> : null}
        </div>
        <div className="bs-chips" aria-hidden="true">
          {Array.from({ length: 7 }, (_, i) => (
            <i key={i} className={i < lit ? (i === lit - 1 ? 'on last' : 'on') : undefined} />
          ))}
        </div>
        <div className="bs-sub">across the files you can open</div>
      </div>

      <div className="card bs bs-ring">
        <Rings a={ready ? expiring / ready : 0} b={maxOpens ? opensLeft / maxOpens : 0} />
        <div className="bs-ring-text">
          <span className="bs-label">Expire in 24 hours</span>
          <div className="bs-big">
            <CountUp value={expiring} />
          </div>
          <div className={expiring ? 'bs-sub warn' : 'bs-sub'}>{expiring ? 'open them soon' : 'nothing is running out'}</div>
        </div>
      </div>
    </section>
  );
}
