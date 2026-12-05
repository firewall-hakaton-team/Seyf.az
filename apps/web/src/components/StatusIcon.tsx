/** The Seyf status icons: one shield, the state shown by colour and the mark inside. */
import type { ReactNode } from 'react';
import { STATUS_INFO, type SeyfStatus } from '../lib/status';

const SHIELD = 'M12 2.5 4 5.6v5.9c0 4.9 3.4 8.9 8 10 4.6-1.1 8-5.1 8-10V5.6z';

/** The mark drawn inside the shield, in the shield's own "ink" colour. */
const MARKS: Record<SeyfStatus, ReactNode> = {
  // keyhole: encrypted and at rest
  stored: (
    <>
      <circle cx="12" cy="10.2" r="1.9" />
      <path d="M12 11.6v3.6" />
    </>
  ),
  // keyhole too, for a file sealed to you and not opened yet
  ready: (
    <>
      <circle cx="12" cy="10.2" r="1.9" />
      <path d="M12 11.6v3.6" />
    </>
  ),
  pending: <path d="M12 8v4.2l2.4 1.4" />,
  syncing: (
    <>
      <path d="M8.6 10.6a3.6 3.6 0 0 1 6.3-1.4l.9 1" />
      <path d="M15.8 8.2v2h-2" />
      <path d="M15.4 13.4a3.6 3.6 0 0 1-6.3 1.4l-.9-1" />
      <path d="M8.2 15.8v-2h2" />
    </>
  ),
  shared: (
    <>
      <circle cx="10" cy="9.8" r="1.6" />
      <circle cx="14.6" cy="10.4" r="1.3" />
      <path d="M7.4 15c.4-1.6 1.4-2.5 2.6-2.5s2.2.9 2.6 2.5" />
      <path d="M13.4 13.1c.4-.3.8-.4 1.2-.4 1 0 1.8.7 2.1 2" />
    </>
  ),
  opened: <path d="m8.6 11.8 2.4 2.4 4.4-4.6" />,
  expiring: (
    <>
      <circle cx="12" cy="11.6" r="3.6" />
      <path d="M12 9.8v1.9l1.2.8" />
    </>
  ),
  waiting: (
    <>
      <path d="M9.6 8h4.8M9.6 15.6h4.8" />
      <path d="M10.2 8c0 2.1 3.6 2.1 3.6 3.8s-3.6 1.7-3.6 3.8" />
    </>
  ),
  flagged: (
    <>
      <path d="M12 8.2v4" />
      <path d="M12 15.1h.01" />
    </>
  ),
  ended: <path d="m9.4 9.2 5.2 5.2M14.6 9.2l-5.2 5.2" />,
};

/** Outline-only states read as "not settled yet". */
const OUTLINE: ReadonlySet<SeyfStatus> = new Set(['pending', 'syncing']);

export function StatusIcon({ status, size = 18, title }: { status: SeyfStatus; size?: number; title?: string }) {
  const label = title ?? STATUS_INFO[status].label;
  const outline = OUTLINE.has(status);
  return (
    <svg className={`seyf-status s-${status}`} width={size} height={size} viewBox="0 0 24 24" role="img" aria-label={label} focusable="false">
      <title>{label}</title>
      <path
        className="shield"
        d={SHIELD}
        fill={outline ? 'none' : 'currentColor'}
        stroke="currentColor"
        strokeWidth={1.6}
        strokeLinejoin="round"
        strokeDasharray={status === 'pending' ? '2.4 2' : undefined}
      />
      <g className="mark" fill="none" stroke={outline ? 'currentColor' : 'var(--status-ink)'} strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round">
        {MARKS[status]}
      </g>
    </svg>
  );
}

/** The brand mark: the "stored" shield with a keyhole, larger. */
export function SeyfLogo({ size = 28 }: { size?: number }) {
  return <StatusIcon status="stored" size={size} title="Seyf" />;
}
