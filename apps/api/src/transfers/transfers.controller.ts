import { Body, Controller, Delete, Get, Head, HttpCode, Param, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type {
  CompleteTransferResponse,
  CreateTransferResponse,
  DownloadUrlResponse,
  InboxResponse,
  OpenTransferResponse,
  SentResponse,
  TransferLanding,
  TransferReceiptsResponse,
  UploadUrlResponse,
} from '@seyf/contracts';
import { CurrentPrincipal, type Principal } from '../identity/principal.js';
import { methodNotAllowed } from '../platform/errors.js';
import { UuidV4Pipe } from '../platform/uuid.pipe.js';
import { ClientEventDto, CreateTransferDto, SubmitReceiptDto } from './transfers.dto.js';
import { TransfersService } from './transfers.service.js';

@Controller('transfers')
export class TransfersController {
  constructor(private readonly transfers: TransfersService) {}

  @Post()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  create(@CurrentPrincipal() p: Principal, @Body() body: CreateTransferDto): Promise<CreateTransferResponse> {
    return this.transfers.create(p, body);
  }

  // Static paths first so they never reach the :id routes.
  @Get('inbox')
  inbox(@CurrentPrincipal() p: Principal): Promise<InboxResponse> {
    return this.transfers.inbox(p);
  }

  @Get('sent')
  sent(@CurrentPrincipal() p: Principal): Promise<SentResponse> {
    return this.transfers.sent(p);
  }

  @Get(':id')
  landing(@CurrentPrincipal() p: Principal, @Param('id', UuidV4Pipe) id: string): Promise<TransferLanding> {
    return this.transfers.landing(p, id);
  }

  @Post(':id/complete')
  @HttpCode(200)
  complete(@CurrentPrincipal() p: Principal, @Param('id', UuidV4Pipe) id: string): Promise<CompleteTransferResponse> {
    return this.transfers.complete(p, id);
  }

  @Post(':id/upload-url')
  @HttpCode(200)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  uploadUrl(@CurrentPrincipal() p: Principal, @Param('id', UuidV4Pipe) id: string): Promise<UploadUrlResponse> {
    return this.transfers.uploadUrl(p, id);
  }

  /** The ONLY route that releases a key. */
  @Post(':id/open')
  @HttpCode(200)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  open(@CurrentPrincipal() p: Principal, @Param('id', UuidV4Pipe) id: string): Promise<OpenTransferResponse> {
    return this.transfers.open(p, id);
  }

  /** Link scanners and HEAD-as-GET routing must never consume an open. */
  @Get(':id/open')
  openGet(): never {
    throw methodNotAllowed();
  }

  @Head(':id/open')
  openHead(): never {
    throw methodNotAllowed();
  }

  @Post(':id/download-url')
  @HttpCode(200)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  downloadUrl(@CurrentPrincipal() p: Principal, @Param('id', UuidV4Pipe) id: string): Promise<DownloadUrlResponse> {
    return this.transfers.downloadUrl(p, id);
  }

  @Delete(':id')
  @HttpCode(204)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  async remove(@CurrentPrincipal() p: Principal, @Param('id', UuidV4Pipe) id: string): Promise<void> {
    await this.transfers.remove(p, id);
  }

  @Delete(':id/recipients/:userId')
  @HttpCode(204)
  async revoke(
    @CurrentPrincipal() p: Principal,
    @Param('id', UuidV4Pipe) id: string,
    @Param('userId', UuidV4Pipe) userId: string,
  ): Promise<void> {
    await this.transfers.revoke(p, id, userId);
  }

  @Delete(':id/guests/:linkId')
  @HttpCode(204)
  async revokeGuest(
    @CurrentPrincipal() p: Principal,
    @Param('id', UuidV4Pipe) id: string,
    @Param('linkId', UuidV4Pipe) linkId: string,
  ): Promise<void> {
    await this.transfers.revokeGuest(p, id, linkId);
  }

  @Post(':id/receipt')
  @HttpCode(204)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  async submitReceipt(
    @CurrentPrincipal() p: Principal,
    @Param('id', UuidV4Pipe) id: string,
    @Body() body: SubmitReceiptDto,
  ): Promise<void> {
    await this.transfers.submitReceipt(p, id, body);
  }

  @Get(':id/receipts')
  receipts(@CurrentPrincipal() p: Principal, @Param('id', UuidV4Pipe) id: string): Promise<TransferReceiptsResponse> {
    return this.transfers.receipts(p, id);
  }

  @Post(':id/events')
  @HttpCode(204)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  async event(
    @CurrentPrincipal() p: Principal,
    @Param('id', UuidV4Pipe) id: string,
    @Body() body: ClientEventDto,
  ): Promise<void> {
    await this.transfers.clientEvent(p, id, body);
  }
}
