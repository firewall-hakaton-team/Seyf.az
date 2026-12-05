import { ValidationPipe, type INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import helmet from 'helmet';
import { API_PREFIX } from '@seyf/contracts';
import { validation } from './platform/errors.js';
import { expressErrorHandler } from './platform/exception.filter.js';
import type { HttpRequest, HttpResponse, Next } from './platform/http.js';

export const BODY_LIMIT = '64kb';

/** Everything main.ts and the tests share: one place, so tests exercise the production pipeline. */
export function configureApp(app: INestApplication): void {
  const x = app as NestExpressApplication;
  x.disable('x-powered-by');
  x.set('etag', false);
  x.set('trust proxy', 1); // exactly one hop: the reverse proxy
  x.use(helmet());
  // Every response under /api: never cached.
  x.use(API_PREFIX, (_req: HttpRequest, res: HttpResponse, next: Next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  // JSON only, 64 kB; no urlencoded, no multipart (no multer).
  x.useBodyParser('json', { limit: BODY_LIMIT, strict: true });
  // A JSON body must be an object.
  x.use((req: HttpRequest, _res: HttpResponse, next: Next) => {
    const b = req.body;
    if (b !== undefined && b !== null && (typeof b !== 'object' || Array.isArray(b))) return next(validation('body must be a JSON object'));
    next();
  });
  x.use(expressErrorHandler);
  x.setGlobalPrefix(API_PREFIX.replace(/^\//, ''));
  x.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      forbidUnknownValues: true,
      validationError: { target: false, value: false },
    }),
  );
  x.enableShutdownHooks();
}
