import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { unauthenticated } from '../platform/errors.js';
import type { HttpRequest } from '../platform/http.js';
import { UserRepository } from '../users/user.repository.js';
import { IS_PUBLIC, type Principal } from './principal.js';
import { TokenVerifier } from './token-verifier.js';

const BEARER = /^Bearer ([A-Za-z0-9\-_.~+/]+=*)$/;

/**
 * The one global authentication guard (APP_GUARD). Deny by default: every route needs a verified
 * bearer token unless it carries @Public().
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly verifier: TokenVerifier,
    private readonly users: UserRepository,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (ctx.getType() !== 'http') return false;
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [ctx.getHandler(), ctx.getClass()]);
    if (isPublic === true) return true;

    const req = ctx.switchToHttp().getRequest<HttpRequest>();
    const header = req.headers.authorization;
    if (typeof header !== 'string' || header.length > 8192) throw unauthenticated();
    const m = BEARER.exec(header);
    if (!m || !m[1]) throw unauthenticated();

    let claims;
    try {
      claims = await this.verifier.verify(m[1]);
    } catch {
      throw unauthenticated();
    }
    const principal: Principal = {
      userId: claims.sub,
      email: claims.email,
      displayName: claims.displayName,
      roles: claims.roles,
    };
    await this.users.upsertFromToken(principal);
    req.principal = principal;
    return true;
  }
}
