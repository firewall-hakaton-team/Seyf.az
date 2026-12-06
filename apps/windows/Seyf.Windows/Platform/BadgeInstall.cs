using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Security.Cryptography;
using System.Security.Principal;
using Microsoft.Win32;

namespace Seyf.Windows.Platform;

/// <summary>
/// One-time, per-PC setup of the File Explorer status badges (SeyfBadges.dll), and its removal.
/// </summary>
/// <remarks>
/// Explorer reads icon overlay handlers only from
/// <c>HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\ShellIconOverlayIdentifiers</c>, so this step needs admin
/// once ("Seyf.exe --install-badges" asks through UAC). Everything else (which drive, which state) is per user and needs
/// no admin. The DLL and its icons are copied to Program Files (a folder per DLL version, so an update never has to
/// replace a DLL Explorer has loaded) and registered there. Explorer loads overlay handlers when it starts: restart
/// Explorer or sign out and in afterwards.
///
/// Windows shows at most about 11 overlay handlers, chosen by name order, and sync clients put leading spaces in their
/// names to come first. Seyf's names get one more leading space than any other, so Seyf's badges always show; the
/// handlers that then sort last (possibly up to four of OneDrive's) lose theirs. Remove restores them.
/// </remarks>
[SupportedOSPlatform("windows")]
internal static class BadgeInstall
{
    private const string Overlays = @"SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\ShellIconOverlayIdentifiers";
    private const string Approved = @"SOFTWARE\Microsoft\Windows\CurrentVersion\Shell Extensions\Approved";

    /// <summary>In BadgeState order (Stored, Syncing, Attention, Failed); the same CLSIDs as seyf_badges.c.</summary>
    private static readonly string[] Clsids =
    [
        "{4311D893-6458-4AB8-A545-66F3D4DABB76}",
        "{44D95D7B-9AB3-4CFB-A76D-25DC4F86BE3E}",
        "{BD22A2E8-4CF0-4004-8D67-7A8E83B791D3}",
        "{54BDACAC-72B6-419A-A1FF-82C668CB8C18}",
    ];
    private static readonly string[] Names = ["SeyfBadge1Stored", "SeyfBadge2Syncing", "SeyfBadge3Attention", "SeyfBadge4Failed"];
    internal static readonly string[] Files = ["SeyfBadges.dll", "badge-stored.ico", "badge-syncing.ico", "badge-attention.ico", "badge-failed.ico"];

    private static string Root => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Seyf", "Badges");

    public static bool IsInstalled()
    {
        using var k = Registry.LocalMachine.OpenSubKey($@"SOFTWARE\Classes\CLSID\{Clsids[0]}\InprocServer32");
        return k?.GetValue("") is string dll && File.Exists(dll);
    }

    /// <summary>"--install-badges" / "--uninstall-badges": elevates itself if needed. Returns the process exit code.</summary>
    public static int Run(bool install)
    {
        AttachConsole(-1); // print into the terminal that started us, if any
        if (!IsAdmin()) return Elevate(install ? "--install-badges" : "--uninstall-badges");
        try
        {
            if (install) Install();
            else Uninstall();
            return 0;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or System.Security.SecurityException or InvalidOperationException)
        {
            Console.Error.WriteLine("Seyf badges: " + e.Message);
            return 3;
        }
    }

    private static int Elevate(string arg)
    {
        try
        {
            using var p = Process.Start(new ProcessStartInfo(Environment.ProcessPath!, arg) { UseShellExecute = true, Verb = "runas" })!;
            p.WaitForExit();
            Console.WriteLine(p.ExitCode == 0
                ? arg == "--install-badges"
                    ? "Seyf badges installed. Restart Explorer (or sign out and in) to see them on the Seyf drive."
                    : "Seyf badges removed. Restart Explorer (or sign out and in) to unload them."
                : $"Seyf badges: failed (exit code {p.ExitCode}).");
            return p.ExitCode;
        }
        catch (System.ComponentModel.Win32Exception)
        {
            Console.Error.WriteLine("Seyf badges: administrator permission was not given.");
            return 1223; // ERROR_CANCELLED
        }
    }

