import { Controller, Delete, Get, HttpCode, Param, Post } from '@nestjs/common';
import type { AdminDeleteTransferResponse, AdminOverviewResponse, ResetKeysResponse } from '@seyf/contracts';
import { CurrentPrincipal, type Principal } from '../identity/principal.js';
import { UuidV4Pipe } from '../platform/uuid.pipe.js';
import { AdminService } from './admin.service.js';

@Controller('admin')
export class AdminController {
  constructor(private readonly admin: AdminService) {}

  @Post('keys/:userId/reset')
  @HttpCode(200)
  reset(@CurrentPrincipal() p: Principal, @Param('userId', UuidV4Pipe) userId: string): Promise<ResetKeysResponse> {
    return this.admin.resetKeys(p, userId);
  }

  @Get('overview')
  overview(@CurrentPrincipal() p: Principal): Promise<AdminOverviewResponse> {
    return this.admin.overview(p);
  }

  @Delete('transfers/:id')
  @HttpCode(200)
  deleteTransfer(@CurrentPrincipal() p: Principal, @Param('id', UuidV4Pipe) id: string): Promise<AdminDeleteTransferResponse> {
    return this.admin.deleteTransfer(p, id);
  }
}
