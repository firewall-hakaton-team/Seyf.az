import type { TrustState } from '../lib/trust';
import { IconAlert, IconCheck, IconFingerprint, IconShieldCheck } from './Icons';
import { Badge } from './ui';

export function TrustBadge({ trust }: { trust: TrustState }) {
  switch (trust) {
    case 'verified':
      return (
        <Badge tone="ok" icon={<IconShieldCheck />}>
          Verified
        </Badge>
      );
    case 'pinned':
      return (
        <Badge tone="accent" icon={<IconCheck />}>
          Same key as before
        </Badge>
      );
    case 'first-contact':
      return (
        <Badge tone="warn" icon={<IconFingerprint />}>
          First contact — not verified
        </Badge>
      );
    case 'changed':
      return (
        <Badge tone="danger" icon={<IconAlert />}>
          Key changed
        </Badge>
      );
  }
}
