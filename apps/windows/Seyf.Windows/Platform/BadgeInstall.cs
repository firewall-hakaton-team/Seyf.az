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

    /// <summary>
    /// "--install-badges" / "--uninstall-badges" [--result=file]: elevates itself if needed and prints the outcome. Returns
    /// the process exit code: 0 done, 1223 no admin permission, 3 failed.
    /// </summary>
    /// <remarks>
    /// The elevated copy has no console to print to (Seyf.exe is a GUI app and UAC starts it on its own), so it writes its
    /// one-line outcome to the file named by --result, which the starting process reads, prints and deletes. The line holds
    /// no file names or secrets, only what was done or the error.
    /// </remarks>
    public static int Run(bool install, string? resultFile)
    {
        AttachConsole(-1); // print into the terminal that started us, if any
        if (!IsAdmin())
        {
            var (code, message) = Elevate(install);
            Say(message, code != 0);
            return code;
        }
        int result;
        string text;
        try
        {
            text = install ? Install() : Uninstall();
            result = 0;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or System.Security.SecurityException or InvalidOperationException)
        {
            text = "Seyf badges: failed. " + e.Message;
            result = 3;
        }
        if (resultFile is not null)
        {
            try { File.WriteAllText(resultFile, text); }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
        }
        Say(text, result != 0);
        return result;
    }

    private static void Say(string text, bool error)
    {
        try
        {
            var w = error ? Console.Error : Console.Out;
            w.WriteLine(text);
            w.Flush();
        }
        catch (IOException)
        {
        }
    }

    /// <summary>Runs "Seyf.exe --(un)install-badges" as administrator (UAC) and waits. Also used by Settings.</summary>
    public static (int Code, string Message) Elevate(bool install)
    {
        var result = Path.Combine(Path.GetTempPath(), $"seyf-badges-{Guid.NewGuid():N}.txt");
        try
        {
            var arg = (install ? "--install-badges" : "--uninstall-badges") + $" \"--result={result}\"";
            using var p = Process.Start(new ProcessStartInfo(Environment.ProcessPath!, arg) { UseShellExecute = true, Verb = "runas" })!;
            p.WaitForExit();
            string? text = null;
            try { text = File.Exists(result) ? File.ReadAllText(result).Trim() : null; }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
            return (p.ExitCode, string.IsNullOrEmpty(text) ? $"Seyf badges: failed (exit code {p.ExitCode})." : text);
        }
        catch (System.ComponentModel.Win32Exception)
        {
            return (1223, "Seyf badges: administrator permission was not given, so nothing changed."); // ERROR_CANCELLED
        }
        finally
        {
            try { File.Delete(result); }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
        }
    }

    private static string Install()
    {
        var source = Path.Combine(AppContext.BaseDirectory, "Badges");
        foreach (var f in Files)
            if (!File.Exists(Path.Combine(source, f))) throw new InvalidOperationException($"Badges\\{f} is missing next to Seyf.exe.");

        var version = Version(source);
        var target = Path.Combine(Root, version);
        Directory.CreateDirectory(target);
        foreach (var f in Files)
        {
            // The folder is named after the content, so a file already there is this version's: Explorer (or any app
            // with a file dialog) may have it loaded, and overwriting it would fail for nothing.
            var to = Path.Combine(target, f);
            if (File.Exists(to) && SameBytes(Path.Combine(source, f), to)) continue;
            try { File.Copy(Path.Combine(source, f), to, overwrite: true); }
            catch (IOException e)
            {
                throw new IOException($"{f} in {target} is in use and differs from this build. Restart Explorer (or Windows) and try again.", e);
            }
        }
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
        return $"Seyf badges installed (version {version}, first in the overlay list). Restart Explorer (or sign out and in) to see them.";
    }

    /// <summary>12 hex digits of SHA-256 over all badge files, so new icons get a new folder too.</summary>
    internal static string Version(string dir)
    {
        using var h = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        foreach (var f in Files) h.AppendData(SHA256.HashData(File.ReadAllBytes(Path.Combine(dir, f))));
        return Convert.ToHexString(h.GetHashAndReset())[..12];
    }

    private static bool SameBytes(string a, string b) =>
        SHA256.HashData(File.ReadAllBytes(a)).AsSpan().SequenceEqual(SHA256.HashData(File.ReadAllBytes(b)));

    private static string Uninstall()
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
        return IsInstalled()
            ? "Seyf badges: some entries are still registered."
            : "Seyf badges removed. Restart Explorer (or sign out and in) to unload them; leftover files go at the next restart.";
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
