import { IsString, MaxLength, MinLength } from 'class-validator';

export class UserSearchQuery {
  @IsString() @MinLength(3) @MaxLength(100) search!: string;
}
