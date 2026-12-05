import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import { AdminModule } from './admin/admin.module.js';
import { AuditHeadInterceptor } from './audit/audit-head.interceptor.js';
import { TransparencyModule } from './transparency/transparency.module.js';
import { AuditModule } from './audit/audit.module.js';
import { CanaryModule } from './canary/canary.module.js';
import { AuthGuard } from './identity/auth.guard.js';
import { IdentityModule } from './identity/identity.module.js';
import { UserThrottlerGuard } from './identity/throttler.guard.js';
import { KeysModule } from './keys/keys.module.js';
import { ApiExceptionFilter } from './platform/exception.filter.js';
import { PlatformModule } from './platform/platform.module.js';
import { RecoveryModule } from './recovery/recovery.module.js';
import { SandboxModule } from './sandbox/sandbox.module.js';
import { StorageModule } from './storage/storage.module.js';
import { FallbackModule, SystemModule } from './system/system.module.js';
import { TransfersModule } from './transfers/transfers.module.js';
import { UsersModule } from './users/users.module.js';

@Module({
  imports: [
    PlatformModule,
    ThrottlerModule.forRoot({ throttlers: [{ name: 'default', ttl: 60_000, limit: 600 }], setHeaders: false }),
    AuditModule,
    TransparencyModule,
    IdentityModule,
    SystemModule,
    UsersModule,
    KeysModule,
    TransfersModule,
    CanaryModule,
    SandboxModule,
    RecoveryModule,
    StorageModule,
    AdminModule,
    FallbackModule, // must stay last
  ],
  providers: [
    // Order matters: authentication first, then the per-user rate limit.
    { provide: APP_GUARD, useExisting: AuthGuard },
    { provide: APP_GUARD, useClass: UserThrottlerGuard },
    { provide: APP_INTERCEPTOR, useClass: AuditHeadInterceptor },
    { provide: APP_FILTER, useClass: ApiExceptionFilter },
  ],
})
export class AppModule {}
