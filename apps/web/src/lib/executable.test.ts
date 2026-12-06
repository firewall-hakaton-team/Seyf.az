import { describe, expect, it } from 'vitest';
import { executableKind } from './executable';

const b = (...x: number[]) => new Uint8Array(x);

describe('executableKind', () => {
  it('detects programs by content, whatever the name', () => {
    expect(executableKind('report.pdf', b(0x4d, 0x5a, 0x90, 0))).toBe('Windows program');
    expect(executableKind('notes.txt', b(0x7f, 0x45, 0x4c, 0x46, 2))).toBe('Linux program');
    expect(executableKind('photo.jpg', b(0xcf, 0xfa, 0xed, 0xfe))).toBe('macOS or Java program');
    expect(executableKind('readme', b(0x23, 0x21, 0x2f))).toBe('Script');
  });
  it('detects scripts and installers by name, including double and trailing-dot extensions', () => {
    expect(executableKind('invoice.pdf.exe', b(0x25, 0x50))).toBe('Windows program');
    expect(executableKind('run.ps1', undefined)).toBe('PowerShell script');
    expect(executableKind('Setup.MSI', b(0xd0, 0xcf))).toBe('Windows installer');
    expect(executableKind('update.exe. ', b(0))).toBe('Windows program');
    expect(executableKind('helper.js', b(0x76, 0x61))).toBe('JavaScript file (runs in Windows Script Host)');
  });
  it('leaves ordinary documents alone', () => {
    expect(executableKind('Q3 report.pdf', b(0x25, 0x50, 0x44, 0x46))).toBeNull();
    expect(executableKind('budget.xlsx', b(0x50, 0x4b, 3, 4))).toBeNull();
    expect(executableKind('notes', b(0x68, 0x69))).toBeNull();
    expect(executableKind('exe', undefined)).toBeNull();
  });
});
