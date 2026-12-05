import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { AUDIT_HEAD_HEADER } from '@seyf/contracts';
import { catchError, from, mergeMap, Observable, throwError } from 'rxjs';
import type { HttpRequest, HttpResponse } from '../platform/http.js';
import { GENESIS_PREV_HASH } from './audit-hash.js';
import { AuditService } from './audit.service.js';

/**
 * Sets `x-seyf-audit-head: <seq>:<b64 hash>` on every authenticated response (success or error),
 * read after the handler's transaction committed. An empty chain is reported as `0:<32 zero bytes>`.
 */
@Injectable()
export class AuditHeadInterceptor implements NestInterceptor {
  constructor(private readonly audit: AuditService) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = ctx.switchToHttp().getRequest<HttpRequest>();
    const res = ctx.switchToHttp().getResponse<HttpResponse>();
    if (!req.principal) return next.handle();
    const setHead = async () => {
      try {
        const h = await this.audit.head();
        if (!res.headersSent) {
          res.setHeader(
            AUDIT_HEAD_HEADER,
            h ? `${h.seq}:${h.hash.toString('base64')}` : `0:${GENESIS_PREV_HASH.toString('base64')}`,
          );
        }
      } catch {
        /* the header is advisory; never fail a response over it */
      }
    };
    return next.handle().pipe(
      mergeMap(async (v) => {
        await setHead();
        return v;
      }),
      catchError((err) => from(setHead()).pipe(mergeMap(() => throwError(() => err)))),
    );
  }
}
