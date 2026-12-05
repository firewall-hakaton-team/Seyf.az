import { Module } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../platform/config.js';
import { UsersModule } from '../users/users.module.js';
import { AuthGuard } from './auth.guard.js';
import { JoseTokenVerifier, TokenVerifier } from './token-verifier.js';

@Module({
  imports: [UsersModule],
  providers: [
    { provide: TokenVerifier, useFactory: (c: AppConfig) => JoseTokenVerifier.fromConfig(c), inject: [APP_CONFIG] },
    AuthGuard,
  ],
  exports: [TokenVerifier, AuthGuard],
})
export class IdentityModule {}
