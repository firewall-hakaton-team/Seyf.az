import { Controller, HttpCode, Param, Post } from '@nestjs/common';
import type { ResetKeysResponse } from '@seyf/contracts';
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
}
