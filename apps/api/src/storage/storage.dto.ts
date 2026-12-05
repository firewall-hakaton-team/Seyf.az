import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import type {
  CreateStorageRequest,
  DeleteManyRequest,
  MoveManyRequest,
  RenameStorageRequest,
  StorageOrder,
  StorageOrderBy,
  StorageSearchRequest,
} from '@seyf/contracts';
import { UUID_V4 } from '../platform/b64.js';
import { ISO_UTC } from '../transfers/transfers.dto.js';

export const NAME_HASH = /^[0-9a-f]{16,128}$/;
export const SEARCH_TAG = /^[0-9a-f]{16,128}$/;
export const SEARCH_TOKEN = /^[0-9a-f]{16,128}:[1-9][0-9]{0,3}$/;
export const MIME = /^(?:dir|[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,126}\/[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,126})$/;
export const DIGEST = /^[0-9a-f]{32,128}$/;
export const ENCRYPTED_KEY_MAX = 1024;
export const ENCRYPTED_NAME_MAX = 4096;
export const MAX_SEARCH_TOKENS = 256;
export const MAX_BULK_IDS = 1000;
export const SEARCH_LIMIT_MAX = 100;

const b64Max = (n: number) => 4 * Math.ceil(n / 3);

export const STORAGE_ORDERS: readonly StorageOrder[] = ['asc', 'desc'];
export const STORAGE_ORDER_BYS: readonly StorageOrderBy[] = ['name_hash', 'size', 'created_at', 'file_modified_at', 'mime'];

export class CreateStorageDto implements CreateStorageRequest {
  @IsString() @Matches(UUID_V4) id!: string;
  @IsString() @MaxLength(b64Max(ENCRYPTED_KEY_MAX)) encryptedKey!: string;
  @IsString() @Matches(NAME_HASH) nameHash!: string;
  @IsString() @MaxLength(b64Max(ENCRYPTED_NAME_MAX)) encryptedName!: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_SEARCH_TOKENS)
  @IsString({ each: true })
  @Matches(SEARCH_TOKEN, { each: true })
  searchTokens?: string[];

  @IsString() @MaxLength(255) @Matches(MIME) mime!: string;
  @IsOptional() @IsInt() @Min(0) @Max(Number.MAX_SAFE_INTEGER) size?: number;
  @IsOptional() @IsInt() @Min(1) @Max(2_000_000_000) chunks?: number;
  @IsOptional() @IsString() @Matches(UUID_V4) fileId?: string | null;
  @IsOptional() @IsString() @Matches(ISO_UTC) fileModifiedAt?: string;
  @IsOptional() @IsString() @Matches(DIGEST) sha256?: string;
}

export class RenameStorageDto implements RenameStorageRequest {
  @IsString() @Matches(NAME_HASH) nameHash!: string;
  @IsString() @MaxLength(b64Max(ENCRYPTED_NAME_MAX)) encryptedName!: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_SEARCH_TOKENS)
  @IsString({ each: true })
  @Matches(SEARCH_TOKEN, { each: true })
  searchTokens?: string[];
}

export class MoveManyDto implements MoveManyRequest {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_BULK_IDS)
  @IsString({ each: true })
  @Matches(UUID_V4, { each: true })
  ids!: string[];

  @ValidateIf((o: MoveManyDto) => o.fileId !== null)
  @IsString()
  @Matches(UUID_V4)
  fileId!: string | null;
}

export class DeleteManyDto implements DeleteManyRequest {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_BULK_IDS)
  @IsString({ each: true })
  @Matches(UUID_V4, { each: true })
  ids!: string[];
}

export class StorageSearchDto implements StorageSearchRequest {
  @IsOptional() @IsString() @Matches(UUID_V4) dirId?: string | null;

  @IsArray()
  @ArrayMaxSize(MAX_SEARCH_TOKENS)
  @IsString({ each: true })
  @Matches(SEARCH_TAG, { each: true })
  searchTokens!: string[];

  @IsOptional() @IsInt() @Min(1) @Max(SEARCH_LIMIT_MAX) limit?: number;
  @IsOptional() @IsInt() @Min(0) @Max(100_000) skip?: number;
}

export class ListStorageQueryDto {
  @IsOptional() @IsString() @Matches(UUID_V4) dirId?: string;
  @IsOptional() @IsIn(STORAGE_ORDERS) order?: StorageOrder;
  @IsOptional() @IsIn(STORAGE_ORDER_BYS) orderBy?: StorageOrderBy;
  @IsOptional() @IsIn(['true', 'false']) dirsOnly?: 'true' | 'false';
}

export class NameHashQueryDto {
  @IsOptional() @IsString() @Matches(UUID_V4) dirId?: string;
}

export class ChunkQueryDto {
  @IsString() @Matches(/^(?:0|[1-9][0-9]{0,8})$/) chunk!: string;
}

export class UploadChunkQueryDto extends ChunkQueryDto {
  @IsString() @Matches(/^[0-9a-fA-F]{64}$/) checksum!: string;
}
