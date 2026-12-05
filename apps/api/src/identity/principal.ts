import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import { unauthenticated } from '../platform/errors.js';

/** The caller as established by the global guard from a verified access token. */
export interface Principal {
  userId: string;
  email: string;
  displayName: string;
  /** Realm roles from realm_access.roles of the verified token only. */
  roles: string[];
}

export const IS_PUBLIC = 'seyf:isPublic';
/** Opt a route out of authentication. Every use must be listed in the route-walk test allowlist. */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/** The verified caller; throws 401 if the guard did not set one (defence in depth). */
export const CurrentPrincipal = createParamDecorator((_: unknown, ctx: ExecutionContext): Principal => {
  const req = ctx.switchToHttp().getRequest<{ principal?: Principal }>();
  if (!req.principal) throw unauthenticated();
  return req.principal;
});
