import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  CLIENT_EVENT_REASONS,
  LABELS,
  OVERRIDE_REASONS,
  POLICY_RULES,
  REJECT_REASONS,
  SIZES,
  VERDICTS,
  type ClientEventReason,
  type ClientEventRequest,
  type CreateTransferRequest,
  type GuestOpenRequest,
  type Label,
  type OverrideReason,
  type PolicyRule,
  type RejectReason,
  type RejectTransferRequest,
  type SubmitReceiptRequest,
  type Verdict,
} from '@seyf/contracts';
import { UUID_V4 } from '../platform/b64.js';

export const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

/** base64 length bound for n bytes */
const b64Max = (n: number) => 4 * Math.ceil(n / 3);

export class OverrideDto {
  @IsIn(OVERRIDE_REASONS) reason!: OverrideReason;
}

export class RecipientDto {
  @IsString() @Matches(UUID_V4) userId!: string;
  @IsString() @MaxLength(b64Max(SIZES.SEALED_KEY)) sealedKey!: string;
}

export class GuestLinkDto {
  @IsString() @Matches(UUID_V4) linkId!: string;
  // Deliberately loose: one address, no spaces or control characters. It is shown and watermarked, never mailed to.
  @IsString() @MaxLength(320) @Matches(/^[^\s\u0000-\u001f\u007f@<>"',;]{1,64}@[^\s\u0000-\u001f\u007f@<>"',;]{1,255}$/) email!: string;
  @IsString() @MaxLength(b64Max(SIZES.GUEST_WRAPPED_KEY)) wrappedKey!: string;
  @IsString() @MaxLength(b64Max(SIZES.GUEST_VERIFIER)) verifier!: string;
}

export class GuestOpenDto implements GuestOpenRequest {
  @IsString() @MaxLength(b64Max(SIZES.GUEST_PROOF)) proof!: string;
}

export class CreateTransferDto implements CreateTransferRequest {
  @IsString() @Matches(UUID_V4) transferId!: string;
  @IsString() @MaxLength(b64Max(SIZES.MANIFEST_MAX)) manifest!: string;
  @IsString() @MaxLength(b64Max(SIZES.SIGNATURE)) manifestSig!: string;
  @IsString() @MaxLength(b64Max(SIZES.META_CT_MAX)) metaCt!: string;
  @IsInt() @Min(0) @Max(SIZES.TRANSFER_MAX) ctLen!: number;
  @IsIn(LABELS) label!: Label;
  @IsString() @Matches(ISO_UTC) expiresAt!: string;
  @IsInt() @Min(1) @Max(1000) maxOpens!: number;
  @IsIn(VERDICTS) verdict!: Verdict;
  @IsArray() @ArrayMaxSize(POLICY_RULES.length) @IsIn(POLICY_RULES, { each: true }) verdictRules!: PolicyRule[];

  @IsOptional() @IsObject() @ValidateNested() @Type(() => OverrideDto) override?: OverrideDto;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(SIZES.MAX_RECIPIENTS)
  @ValidateNested({ each: true })
  @Type(() => RecipientDto)
  recipients!: RecipientDto[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(SIZES.MAX_GUESTS)
  @ValidateNested({ each: true })
  @Type(() => GuestLinkDto)
  guests?: GuestLinkDto[];
  @IsOptional() @IsBoolean() requestReceipt?: boolean;
}

export class SubmitReceiptDto implements SubmitReceiptRequest {
  @IsString() @MaxLength(b64Max(SIZES.RECEIPT)) receipt!: string;
  @IsString() @MaxLength(b64Max(SIZES.SIGNATURE)) sig!: string;
}

export class RejectTransferDto implements RejectTransferRequest {
  @IsIn(REJECT_REASONS) reason!: RejectReason;
}

export class ClientEventDto implements ClientEventRequest {
  @IsIn(['DECRYPT_FAILED']) type!: 'DECRYPT_FAILED';
  @IsIn(CLIENT_EVENT_REASONS) reason!: ClientEventReason;
}
