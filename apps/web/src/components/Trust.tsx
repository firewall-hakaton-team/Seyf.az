import type { TrustState } from '../lib/trust';
import { IconAlert, IconCheck, IconFingerprint, IconShieldCheck } from './Icons';
import { Badge, Button } from './ui';

export function TrustBadge({ trust, onVerify }: { trust: TrustState; onVerify?: () => void }) {
  const badge = (() => {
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
  })();
  // A changed key has its own review flow; verification is offered only for a key already pinned here.
  if (!onVerify || (trust !== 'first-contact' && trust !== 'pinned')) return badge;
  return (
    <span className="trust-verify">
      {badge}
      <Button size="sm" variant="ghost" onClick={onVerify}>
        Verify
      </Button>
    </span>
  );
}
