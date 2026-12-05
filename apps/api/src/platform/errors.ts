import { HttpException } from '@nestjs/common';
import type { ApiError } from '@seyf/contracts';

export type ApiErrorCode = ApiError['error'];

export const STATUS_OF: Record<ApiErrorCode, number> = {
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  GONE: 410,
  CONFLICT: 409,
  VALIDATION: 400,
  UNPROCESSABLE: 422,
  TOO_MANY_REQUESTS: 429,
  METHOD_NOT_ALLOWED: 405,
  INTERNAL: 500,
};

/** An error whose JSON body is exactly the contract's ApiError. */
export class ApiHttpError extends HttpException {
  constructor(
    readonly code: ApiErrorCode,
    message?: string,
  ) {
    const body: ApiError = message === undefined ? { error: code } : { error: code, message };
    super(body, STATUS_OF[code]);
  }
}

export const unauthenticated = () => new ApiHttpError('UNAUTHENTICATED');
export const forbidden = () => new ApiHttpError('FORBIDDEN');
export const notFound = () => new ApiHttpError('NOT_FOUND');
export const gone = () => new ApiHttpError('GONE');
export const conflict = (m?: string) => new ApiHttpError('CONFLICT', m);
export const validation = (m?: string) => new ApiHttpError('VALIDATION', m);
export const unprocessable = (m?: string) => new ApiHttpError('UNPROCESSABLE', m);
export const methodNotAllowed = () => new ApiHttpError('METHOD_NOT_ALLOWED');
export const tooManyRequests = () => new ApiHttpError('TOO_MANY_REQUESTS');
