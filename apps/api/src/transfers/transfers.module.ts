import { Module } from '@nestjs/common';
import { TransferNotifications } from './notifications.js';
import { SweepService } from './sweep.service.js';
import { TransfersController } from './transfers.controller.js';
import { TransfersService } from './transfers.service.js';

@Module({ controllers: [TransfersController], providers: [TransfersService, SweepService, TransferNotifications], exports: [SweepService] })
export class TransfersModule {}
