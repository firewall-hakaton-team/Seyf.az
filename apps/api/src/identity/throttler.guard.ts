import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';

/** Rate limits per verified user; unauthenticated (public) routes per client address. */
@Injectable()
export class UserThrottlerGuard extends ThrottlerGuard {
  protected override async getTracker(req: Record<string, any>): Promise<string> {
    const uid = req?.principal?.userId;
    return typeof uid === 'string' ? `u:${uid}` : `ip:${String(req?.ip ?? 'unknown')}`;
  }
}
