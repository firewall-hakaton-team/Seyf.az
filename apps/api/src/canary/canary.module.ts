import { Module } from '@nestjs/common';
import { CanaryArmController, CanaryPublicController } from './canary.controller.js';
import { CanaryService } from './canary.service.js';

@Module({ controllers: [CanaryArmController, CanaryPublicController], providers: [CanaryService], exports: [CanaryService] })
export class CanaryModule {}
