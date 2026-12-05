import { Controller, Get, Param, Post, Req } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { SandboxResultResponse, SandboxSubmitResponse } from '@seyf/contracts';
import { CurrentPrincipal, type Principal } from '../identity/principal.js';
import type { HttpRequest } from '../platform/http.js';
import { UuidV4Pipe } from '../platform/uuid.pipe.js';
import { SandboxService } from './sandbox.service.js';

@Controller('transfers')
export class SandboxController {
  constructor(private readonly sandbox: SandboxService) {}

  /** Raw decrypted bytes, sent by the recipient with X-Seyf-Consent: detonate. The only route that takes plaintext. */
  @Post(':id/sandbox')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  submit(@CurrentPrincipal() p: Principal, @Param('id', UuidV4Pipe) id: string, @Req() req: HttpRequest): Promise<SandboxSubmitResponse> {
    return this.sandbox.submit(p, id, req);
  }

  @Get(':id/sandbox/:submissionId')
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  result(
    @CurrentPrincipal() p: Principal,
    @Param('id', UuidV4Pipe) id: string,
    @Param('submissionId', UuidV4Pipe) submissionId: string,
  ): Promise<SandboxResultResponse> {
    return this.sandbox.result(p, id, submissionId);
  }
}
