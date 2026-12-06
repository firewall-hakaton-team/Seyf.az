using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Runtime.Versioning;
using Seyf.Core.Auth;

namespace Seyf.Windows.Platform;

/// <summary>DPAPI, CurrentUser scope, with an application-specific entropy so other apps' DPAPI calls cannot reuse the blob by accident.</summary>
[SupportedOSPlatform("windows")]
internal sealed class DpapiProtector : IProtector
{
    private static readonly byte[] Entropy = Encoding.ASCII.GetBytes("seyf-windows-keys-v1");
    public byte[] Protect(byte[] plain) => ProtectedData.Protect(plain, Entropy, DataProtectionScope.CurrentUser);
    public byte[] Unprotect(byte[] blob) => ProtectedData.Unprotect(blob, Entropy, DataProtectionScope.CurrentUser);
}

/// <summary>Windows Credential Manager (generic credentials, persisted for the local machine only, never roamed).</summary>
[SupportedOSPlatform("windows")]
internal sealed class CredentialStore : ISecretStore
{
    private const uint CredTypeGeneric = 1, PersistLocalMachine = 2;
    private const int ErrorNotFound = 1168;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct Credential
    {
        public uint Flags, Type;
        public string TargetName;
        public string? Comment;
        public long LastWritten;
        public uint CredentialBlobSize;
        public IntPtr CredentialBlob;
        public uint Persist, AttributeCount;
        public IntPtr Attributes;
        public string? TargetAlias, UserName;
    }

    [DllImport("advapi32.dll", EntryPoint = "CredWriteW", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CredWrite(ref Credential c, uint flags);

    [DllImport("advapi32.dll", EntryPoint = "CredReadW", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CredRead(string target, uint type, uint flags, out IntPtr c);

    [DllImport("advapi32.dll", EntryPoint = "CredDeleteW", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CredDelete(string target, uint type, uint flags);

    [DllImport("advapi32.dll")]
    private static extern void CredFree(IntPtr p);

    public string? Read(string name)
    {
        if (!CredRead(name, CredTypeGeneric, 0, out var p))
        {
            var err = Marshal.GetLastWin32Error();
            return err == ErrorNotFound ? null : throw new Win32Exception(err);
        }
        try
        {
            var c = Marshal.PtrToStructure<Credential>(p);
            var bytes = new byte[c.CredentialBlobSize];
            Marshal.Copy(c.CredentialBlob, bytes, 0, bytes.Length);
            return Encoding.UTF8.GetString(bytes);
        }
        finally
        {
            CredFree(p);
        }
    }

    public void Write(string name, string secret)
    {
        var bytes = Encoding.UTF8.GetBytes(secret);
        var h = GCHandle.Alloc(bytes, GCHandleType.Pinned);
        try
        {
            var c = new Credential
            {
                Type = CredTypeGeneric,
                TargetName = name,
                UserName = "seyf",
                CredentialBlobSize = (uint)bytes.Length,
                CredentialBlob = h.AddrOfPinnedObject(),
                Persist = PersistLocalMachine,
            };
            if (!CredWrite(ref c, 0)) throw new Win32Exception(Marshal.GetLastWin32Error());
        }
        finally
        {
            Array.Clear(bytes);
            h.Free();
        }
    }

    public void Delete(string name)
    {
        if (!CredDelete(name, CredTypeGeneric, 0) && Marshal.GetLastWin32Error() != ErrorNotFound) throw new Win32Exception(Marshal.GetLastWin32Error());
    }
}

/// <summary>Keeps this process out of Windows Error Reporting so a crash never ships a heap (with keys or plaintext) anywhere.</summary>
[SupportedOSPlatform("windows")]
internal static class CrashDumps
{
    [DllImport("wer.dll", CharSet = CharSet.Unicode)]
    private static extern int WerAddExcludedApplication(string exe, bool allUsers);

    [DllImport("kernel32.dll")]
    private static extern uint SetErrorMode(uint mode);

    public static void Exclude()
    {
        try
        {
            WerAddExcludedApplication(Environment.ProcessPath ?? "Seyf.exe", false);
            SetErrorMode(0x0002 /* SEM_NOGPFAULTERRORBOX */);
        }
        catch (DllNotFoundException) { }
        catch (EntryPointNotFoundException) { }
    }
}

/// <summary>The Windows "Show animations in Windows" setting (SPI_GETCLIENTAREAANIMATION); off elsewhere means motion is fine.</summary>
internal static class Motion
{
    [DllImport("user32.dll", SetLastError = false)]
    private static extern bool SystemParametersInfo(uint action, uint param, out bool value, uint winIni);

    public static bool Reduced
    {
        get
        {
            if (!OperatingSystem.IsWindows()) return false;
            try
            {
                return SystemParametersInfo(0x1042 /* SPI_GETCLIENTAREAANIMATION */, 0, out var on, 0) && !on;
            }
            catch (Exception e) when (e is DllNotFoundException or EntryPointNotFoundException)
            {
                return false;
            }
        }
    }
}
