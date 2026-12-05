import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';
import { configureApp } from './bootstrap.js';
import { APP_CONFIG, loadConfig, type AppConfig } from './platform/config.js';
import { SafeLogger } from './platform/logger.js';
import { ObjectStore, S3ObjectStore } from './platform/object-store.js';

async function main() {
  const logger = new SafeLogger();
  // Validate configuration before anything else: refuse to boot on a missing variable or default store credentials.
  try {
    loadConfig(process.env);
  } catch (e) {
    logger.fatal(`configuration error: ${(e as Error).message}`, 'Boot');
    process.exit(1);
  }
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bodyParser: false, logger, cors: false });
  configureApp(app);
  const store = app.get(ObjectStore);
  if (store instanceof S3ObjectStore) {
    try {
      await store.prepare();
    } catch (e) {
      logger.fatal(`object store check failed: ${(e as Error).message}`, 'Boot');
      process.exit(1);
    }
  }
  const config = app.get<AppConfig>(APP_CONFIG);
  await app.listen(config.port, '0.0.0.0');
  logger.log(`seyf-api listening on ${config.port}`, 'Boot');
}

void main();
