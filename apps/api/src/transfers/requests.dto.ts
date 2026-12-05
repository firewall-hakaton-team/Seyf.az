import { ArrayMaxSize, IsArray, IsIn, IsInt, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import {
  LABELS,
  POLICY_RULES,
  SIZES,
  VERDICTS,
  type CreateRequestLinkRequest,
  type Label,
  type PolicyRule,
  type RequestCompleteRequest,
  type RequestEmailRequest,
  type RequestUploadRequest,
  type RequestVerifyRequest,
  type Verdict,
} from '@seyf/contracts';
import { UUID_V4 } from '../platform/b64.js';
import { ISO_UTC } from './transfers.dto.js';

const b64Max = (n: number) => 4 * Math.ceil(n / 3);
/** One address, no spaces, control or header characters (it is mailed to). */
export const EMAIL = /^[^\s\u0000-\u001f\u007f@<>"',;:\()[\]]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,62}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,62}[A-Za-z0-9])?)+$/;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

export class CreateRequestLinkDto implements CreateRequestLinkRequest {
  @IsString() @Matches(UUID_V4) requestId!: string;
  @IsIn(LABELS) label!: Label;
  @IsString() @Matches(ISO_UTC) expiresAt!: string;
  @IsInt() @Min(1) @Max(SIZES.MAX_REQUEST_UPLOADS) maxUploads!: number;
}

export class RequestEmailDto implements RequestEmailRequest {
  @IsString() @MaxLength(320) @Matches(EMAIL) email!: string;
}

export class RequestVerifyDto implements RequestVerifyRequest {
  @IsString() @MaxLength(320) @Matches(EMAIL) email!: string;
  @IsString() @Matches(/^\d{6}$/) code!: string;
}

export class RequestUploadDto implements RequestUploadRequest {
  @IsString() @Matches(TOKEN) uploadToken!: string;
  @IsString() @Matches(UUID_V4) transferId!: string;
  @IsString() @MaxLength(b64Max(SIZES.MANIFEST_MAX)) manifest!: string;
  @IsString() @MaxLength(b64Max(SIZES.SIGNATURE)) manifestSig!: string;
  @IsString() @MaxLength(b64Max(SIZES.META_CT_MAX)) metaCt!: string;
  @IsInt() @Min(0) @Max(SIZES.OBJECT_MAX) ctLen!: number;
  @IsString() @Matches(ISO_UTC) expiresAt!: string;
  @IsInt() @Min(1) @Max(1000) maxOpens!: number;
  @IsIn(VERDICTS) verdict!: Verdict;
  @IsArray() @ArrayMaxSize(POLICY_RULES.length) @IsIn(POLICY_RULES, { each: true }) verdictRules!: PolicyRule[];
  @IsString() @MaxLength(b64Max(SIZES.SEALED_KEY)) sealedKey!: string;
  @IsString() @MaxLength(b64Max(32)) senderEdPk!: string;
  @IsString() @MaxLength(b64Max(SIZES.REQUEST_SENDER_TAG)) senderTag!: string;
}

export class RequestCompleteDto implements RequestCompleteRequest {
  @IsString() @Matches(TOKEN) uploadToken!: string;
}
