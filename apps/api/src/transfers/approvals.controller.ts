import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import type { ApprovalsResponse } from '@seyf/contracts';
import { CurrentPrincipal, type Principal } from '../identity/principal.js';
import { UuidV4Pipe } from '../platform/uuid.pipe.js';
import { ApprovalsService } from './approvals.service.js';
import { RejectTransferDto } from './transfers.dto.js';

@Controller('approvals')
export class ApprovalsController {
  constructor(private readonly approvals: ApprovalsService) {}

  @Get()
  pending(@CurrentPrincipal() p: Principal): Promise<ApprovalsResponse> {
    return this.approvals.pending(p);
  }

  @Post(':id/approve')
  @HttpCode(204)
  approve(@CurrentPrincipal() p: Principal, @Param('id', UuidV4Pipe) id: string): Promise<void> {
    return this.approvals.approve(p, id);
  }

  @Post(':id/reject')
  @HttpCode(204)
  reject(@CurrentPrincipal() p: Principal, @Param('id', UuidV4Pipe) id: string, @Body() body: RejectTransferDto): Promise<void> {
    return this.approvals.reject(p, id, body.reason);
  }
}
