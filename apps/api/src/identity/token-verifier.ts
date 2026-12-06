import { createRemoteJWKSet, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from 'jose';
import { isUuidV4 } from '../platform/b64.js';
import type { AppConfig } from '../platform/config.js';

/** What the API takes from a verified access token. */
export interface VerifiedClaims {
  sub: string;
  email: string;
  displayName: string;
  roles: string[];
}

/** Port: turns a bearer token into verified claims or throws. */
export abstract class TokenVerifier {
  abstract verify(token: string): Promise<VerifiedClaims>;
}

export class TokenRejected extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'TokenRejected';
  }
}

function str(v: unknown, max: number): string {
  return typeof v === 'string' ? v.slice(0, max) : '';
}

/** Maps a verified payload to claims; shared by the real adapter so the mapping is tested once.
 *  `allowedAzp` lists the trusted clients (the web app and the desktop app); anything else is rejected. */
export function claimsFromPayload(payload: JWTPayload, allowedAzp: readonly string[]): VerifiedClaims {
  if (typeof payload.azp !== 'string' || !allowedAzp.includes(payload.azp)) throw new TokenRejected('azp');
  // Keycloak marks ID tokens typ "ID" and access tokens typ "Bearer".
  if (payload.typ !== undefined && payload.typ !== 'Bearer') throw new TokenRejected('typ');
  if (!isUuidV4(payload.sub)) throw new TokenRejected('sub');
  const ra = (payload as { realm_access?: { roles?: unknown } }).realm_access;
  const roles = Array.isArray(ra?.roles) ? ra.roles.filter((r): r is string => typeof r === 'string') : [];
  const email = str(payload.email, 320);
  const displayName =
    str(payload.name, 400) || str(payload.preferred_username, 400) || email;
  return { sub: payload.sub, email, displayName, roles };
}

export interface JoseVerifierOptions {
  issuer: string;
  audience: string;
  azp: readonly string[];
  jwks: JWTVerifyGetKey;
}

/** Keycloak adapter: the exact checks from plan section 3 ("API token check"). */
export class JoseTokenVerifier extends TokenVerifier {
  constructor(private readonly opts: JoseVerifierOptions) {
    super();
  }

  static fromConfig(config: AppConfig): JoseTokenVerifier {
    const jwks = createRemoteJWKSet(new URL(config.oidc.jwksUrl), {
      cooldownDuration: 30_000,
      cacheMaxAge: 600_000,
    });
    return new JoseTokenVerifier({
      issuer: config.oidc.issuer,
      audience: config.oidc.audience,
      azp: config.oidc.azp,
      jwks,
    });
  }

  async verify(token: string): Promise<VerifiedClaims> {
    const { payload } = await jwtVerify(token, this.opts.jwks, {
      issuer: this.opts.issuer, // compared exactly; never disabled
      audience: this.opts.audience,
      algorithms: ['RS256'],
      clockTolerance: 5,
      requiredClaims: ['exp', 'iat', 'sub', 'azp'],
    });
    return claimsFromPayload(payload, this.opts.azp);
  }
}
