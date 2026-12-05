import { Global, Module } from '@nestjs/common';
import { AuditQueriesService } from './audit-queries.service.js';
import { AuditController, WatermarkController } from './audit.controller.js';
import { AuditService } from './audit.service.js';

@Global()
@Module({
  controllers: [AuditController, WatermarkController],
  providers: [AuditService, AuditQueriesService],
  exports: [AuditService],
})
export class AuditModule {}
