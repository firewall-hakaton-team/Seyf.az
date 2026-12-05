import type { TrustState } from '../lib/trust';
import { Badge } from './ui';

export function TrustBadge({ trust }: { trust: TrustState }) {
  switch (trust) {
    case 'verified':
      return <Badge tone="ok">Verified</Badge>;
    case 'pinned':
      return <Badge tone="neutral">Known key</Badge>;
    case 'first-contact':
      return <Badge tone="warn">Not verified</Badge>;
    case 'changed':
      return <Badge tone="danger">Key changed</Badge>;
  }
}
