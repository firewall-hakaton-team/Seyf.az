import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query, Req, StreamableFile } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { AppFile, CountResponse, StorageListResponse, StorageStatsResponse } from '@seyf/contracts';
import { CurrentPrincipal, type Principal } from '../identity/principal.js';
import type { HttpRequest } from '../platform/http.js';
import { UuidV4Pipe } from '../platform/uuid.pipe.js';
import { readChunkBody } from './chunk-body.js';
import { NameHashPipe } from './name-hash.pipe.js';
import {
  ChunkQueryDto,
  CreateStorageDto,
  DeleteManyDto,
  ListStorageQueryDto,
  MoveManyDto,
  NameHashQueryDto,
  RenameStorageDto,
  StorageSearchDto,
  UploadChunkQueryDto,
} from './storage.dto.js';
import { MAX_CHUNK_PAYLOAD, StorageService } from './storage.service.js';

@Controller('storage')
export class StorageController {
  constructor(private readonly storage: StorageService) {}

  @Post()
  @Throttle({ default: { limit: 300, ttl: 60_000 } })
  create(@CurrentPrincipal() p: Principal, @Body() body: CreateStorageDto): Promise<AppFile> {
    return this.storage.create(p, body);
  }

  @Get()
  list(@CurrentPrincipal() p: Principal, @Query() q: ListStorageQueryDto): Promise<StorageListResponse> {
    return this.storage.list(p, q);
  }

  @Post('move-many')
  @HttpCode(200)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  moveMany(@CurrentPrincipal() p: Principal, @Body() body: MoveManyDto): Promise<CountResponse> {
    return this.storage.moveMany(p, body);
  }

  @Post('delete-many')
  @HttpCode(200)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  deleteMany(@CurrentPrincipal() p: Principal, @Body() body: DeleteManyDto): Promise<CountResponse> {
    return this.storage.deleteMany(p, body);
  }

  @Post('stats')
  @HttpCode(200)
  stats(@CurrentPrincipal() p: Principal): Promise<StorageStatsResponse> {
    return this.storage.stats(p);
  }

  @Post('search')
  @HttpCode(200)
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  search(@CurrentPrincipal() p: Principal, @Body() body: StorageSearchDto): Promise<AppFile[]> {
    return this.storage.search(p, body);
  }

  @Get(':id/metadata')
  metadata(@CurrentPrincipal() p: Principal, @Param('id', UuidV4Pipe) id: string): Promise<AppFile> {
    return this.storage.metadata(p, id);
  }

  @Get(':nameHash/name-hash')
  byNameHash(
    @CurrentPrincipal() p: Principal,
    @Param('nameHash', NameHashPipe) nameHash: string,
    @Query() q: NameHashQueryDto,
  ): Promise<AppFile> {
    return this.storage.byNameHash(p, nameHash, q.dirId);
  }

  @Post(':id')
  @HttpCode(200)
  async upload(
    @CurrentPrincipal() p: Principal,
    @Param('id', UuidV4Pipe) id: string,
    @Query() q: UploadChunkQueryDto,
    @Req() req: HttpRequest,
  ): Promise<AppFile> {
    const data = await readChunkBody(req, MAX_CHUNK_PAYLOAD);
    return this.storage.uploadChunk(p, id, q.chunk, q.checksum, data);
  }

  @Get(':id')
  async download(
    @CurrentPrincipal() p: Principal,
    @Param('id', UuidV4Pipe) id: string,
    @Query() q: ChunkQueryDto,
  ): Promise<StreamableFile> {
    const data = await this.storage.downloadChunk(p, id, q.chunk);
    return new StreamableFile(data, { type: 'application/octet-stream', length: data.length });
  }

  @Put(':id')
  rename(
    @CurrentPrincipal() p: Principal,
    @Param('id', UuidV4Pipe) id: string,
    @Body() body: RenameStorageDto,
  ): Promise<AppFile> {
    return this.storage.rename(p, id, body);
  }

  @Delete(':id')
  @HttpCode(200)
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  remove(@CurrentPrincipal() p: Principal, @Param('id', UuidV4Pipe) id: string): Promise<CountResponse> {
    return this.storage.remove(p, id);
  }
}
