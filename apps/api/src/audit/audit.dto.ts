import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';

export class AuditListQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) beforeSeq?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
}

export class AuditHeadQuery {
  @Type(() => Number) @IsInt() @Min(1) seq!: number;
}
