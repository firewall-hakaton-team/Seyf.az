import { All, Controller, Get } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import type { HealthResponse, MeResponse } from '@seyf/contracts';
import { CurrentPrincipal, Public, type Principal } from '../identity/principal.js';
import { Db } from '../platform/db.js';
import { notFound } from '../platform/errors.js';
import { requireUser } from '../policy/policy.js';

@Controller()
export class SystemController {
  constructor(private readonly db: Db) {}

  /** Public liveness + database reachability. The only @Public() route. */
  @Public()
  @SkipThrottle()
  @Get('healthz')
  async health(): Promise<HealthResponse> {
    await this.db.query('SELECT 1');
    return { ok: true };
  }

  @Get('me')
  async me(@CurrentPrincipal() p: Principal): Promise<MeResponse> {
    requireUser(p);
    const r = await this.db.query<{ has: boolean }>('SELECT EXISTS (SELECT 1 FROM user_key WHERE user_id = $1) AS has', [
      p.userId,
    ]);
    return {
      userId: p.userId,
      email: p.email,
      displayName: p.displayName,
      roles: p.roles,
      hasKeys: r.rows[0]?.has === true,
    };
  }
}

/**
 * Catch-all registered last: unknown paths under /api go through the global guard too, so an
 * unauthenticated caller gets 401 for every path (deny by default), and a signed-in caller 404.
 */
@Controller()
export class FallbackController {
  @All()
  root(): never {
    throw notFound();
  }

  @All('{*path}')
  notFound(): never {
    throw notFound();
  }
}
