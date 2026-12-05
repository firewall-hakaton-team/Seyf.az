import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { GuardianSetup, PendingRecoveryItem, RecoveryRequestStatus, ReleasedSharesResponse } from '@seyf/contracts';
import { CurrentPrincipal, type Principal } from '../identity/principal.js';
import { UuidV4Pipe } from '../platform/uuid.pipe.js';
import { ApproveRecoveryDto, CreateRecoveryDto, SetGuardiansDto } from './recovery.dto.js';
import { RecoveryService } from './recovery.service.js';

/** Guardian recovery (docs/crypto-spec.md section 15). Every route needs a signed-in member. */
@Controller('recovery')
export class RecoveryController {
  constructor(private readonly recovery: RecoveryService) {}

  @Put('guardians')
  @HttpCode(204)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  setGuardians(@CurrentPrincipal() p: Principal, @Body() body: SetGuardiansDto): Promise<void> {
    return this.recovery.setGuardians(p, body);
  }

  @Get('guardians')
  getGuardians(@CurrentPrincipal() p: Principal): Promise<GuardianSetup> {
    return this.recovery.getGuardians(p);
  }

  @Delete('guardians')
  @HttpCode(204)
  removeGuardians(@CurrentPrincipal() p: Principal): Promise<void> {
    return this.recovery.removeGuardians(p);
  }

  @Post('requests')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  createRequest(@CurrentPrincipal() p: Principal, @Body() body: CreateRecoveryDto): Promise<RecoveryRequestStatus> {
    return this.recovery.createRequest(p, body);
  }

  @Get('requests/mine')
  mine(@CurrentPrincipal() p: Principal): Promise<RecoveryRequestStatus> {
    return this.recovery.mine(p);
  }

  @Get('requests/pending')
  pending(@CurrentPrincipal() p: Principal): Promise<PendingRecoveryItem[]> {
    return this.recovery.pending(p);
  }

  @Delete('requests/:requestId')
  @HttpCode(204)
  cancel(@CurrentPrincipal() p: Principal, @Param('requestId', UuidV4Pipe) id: string): Promise<void> {
    return this.recovery.cancel(p, id);
  }

  @Post('requests/:requestId/approve')
  @HttpCode(204)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  approve(@CurrentPrincipal() p: Principal, @Param('requestId', UuidV4Pipe) id: string, @Body() body: ApproveRecoveryDto): Promise<void> {
    return this.recovery.approve(p, id, body);
  }

  @Post('requests/:requestId/refuse')
  @HttpCode(204)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  refuse(@CurrentPrincipal() p: Principal, @Param('requestId', UuidV4Pipe) id: string): Promise<void> {
    return this.recovery.refuse(p, id);
  }

  @Get('requests/:requestId/shares')
  shares(@CurrentPrincipal() p: Principal, @Param('requestId', UuidV4Pipe) id: string): Promise<ReleasedSharesResponse> {
    return this.recovery.shares(p, id);
  }
}
