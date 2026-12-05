import { Body, Controller, Get, Head, HttpCode, Options, Param, Post, Propfind, Req } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { ArmCanaryRequest } from '@seyf/contracts';
import { IsString, MaxLength } from 'class-validator';
import { CurrentPrincipal, Public, type Principal } from '../identity/principal.js';
import type { HttpRequest } from '../platform/http.js';
import { UuidV4Pipe } from '../platform/uuid.pipe.js';
import { CanaryService, safeUserAgent } from './canary.service.js';

export class ArmCanaryDto implements ArmCanaryRequest {
  @IsString() @MaxLength(64) tokenHash!: string;
}

/** POST /api/transfers/:id/canary — the sender arms one canary per transfer. */
@Controller('transfers')
export class CanaryArmController {
  constructor(private readonly canary: CanaryService) {}

  @Post(':id/canary')
  @HttpCode(204)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  async arm(@CurrentPrincipal() p: Principal, @Param('id', UuidV4Pipe) id: string, @Body() body: ArmCanaryDto): Promise<void> {
    await this.canary.arm(p, id, body.tokenHash);
  }
}

/**
 * GET/HEAD/OPTIONS/PROPFIND /api/canary/:token — what Word (and WebDAV probing before it) fetches.
 * Always 200 with an empty body and no-store, whatever the token: no oracle.
 */
@Controller('canary')
@Public()
export class CanaryPublicController {
  constructor(private readonly canary: CanaryService) {}

  private async answer(token: string, req: HttpRequest): Promise<void> {
    await this.canary.hit(token, { ip: req.ip ? req.ip.slice(0, 64) : null, userAgent: safeUserAgent(req.headers['user-agent']) });
  }

  @Get(':token')
  @HttpCode(200)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  get(@Param('token') token: string, @Req() req: HttpRequest): Promise<void> {
    return this.answer(token, req);
  }

  @Head(':token')
  @HttpCode(200)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  head(@Param('token') token: string, @Req() req: HttpRequest): Promise<void> {
    return this.answer(token, req);
  }

  @Options(':token')
  @HttpCode(200)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  options(@Param('token') token: string, @Req() req: HttpRequest): Promise<void> {
    return this.answer(token, req);
  }

  @Propfind(':token')
  @HttpCode(200)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  propfind(@Param('token') token: string, @Req() req: HttpRequest): Promise<void> {
    return this.answer(token, req);
  }
}
