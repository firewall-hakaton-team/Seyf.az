/**
 * File names come from the sender and are attacker input on the recipient's machine.
 * Strip path separators, control and format characters (which include the Unicode bidi overrides
 * U+202A–U+202E and U+2066–U+2069 and zero-width characters), cap the length while keeping a short
 * extension, and avoid names Windows reserves. The result is only ever rendered as a text node and
 * used as `a.download`.
 */
const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;
export const MAX_FILE_NAME = 120;

export function sanitizeFileName(input: string, max = MAX_FILE_NAME): string {
  let s = input.normalize('NFC');
  s = s.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '');
  s = s.replace(/[\\/:*?"<>|]/g, '_');
  s = s.replace(/\s+/g, ' ').trim();
  s = s.replace(/^\.+/, '').replace(/[. ]+$/, '');
  if (RESERVED.test(s)) s = `_${s}`;
  if (s.length === 0) s = 'file';

  const chars = [...s];
  if (chars.length > max) {
    const dot = s.lastIndexOf('.');
    const ext = dot > 0 ? [...s.slice(dot)] : [];
    const keepExt = ext.length > 1 && ext.length <= 10 ? ext : [];
    s = chars.slice(0, max - keepExt.length - 1).join('') + '…' + keepExt.join('');
  }
  return s;
}

/** Lower-case extension without the dot, from a sanitised name ('' if none). */
export function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toLowerCase() : '';
}
