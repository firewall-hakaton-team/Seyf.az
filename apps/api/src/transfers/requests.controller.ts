import { Body, Controller, Delete, Get, Head, HttpCode, Param, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type {
  CompleteTransferResponse,
  CreateTransferResponse,
  RequestLanding,
  RequestLinkItem,
  RequestLinkListResponse,
  RequestVerifyResponse,
} from '@seyf/contracts';
import { CurrentPrincipal, Public, type Principal } from '../identity/principal.js';
import { methodNotAllowed } from '../platform/errors.js';
import { UuidV4Pipe } from '../platform/uuid.pipe.js';
import { CreateRequestLinkDto, RequestCompleteDto, RequestEmailDto, RequestUploadDto, RequestVerifyDto } from './requests.dto.js';
import { RequestsService } from './requests.service.js';

/** The member's own request links (crypto-spec section 11). */
@Controller('requests')
export class RequestsController {
  constructor(private readonly requests: RequestsService) {}

  @Post()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  create(@CurrentPrincipal() p: Principal, @Body() body: CreateRequestLinkDto): Promise<RequestLinkItem> {
    return this.requests.create(p, body);
  }

  @Get()
  list(@CurrentPrincipal() p: Principal): Promise<RequestLinkListResponse> {
    return this.requests.list(p);
  }

  @Delete(':id')
  @HttpCode(204)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  revoke(@CurrentPrincipal() p: Principal, @Param('id', UuidV4Pipe) id: string): Promise<void> {
    return this.requests.revoke(p, id);
  }
}

/** Public routes of a request link, for an external party without an account. Rate limited per client address. */
@Controller('request')
@Public()
export class RequestPublicController {
  constructor(private readonly requests: RequestsService) {}

  @Get(':id')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  landing(@Param('id', UuidV4Pipe) id: string): Promise<RequestLanding> {
    return this.requests.landing(id);
  }

  @Post(':id/email')
  @HttpCode(204)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  email(@Param('id', UuidV4Pipe) id: string, @Body() body: RequestEmailDto): Promise<void> {
    return this.requests.sendCode(id, body.email);
  }

  @Post(':id/verify')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  verify(@Param('id', UuidV4Pipe) id: string, @Body() body: RequestVerifyDto): Promise<RequestVerifyResponse> {
    return this.requests.verify(id, body.email, body.code);
  }

  @Post(':id/uploads')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  upload(@Param('id', UuidV4Pipe) id: string, @Body() body: RequestUploadDto): Promise<CreateTransferResponse> {
    return this.requests.upload(id, body);
  }

  @Post(':id/uploads/:transferId/complete')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  complete(
    @Param('id', UuidV4Pipe) id: string,
    @Param('transferId', UuidV4Pipe) transferId: string,
    @Body() body: RequestCompleteDto,
  ): Promise<CompleteTransferResponse> {
    return this.requests.complete(id, transferId, body.uploadToken);
  }

  /** A link scanner following the link must never send mail or spend anything. */
  @Get(':id/email')
  emailGet(): never {
    throw methodNotAllowed();
  }

  @Head(':id/email')
  emailHead(): never {
    throw methodNotAllowed();
  }
}
