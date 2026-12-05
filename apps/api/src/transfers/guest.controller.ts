import { Body, Controller, Get, Head, HttpCode, Param, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { GuestLanding, GuestOpenResponse } from '@seyf/contracts';
import { Public } from '../identity/principal.js';
import { methodNotAllowed } from '../platform/errors.js';
import { UuidV4Pipe } from '../platform/uuid.pipe.js';
import { GuestService } from './guest.service.js';
import { GuestOpenDto } from './transfers.dto.js';

/** Public routes for guest links (crypto-spec section 10). Rate limited per client address. */
@Controller('guest')
@Public()
export class GuestController {
  constructor(private readonly guests: GuestService) {}

  @Get(':linkId')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  landing(@Param('linkId', UuidV4Pipe) linkId: string): Promise<GuestLanding> {
    return this.guests.landing(linkId);
  }

  /** The ONLY route that releases a guest's wrapped key. */
  @Post(':linkId/open')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  open(@Param('linkId', UuidV4Pipe) linkId: string, @Body() body: GuestOpenDto): Promise<GuestOpenResponse> {
    return this.guests.open(linkId, body.proof);
  }

  /** Link scanners and HEAD-as-GET routing must never consume an open. */
  @Get(':linkId/open')
  openGet(): never {
    throw methodNotAllowed();
  }

  @Head(':linkId/open')
  openHead(): never {
    throw methodNotAllowed();
  }
}
