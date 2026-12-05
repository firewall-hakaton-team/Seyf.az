using System.Diagnostics;
using System.Runtime.Versioning;
using Fsp;
using Microsoft.Win32;
using Seyf.Core.Auth;
using Seyf.Core.Volume;

namespace Seyf.Windows.Platform;

/// <summary>A mounted drive letter backed by a <see cref="SeyfVolume"/>.</summary>
internal interface IDriveMount : IDisposable
{
    /// <summary>Uploads every file still being written. False if any upload failed.</summary>
    bool FlushAll(CancellationToken ct);
}

/// <summary>What differs between Windows (DPAPI, Credential Manager, WinFsp) and the offline demo on other systems.</summary>
internal interface IPlatform
{
    IProtector Protector { get; }
    ISecretStore Secrets { get; }
    /// <summary>Null when a drive can be mounted; otherwise why not, in words for the user.</summary>
    string? MountUnavailableReason { get; }
    IDriveMount Mount(SeyfVolume volume, string driveLetter, Action touch, Action<string> report);
    IReadOnlyList<string> FreeDriveLetters();
    /// <summary>Opens a file, folder or URL with its default app. False when nothing could open it (no handler, gone).</summary>
    bool Open(string pathOrUrl);
}

[SupportedOSPlatform("windows")]
internal sealed class WindowsPlatform : IPlatform
{
    public IProtector Protector { get; } = new DpapiProtector();
    public ISecretStore Secrets { get; } = new CredentialStore();

    public string? MountUnavailableReason => WinFspInstalled() ? null : "Install WinFsp to see Seyf in File Explorer.";

    private static bool WinFspInstalled()
    {
        using var key = Registry.LocalMachine.OpenSubKey(@"SOFTWARE\WOW6432Node\WinFsp") ?? Registry.LocalMachine.OpenSubKey(@"SOFTWARE\WinFsp");
        var dir = key?.GetValue("InstallDir") as string;
        return dir is not null && File.Exists(Path.Combine(dir, "bin", "winfsp-x64.dll"));
    }

    public IDriveMount Mount(SeyfVolume volume, string driveLetter, Action touch, Action<string> report)
    {
        var fs = new SeyfFileSystem(volume, touch, report);
        var host = new FileSystemHost(fs);
        int status;
        try
        {
            status = host.MountEx(driveLetter, 0, null, false, 0);
        }
        catch (Exception e) when (e is DllNotFoundException or TypeInitializationException or BadImageFormatException)
        {
            host.Dispose();
            throw new InvalidOperationException("WinFsp is not installed. Install it from winfsp.dev, then try again.");
        }
        if (status != NtStatus.Success)
        {
            host.Dispose();
            throw new InvalidOperationException($"Could not use {driveLetter} (0x{status:X8}). Pick another drive letter in Settings.");
        }
        return new WinFspMount(host, fs);
    }

    public IReadOnlyList<string> FreeDriveLetters()
    {
        var used = DriveInfo.GetDrives().Select(d => char.ToUpperInvariant(d.Name[0])).ToHashSet();
        return "DEFGHIJKLMNOPQRSTUVWXYZ".Where(c => !used.Contains(c)).Select(c => $"{c}:").ToList();
    }

    public bool Open(string pathOrUrl)
    {
        try
        {
            Process.Start(new ProcessStartInfo(pathOrUrl) { UseShellExecute = true });
            return true;
        }
        catch (Exception e) when (e is System.ComponentModel.Win32Exception or InvalidOperationException or FileNotFoundException)
        {
            return false;
        }
    }

    private sealed class WinFspMount(FileSystemHost host, SeyfFileSystem fs) : IDriveMount
    {
        public bool FlushAll(CancellationToken ct) => fs.FlushAll(ct);

        public void Dispose()
        {
            host.Unmount();
            host.Dispose();
        }
    }
}

/// <summary>
/// Offline demo (any OS): keys and tokens stay in this process, nothing is written anywhere, no drive letter.
/// </summary>
internal sealed class DemoPlatform : IPlatform
{
    public IProtector Protector { get; } = new MemoryProtector();
    public ISecretStore Secrets { get; } = new MemorySecrets();

    public string? MountUnavailableReason => OperatingSystem.IsWindows()
        ? "Demo mode does not mount a drive. Start Seyf without --demo to use S: in File Explorer."
        : "The File Explorer drive needs Windows and WinFsp.";

    public IDriveMount Mount(SeyfVolume volume, string driveLetter, Action touch, Action<string> report) =>
        throw new InvalidOperationException(MountUnavailableReason);

    public IReadOnlyList<string> FreeDriveLetters() => ["S:", "T:", "U:"];

    public bool Open(string pathOrUrl)
    {
        try
        {
            Process.Start(new ProcessStartInfo(pathOrUrl) { UseShellExecute = true });
            return true;
        }
        catch (Exception)
        {
            return false; // no browser or file handler on this machine; the demo carries on
        }
    }

    /// <summary>Keeps "stored" keys in memory only, still behind the vault's format.</summary>
    private sealed class MemoryProtector : IProtector
    {
        public byte[] Protect(byte[] plain) => plain.ToArray();
        public byte[] Unprotect(byte[] blob) => blob.ToArray();
    }

    private sealed class MemorySecrets : ISecretStore
    {
        private readonly Dictionary<string, string> _d = [];
        public string? Read(string name) => _d.GetValueOrDefault(name);
        public void Write(string name, string secret) => _d[name] = secret;
        public void Delete(string name) => _d.Remove(name);
    }
}
