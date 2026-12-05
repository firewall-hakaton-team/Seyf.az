import { IsString, MaxLength } from 'class-validator';
import type { RegisterKeysRequest } from '@seyf/contracts';

export class RegisterKeysDto implements RegisterKeysRequest {
  @IsString() @MaxLength(200) keyRecord!: string;
  @IsString() @MaxLength(200) krSig!: string;
  @IsString() @MaxLength(200) backup!: string;
}
