import { Module } from '@nestjs/common';
import { FallbackController, SystemController } from './system.controller.js';

@Module({ controllers: [SystemController] })
export class SystemModule {}

/** Imported last so its catch-all route is registered after every real route. */
@Module({ controllers: [FallbackController] })
export class FallbackModule {}
