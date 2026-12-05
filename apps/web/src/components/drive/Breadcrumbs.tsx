import { useEffect, useState } from 'react';
import { breadcrumbChain, collapseCrumbs } from '../../lib/drive';
import type { DriveItem } from '../../lib/storage';
import { IconChevronRight } from '../Icons';

export function Breadcrumbs({
  parents,
  dirId,
  rootLabel = 'My files',
  onOpen,
}: {
  parents: readonly DriveItem[];
  dirId: string | null;
  rootLabel?: string;
  onOpen: (dirId: string | null) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  useEffect(() => setExpanded(false), [dirId]);
  const chain = breadcrumbChain(parents, dirId);
  const crumbs = collapseCrumbs(chain, expanded);
  const last = chain.at(-1)?.id ?? null;

  return (
    <nav aria-label="Folder path">
      <ol className="crumbs">
        <li>
          <button type="button" onClick={() => onOpen(null)} aria-current={dirId === null ? 'page' : undefined}>
            {rootLabel}
          </button>
        </li>
        {crumbs.map((c, i) => (
          <li key={c.kind === 'item' ? c.item.id : `more-${i}`}>
            <IconChevronRight />
            {c.kind === 'more' ? (
              <button type="button" title="Show the full path" onClick={() => setExpanded(true)}>
                …
              </button>
            ) : (
              <button type="button" onClick={() => onOpen(c.item.id)} aria-current={c.item.id === last ? 'page' : undefined}>
                {c.item.key ? c.item.name : 'Unreadable folder'}
              </button>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}
