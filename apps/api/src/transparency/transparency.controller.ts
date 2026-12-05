import { Controller, Get, Query } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';
import type { TransparencyResponse } from '@seyf/contracts';
import { CurrentPrincipal, type Principal } from '../identity/principal.js';
import { TransparencyService } from './transparency.service.js';

export class TransparencyQuery {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  after?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000)
  limit?: number;
}

@Controller('transparency')
export class TransparencyController {
  constructor(private readonly t: TransparencyService) {}

  @Get()
  list(@CurrentPrincipal() p: Principal, @Query() q: TransparencyQuery): Promise<TransparencyResponse> {
    return this.t.list(p, q.after ?? 0, q.limit);
  }
}
