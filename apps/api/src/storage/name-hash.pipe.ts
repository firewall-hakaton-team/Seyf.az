import { Injectable, PipeTransform } from '@nestjs/common';
import { validation } from '../platform/errors.js';
import { NAME_HASH } from './storage.dto.js';

@Injectable()
export class NameHashPipe implements PipeTransform<unknown, string> {
  transform(value: unknown): string {
    if (typeof value !== 'string' || !NAME_HASH.test(value)) throw validation('nameHash must be lowercase hex');
    return value;
  }
}
