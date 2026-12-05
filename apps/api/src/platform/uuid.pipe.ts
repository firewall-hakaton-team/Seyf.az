import { Injectable, PipeTransform } from '@nestjs/common';
import { validation } from './errors.js';
import { isUuidV4 } from './b64.js';

/** Route params must be lowercase UUIDv4; anything else is 400 before any lookup. */
@Injectable()
export class UuidV4Pipe implements PipeTransform<unknown, string> {
  transform(value: unknown): string {
    if (!isUuidV4(value)) throw validation('id must be a lowercase UUIDv4');
    return value;
  }
}
