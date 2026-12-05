import { Controller, Get, Param, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { UserKeyResponse, UserSearchResponse } from '@seyf/contracts';
import { CurrentPrincipal, type Principal } from '../identity/principal.js';
import { UuidV4Pipe } from '../platform/uuid.pipe.js';
import { UserSearchQuery } from './users.dto.js';
import { UsersService } from './users.service.js';

@Controller('users')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  search(@CurrentPrincipal() p: Principal, @Query() q: UserSearchQuery): Promise<UserSearchResponse> {
    return this.users.search(p, q.search);
  }

  @Get(':userId/key')
  key(@CurrentPrincipal() p: Principal, @Param('userId', UuidV4Pipe) userId: string): Promise<UserKeyResponse> {
    return this.users.keyOf(p, userId);
  }
}
