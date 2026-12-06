import { formatBytes } from '../lib/format';

/** One figure with its label. Plain text: no count-up, no icon tile. */
export function Stat({ label, value, format }: { label: string; value: number; format?: 'bytes' }) {
  return (
    <div className="stat">
      <span className="stat-label">{label}</span>
      <span className="stat-value num">{format === 'bytes' ? formatBytes(value) : value.toLocaleString()}</span>
    </div>
  );
}
