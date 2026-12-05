import { Global, Module } from '@nestjs/common';
import { AnchorStore, S3AnchorStore } from './anchor-store.js';
import { APP_CONFIG, loadConfig, type AppConfig } from './config.js';
import { Db } from './db.js';
import { DisabledMailer, Mailer, SmtpMailer } from './mailer.js';
import { ObjectStore, S3ObjectStore } from './object-store.js';

@Global()
@Module({
  providers: [
    { provide: APP_CONFIG, useFactory: (): AppConfig => loadConfig(process.env) },
    Db,
    { provide: ObjectStore, useFactory: (c: AppConfig) => new S3ObjectStore(c), inject: [APP_CONFIG] },
    { provide: AnchorStore, useFactory: (c: AppConfig) => new S3AnchorStore(c), inject: [APP_CONFIG] },
    { provide: Mailer, useFactory: (c: AppConfig) => (c.smtp ? new SmtpMailer(c.smtp) : new DisabledMailer()), inject: [APP_CONFIG] },
  ],
  exports: [APP_CONFIG, Db, ObjectStore, AnchorStore, Mailer],
})
export class PlatformModule {}
