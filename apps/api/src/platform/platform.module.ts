import { Global, Module } from '@nestjs/common';
import { APP_CONFIG, loadConfig, type AppConfig } from './config.js';
import { Db } from './db.js';
import { ObjectStore, S3ObjectStore } from './object-store.js';

@Global()
@Module({
  providers: [
    { provide: APP_CONFIG, useFactory: (): AppConfig => loadConfig(process.env) },
    Db,
    { provide: ObjectStore, useFactory: (c: AppConfig) => new S3ObjectStore(c), inject: [APP_CONFIG] },
  ],
  exports: [APP_CONFIG, Db, ObjectStore],
})
export class PlatformModule {}