    private static void Install()
    {
        var source = Path.Combine(AppContext.BaseDirectory, "Badges");
        foreach (var f in Files)
            if (!File.Exists(Path.Combine(source, f))) throw new InvalidOperationException($"{f} is missing next to Seyf.exe.");

        var version = Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(Path.Combine(source, Files[0]))))[..12];
        var target = Path.Combine(Root, version);
        Directory.CreateDirectory(target);
        foreach (var f in Files) File.Copy(Path.Combine(source, f), Path.Combine(target, f), overwrite: true);
        var dll = Path.Combine(target, Files[0]);

        var spaces = new string(' ', FirstSpaces());
        using var overlays = Registry.LocalMachine.CreateSubKey(Overlays);
        foreach (var old in overlays.GetSubKeyNames().Where(n => n.TrimStart().StartsWith("SeyfBadge", StringComparison.Ordinal)))
            overlays.DeleteSubKeyTree(old, false);
        using var approved = Registry.LocalMachine.CreateSubKey(Approved);
        for (var i = 0; i < Clsids.Length; i++)
        {
            using (var c = Registry.LocalMachine.CreateSubKey($@"SOFTWARE\Classes\CLSID\{Clsids[i]}"))
            {
                c.SetValue("", "Seyf status badge");
                using var s = c.CreateSubKey("InprocServer32");
                s.SetValue("", dll);
                s.SetValue("ThreadingModel", "Apartment");
            }
            using (var o = overlays.CreateSubKey(spaces + Names[i])) o.SetValue("", Clsids[i]);
            approved.SetValue(Clsids[i], "Seyf status badge");
        }
        DeleteOldVersions(keep: target);
    }

    private static void Uninstall()
    {
        using (var overlays = Registry.LocalMachine.OpenSubKey(Overlays, writable: true))
            if (overlays is not null)
                foreach (var n in overlays.GetSubKeyNames().Where(n => n.TrimStart().StartsWith("SeyfBadge", StringComparison.Ordinal)))
                    overlays.DeleteSubKeyTree(n, false);
        using (var approved = Registry.LocalMachine.OpenSubKey(Approved, writable: true))
            foreach (var c in Clsids) approved?.DeleteValue(c, false);
        foreach (var c in Clsids) Registry.LocalMachine.DeleteSubKeyTree($@"SOFTWARE\Classes\CLSID\{c}", false);
        DeleteOldVersions(keep: null);
        // Program Files\Seyf\Badges, then Program Files\Seyf if nothing else is in it.
        foreach (var dir in new[] { Root, Path.GetDirectoryName(Root)! })
        {
            try
            {
                if (Directory.Exists(dir) && !Directory.EnumerateFileSystemEntries(dir).Any()) Directory.Delete(dir);
                else if (Directory.Exists(dir)) MoveFileEx(dir, null, 4); // emptied at the next restart
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException)
            {
                MoveFileEx(dir, null, 4);
            }
        }
        Console.WriteLine(IsInstalled() ? "Seyf badges: some entries are still registered." : "Seyf badges: registration removed.");
    }

    /// <summary>
    /// One more leading space than any other overlay name has, so Seyf's four sort first and always get a slot (Windows
    /// loads only the first ~11 by name). The handlers that sort last lose theirs, possibly some of OneDrive's.
    /// </summary>
    private static int FirstSpaces()
    {
        using var overlays = Registry.LocalMachine.OpenSubKey(Overlays);
        var most = overlays?.GetSubKeyNames()
            .Where(n => !n.TrimStart().StartsWith("SeyfBadge", StringComparison.Ordinal))
            .Select(n => n.Length - n.TrimStart(' ').Length)
            .DefaultIfEmpty(0).Max() ?? 0;
        return Math.Min(most + 1, 32);
    }

    /// <summary>Removes older copies; a DLL Explorer still has loaded is deleted at the next restart instead.</summary>
    private static void DeleteOldVersions(string? keep)
    {
        if (!Directory.Exists(Root)) return;
        foreach (var dir in Directory.GetDirectories(Root))
        {
            if (keep is not null && string.Equals(Path.GetFullPath(dir), Path.GetFullPath(keep), StringComparison.OrdinalIgnoreCase)) continue;
            foreach (var f in Directory.GetFiles(dir))
            {
                try { File.Delete(f); }
                catch (Exception e) when (e is IOException or UnauthorizedAccessException) { MoveFileEx(f, null, 4 /* MOVEFILE_DELAY_UNTIL_REBOOT */); }
            }
            try { Directory.Delete(dir); }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException) { MoveFileEx(dir, null, 4); }
        }
    }

    private static bool IsAdmin() => new WindowsPrincipal(WindowsIdentity.GetCurrent()).IsInRole(WindowsBuiltInRole.Administrator);

    [DllImport("kernel32.dll")]
    private static extern bool AttachConsole(int processId);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern bool MoveFileEx(string existing, string? replacement, int flags);
}
