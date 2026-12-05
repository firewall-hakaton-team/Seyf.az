import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsString, Matches, MaxLength, ValidateNested } from 'class-validator';
import { SIZES, type ApproveRecoveryRequest, type CreateRecoveryRequest, type SetGuardiansRequest } from '@seyf/contracts';
import { UUID_V4 } from '../platform/b64.js';

const b64Max = (n: number) => 4 * Math.ceil(n / 3);

export class GuardianShareDto {
  @IsString() @Matches(UUID_V4) guardianId!: string;
  @IsString() @MaxLength(b64Max(SIZES.GUARDIAN_SHARE)) sealedShare!: string;
}

export class SetGuardiansDto implements SetGuardiansRequest {
  @IsString() @Matches(UUID_V4) setupId!: string;
  @IsString() @MaxLength(b64Max(SIZES.BACKUP)) guardianBackup!: string;
  @IsArray()
  @ArrayMinSize(SIZES.GUARDIANS)
  @ArrayMaxSize(SIZES.GUARDIANS)
  @ValidateNested({ each: true })
  @Type(() => GuardianShareDto)
  shares!: GuardianShareDto[];
}

export class CreateRecoveryDto implements CreateRecoveryRequest {
  @IsString() @Matches(UUID_V4) requestId!: string;
  @IsString() @MaxLength(b64Max(32)) requestPk!: string;
}

export class ApproveRecoveryDto implements ApproveRecoveryRequest {
  @IsString() @MaxLength(b64Max(SIZES.GUARDIAN_SHARE)) releasedShare!: string;
}
