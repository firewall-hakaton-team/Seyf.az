import { Module } from '@nestjs/common';
import { SweepService } from './sweep.service.js';
import { TransfersController } from './transfers.controller.js';
import { TransfersService } from './transfers.service.js';

@Module({ controllers: [TransfersController], providers: [TransfersService, SweepService], exports: [SweepService] })
export class TransfersModule {}
