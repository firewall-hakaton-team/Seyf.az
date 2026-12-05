import { Controller, Get, Param, Post, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type {
  AuditAnchorsResponse,
  AuditHeadResponse,
  AuditListResponse,
  AuditVerifyResponse,
  WatermarkLookupResponse,
} from '@seyf/contracts';
import { CurrentPrincipal, type Principal } from '../identity/principal.js';
import { AuditHeadQuery, AuditListQuery } from './audit.dto.js';
import { AuditAnchorService } from './audit-anchor.service.js';
import { AuditQueriesService } from './audit-queries.service.js';

@Controller('audit')
export class AuditController {
  constructor(
    private readonly q: AuditQueriesService,
    private readonly anchors: AuditAnchorService,
  ) {}

  @Get('anchors')
  listAnchors(@CurrentPrincipal() p: Principal): Promise<AuditAnchorsResponse> {
    return this.anchors.list(p);
  }

  @Post('anchors')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  anchorNow(@CurrentPrincipal() p: Principal): Promise<AuditAnchorsResponse> {
    return this.anchors.anchorNow(p);
  }

  @Get()
  list(@CurrentPrincipal() p: Principal, @Query() query: AuditListQuery): Promise<AuditListResponse> {
    return this.q.list(p, query.beforeSeq, query.limit);
  }

  @Get('verify')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  verify(@CurrentPrincipal() p: Principal): Promise<AuditVerifyResponse> {
    return this.q.verify(p);
  }

  @Get('head')
  head(@CurrentPrincipal() p: Principal, @Query() query: AuditHeadQuery): Promise<AuditHeadResponse> {
    return this.q.hashAt(p, query.seq);
  }
}

@Controller('watermark')
export class WatermarkController {
  constructor(private readonly q: AuditQueriesService) {}

  @Get(':code')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  lookup(@CurrentPrincipal() p: Principal, @Param('code') code: string): Promise<WatermarkLookupResponse> {
    return this.q.watermark(p, code);
  }
}
