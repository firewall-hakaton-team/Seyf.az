/*
 * Programs and scripts: Seyf does not carry them between people.
 *
 * Detected from the first bytes (Windows PE "MZ", ELF, Mach-O, "#!" scripts) and from the name (installers,
 * scripts, shortcuts, and double extensions such as "invoice.pdf.exe"). The content wins over the name: a renamed
 * program is still a program. This runs in the browser, before encryption on the sender's side and after
 * decryption on the recipient's: the server cannot see file content, so it cannot enforce this (threat model,
 * residual risk 4: the policy check runs on the sender's device).
 */

const EXT: Record<string, string> = {
  exe: 'Windows program',
  dll: 'Windows library',
  scr: 'Windows screen saver (a program)',
  com: 'DOS program',
  pif: 'Windows shortcut to a program',
  cpl: 'Control Panel item (a program)',
  msi: 'Windows installer',
  msp: 'Windows installer patch',
  msix: 'Windows app package',
  appx: 'Windows app package',
  bat: 'Batch script',
  cmd: 'Batch script',
  ps1: 'PowerShell script',
  psm1: 'PowerShell module',
  vbs: 'VBScript',
  vbe: 'Encoded VBScript',
  js: 'JavaScript file (runs in Windows Script Host)',
  jse: 'Encoded JScript',
  wsf: 'Windows Script File',
  wsh: 'Windows Script Host settings',
  hta: 'HTML application (runs as a program)',
  lnk: 'Windows shortcut',
  reg: 'Registry file',
  jar: 'Java program',
  sh: 'Shell script',
  command: 'macOS shell script',
  app: 'macOS application',
  pkg: 'macOS installer',
  dmg: 'macOS disk image',
  apk: 'Android app',
  iso: 'Disk image',
};

function startsWith(b: Uint8Array, sig: number[]): boolean {
  if (b.length < sig.length) return false;
  for (let i = 0; i < sig.length; i++) if (b[i] !== sig[i]) return false;
  return true;
}

/** What kind of program the file is, or null when it is not one. */
export function executableKind(name: string, bytes: Uint8Array | undefined): string | null {
  if (bytes) {
    if (startsWith(bytes, [0x4d, 0x5a])) return 'Windows program';
    if (startsWith(bytes, [0x7f, 0x45, 0x4c, 0x46])) return 'Linux program';
    if (
      startsWith(bytes, [0xfe, 0xed, 0xfa, 0xce]) ||
      startsWith(bytes, [0xfe, 0xed, 0xfa, 0xcf]) ||
      startsWith(bytes, [0xce, 0xfa, 0xed, 0xfe]) ||
      startsWith(bytes, [0xcf, 0xfa, 0xed, 0xfe]) ||
      startsWith(bytes, [0xca, 0xfe, 0xba, 0xbe])
    )
      return 'macOS or Java program';
    if (startsWith(bytes, [0x23, 0x21])) return 'Script';
  }
  // Windows ignores trailing dots and spaces ("run.exe. " opens as run.exe).
  const parts = name.toLowerCase().replace(/[\s.]+$/, '').split('.');
  if (parts.length < 2) return null;
  return EXT[parts[parts.length - 1]!.trim()] ?? null;
}
