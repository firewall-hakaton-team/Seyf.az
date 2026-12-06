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
    /// <summary>Files whose last save failed and whose changes are only in memory on this PC.</summary>
    int FailedSaves { get; }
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

    internal static bool WinFspInstalled()
    {
        using var key = Registry.LocalMachine.OpenSubKey(@"SOFTWARE\WOW6432Node\WinFsp") ?? Registry.LocalMachine.OpenSubKey(@"SOFTWARE\WinFsp");
        var dir = key?.GetValue("InstallDir") as string;
        return dir is not null && File.Exists(Path.Combine(dir, "bin", "winfsp-x64.dll"));
    }

    public IDriveMount Mount(SeyfVolume volume, string driveLetter, Action touch, Action<string> report) =>
        MountWinFsp(volume, driveLetter, touch, report);

    /// <summary>The one drive implementation: <see cref="SeyfFileSystem"/> over a volume, through WinFsp.</summary>
    internal static IDriveMount MountWinFsp(SeyfVolume volume, string driveLetter, Action touch, Action<string> report)
    {
        var fs = new SeyfFileSystem(volume, touch, report);
        FileSystemHost? host = null;
        DriveIcon.Set(driveLetter); // before the drive appears, so Explorer shows "Seyf (S:)" with the Seyf icon at once
        int status;
        try
        {
            host = new FileSystemHost(fs);
            status = host.MountEx(driveLetter, 0, null, false, 0);
        }
        catch (Exception e) when (e is DllNotFoundException or TypeInitializationException or BadImageFormatException or TypeLoadException or ArgumentException)
        {
            host?.Dispose();
            DriveIcon.Remove(driveLetter);
            var inner = e is TypeInitializationException { InnerException: { } i } ? i : e;
            throw new InvalidOperationException(inner is DllNotFoundException
                ? "WinFsp is not installed. Install it from winfsp.dev, then try again."
                : $"WinFsp couldn't be loaded ({inner.GetType().Name}: {inner.Message}). Reinstall WinFsp from winfsp.dev.");
        }
        if (status != NtStatus.Success)
        {
            host.Dispose();
            DriveIcon.Remove(driveLetter);
            throw new InvalidOperationException($"Could not use {driveLetter} (0x{status:X8}). Pick another drive letter in Settings.");
        }
        return new WinFspMount(host, fs, driveLetter, new BadgeServer(volume, driveLetter, fs.SaveFailed, paths => Changed(host, paths)));
    }

    /// <summary>
    /// Raises a real file change ("attributes changed") for each path ("\a\b.txt"), as if it had been modified on the
    /// drive. Explorer's folder views listen for these and re-read the item, overlay badge included; that is what makes
    /// the arrows show while a copy is still running (SHChangeNotify alone doesn't). Names are upper-cased: WinFsp's
    /// normalised form for a case-insensitive drive that doesn't normalise names itself.
    /// </summary>
    private static void Changed(FileSystemHost host, IReadOnlyList<string> paths)
    {
        if (paths.Count == 0 || host.NotifyBegin(200) != NtStatus.Success) return; // a rename is running: next tick
        try
        {
            host.Notify(paths.Select(p => new Fsp.Interop.NotifyInfo
            {
                FileName = p.ToUpperInvariant(),
                Action = Fsp.Interop.NotifyAction.Modified,
                Filter = Fsp.Interop.NotifyFilter.ChangeAttributes,
            }).ToArray());
        }
        finally
        {
            host.NotifyEnd();
        }
    }

    public IReadOnlyList<string> FreeDriveLetters() => FreeLetters();

    internal static IReadOnlyList<string> FreeLetters()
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

    private sealed class WinFspMount(FileSystemHost host, SeyfFileSystem fs, string driveLetter, BadgeServer badges) : IDriveMount
    {
        public bool FlushAll(CancellationToken ct) => fs.FlushAll(ct);
        public int FailedSaves => fs.FailedSaves;

        public void Dispose()
        {
            try
            {
                badges.Dispose(); // first: Explorer stops asking before the drive goes
                host.Unmount();
                host.Dispose();
            }
            finally
            {
                DriveIcon.Remove(driveLetter);
            }
        }
    }
}

/// <summary>
/// Offline demo (any OS): sign-in tokens stay in this process and the server is in memory. On Windows with WinFsp the
/// in-memory demo volume is mounted as a drive through the same <see cref="SeyfFileSystem"/> as a real account, so the
/// File Explorer drive can be shown and tested without a server. This is client-only: no server code or endpoint knows
/// about demo mode (AGENTS.md invariant 9), and the volume still encrypts every file before it reaches the fake server.
/// </summary>
internal sealed class DemoPlatform : IPlatform
{
    public IProtector Protector { get; } = new MemoryProtector();
    public ISecretStore Secrets { get; } = new MemorySecrets();

    public string? MountUnavailableReason =>
        !OperatingSystem.IsWindows() ? "The File Explorer drive needs Windows and WinFsp."
        : WindowsPlatform.WinFspInstalled() ? null
        : "Install WinFsp to see Seyf in File Explorer.";

    public IDriveMount Mount(SeyfVolume volume, string driveLetter, Action touch, Action<string> report) =>
        OperatingSystem.IsWindows() && WindowsPlatform.WinFspInstalled()
            ? WindowsPlatform.MountWinFsp(volume, driveLetter, touch, report)
            : throw new InvalidOperationException(MountUnavailableReason);

    public IReadOnlyList<string> FreeDriveLetters() => OperatingSystem.IsWindows() ? WindowsPlatform.FreeLetters() : ["S:", "T:", "U:"];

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
