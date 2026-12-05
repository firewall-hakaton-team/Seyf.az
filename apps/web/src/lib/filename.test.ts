import { describe, expect, it } from 'vitest';
import { sanitizeFileName } from './filename';

describe('sanitizeFileName', () => {
  it('keeps ordinary names, including Azerbaijani letters', () => {
    expect(sanitizeFileName('Hesabat 2026 – IV rüb.pdf')).toBe('Hesabat 2026 – IV rüb.pdf');
    expect(sanitizeFileName('Müqavilə_ŞİRKƏT.docx')).toBe('Müqavilə_ŞİRKƏT.docx');
  });
  it('removes path separators and traversal', () => {
    expect(sanitizeFileName('../../etc/passwd')).toBe('_.._etc_passwd');
    expect(sanitizeFileName('C:\\Windows\\evil.exe')).toBe('C__Windows_evil.exe');
  });
  it('removes bidi overrides that disguise the extension', () => {
    // "invoice\u202Efdp.exe" displays as "invoiceexe.pdf"
    expect(sanitizeFileName('invoice\u202Efdp.exe')).toBe('invoicefdp.exe');
    expect(sanitizeFileName('a\u2066b\u2069c\u200Bd.txt')).toBe('abcd.txt');
  });
  it('removes control characters and newlines', () => {
    expect(sanitizeFileName('re\u0000port\r\n.pdf')).toBe('report.pdf');
  });
  it('handles empty, dot-only and reserved names', () => {
    expect(sanitizeFileName('')).toBe('file');
    expect(sanitizeFileName('...')).toBe('file');
    expect(sanitizeFileName('CON.txt')).toBe('_CON.txt');
    expect(sanitizeFileName('.bashrc')).toBe('bashrc');
  });
  it('caps the length and keeps the extension', () => {
    const out = sanitizeFileName(`${'a'.repeat(300)}.pdf`);
    expect([...out].length).toBe(120);
    expect(out.endsWith('….pdf')).toBe(true);
  });
});
