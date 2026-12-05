import { Module } from '@nestjs/common';
import { ApprovalsController } from './approvals.controller.js';
import { ApprovalsService } from './approvals.service.js';
import { GuestController } from './guest.controller.js';
import { GuestService } from './guest.service.js';
import { RequestPublicController, RequestsController } from './requests.controller.js';
import { RequestsService } from './requests.service.js';
import { TransferNotifications } from './notifications.js';
import { SweepService } from './sweep.service.js';
import { TransfersController } from './transfers.controller.js';
import { TransfersService } from './transfers.service.js';

@Module({
  controllers: [TransfersController, GuestController, ApprovalsController, RequestsController, RequestPublicController],
  providers: [TransfersService, GuestService, ApprovalsService, RequestsService, SweepService, TransferNotifications],
  exports: [SweepService],
})
export class TransfersModule {}
