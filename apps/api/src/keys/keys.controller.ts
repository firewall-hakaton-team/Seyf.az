import { Body, Controller, Get, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { MyKeysResponse, RegisterKeysResponse } from '@seyf/contracts';
import { CurrentPrincipal, type Principal } from '../identity/principal.js';
import { RegisterKeysDto } from './keys.dto.js';
import { KeysService } from './keys.service.js';

@Controller('keys')
export class KeysController {
  constructor(private readonly keys: KeysService) {}

  @Post()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  register(@CurrentPrincipal() p: Principal, @Body() body: RegisterKeysDto): Promise<RegisterKeysResponse> {
    return this.keys.register(p, body);
  }

  @Get('me')
  mine(@CurrentPrincipal() p: Principal): Promise<MyKeysResponse> {
    return this.keys.mine(p);
  }
}
