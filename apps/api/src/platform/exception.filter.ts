import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { ApiError } from '@seyf/contracts';
import type { HttpRequest as Request, HttpResponse as Response } from './http.js';
import { PolicyDenied } from '../policy/policy.js';
import { STATUS_OF, type ApiErrorCode } from './errors.js';

const CODE_OF_STATUS: Record<number, ApiErrorCode> = Object.fromEntries(
  Object.entries(STATUS_OF).map(([code, status]) => [status, code as ApiErrorCode]),
);

/** Builds the contract's ApiError for any thrown value. No stacks, no SQL, no request data. */
export function toApiError(exception: unknown): { status: number; body: ApiError } {
  // body-parser errors (too large, bad JSON, bad charset): a plain 400.
  const bp = exception as { type?: unknown; status?: unknown };
  if (!(exception instanceof HttpException) && typeof bp?.type === 'string' && typeof bp.status === 'number') {
    if (bp.type === 'entity.too.large') return { status: 400, body: { error: 'VALIDATION', message: 'request body too large' } };
    return { status: 400, body: { error: 'VALIDATION', message: 'malformed request body' } };
  }
  if (exception instanceof PolicyDenied) {
    const status = STATUS_OF[exception.code];
    const keep = exception.code === 'VALIDATION' || exception.code === 'UNPROCESSABLE' || exception.code === 'CONFLICT';
    return { status, body: keep ? { error: exception.code, message: exception.message } : { error: exception.code } };
  }
  if (exception instanceof HttpException) {
    let status = exception.getStatus();
    let code = CODE_OF_STATUS[status];
    if (!code) {
      // Statuses outside the contract are folded into the closest contract code.
      if (status === 413 || status === 415) {
        status = 400;
        code = 'VALIDATION';
      } else if (status >= 500) {
        status = 500;
        code = 'INTERNAL';
      } else {
        status = 400;
        code = 'VALIDATION';
      }
    }
    const resp = exception.getResponse() as unknown;
    let message: string | undefined;
    if (resp && typeof resp === 'object') {
      const r = resp as { error?: unknown; message?: unknown };
      if (typeof r.message === 'string') message = r.message;
      else if (Array.isArray(r.message)) message = r.message.filter((m) => typeof m === 'string').slice(0, 5).join('; ');
    }
    if (code === 'INTERNAL' || code === 'TOO_MANY_REQUESTS' || code === 'UNAUTHENTICATED') message = undefined;
    if (code === 'NOT_FOUND' || code === 'GONE' || code === 'METHOD_NOT_ALLOWED' || code === 'FORBIDDEN') message = undefined;
    if (message !== undefined) message = message.slice(0, 300);
    return { status, body: message ? { error: code, message } : { error: code } };
  }
  return { status: 500, body: { error: 'INTERNAL' } };
}

@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  private readonly log = new Logger('Http');

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request>();
    const { status, body } = toApiError(exception);
    if (status >= 500) {
      // Route pattern only (never the URL), and the error class plus a pg SQLSTATE when there is one.
      const route = req.route?.path ?? '(unmatched)';
      const name = (exception as Error)?.constructor?.name ?? 'unknown';
      const pgCode = (exception as { code?: unknown })?.code;
      this.log.error(`${req.method} ${route} -> ${status} ${name}${typeof pgCode === 'string' ? ` sqlstate=${pgCode}` : ''}`);
    }
    if (res.headersSent) return;
    if (status === 405) res.setHeader('Allow', 'POST');
    res.setHeader('Cache-Control', 'no-store');
    res.status(status).json(body);
  }
}

/** Express error middleware for errors raised before Nest routing (body parser). */
export function expressErrorHandler(err: unknown, _req: Request, res: Response, next: (e?: unknown) => void): void {
  if (res.headersSent) return next(err);
  const { status, body } = toApiError(err);
  res.setHeader('Cache-Control', 'no-store');
  res.status(status).json(body);
}
