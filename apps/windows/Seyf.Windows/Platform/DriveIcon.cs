using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using Microsoft.Win32;

namespace Seyf.Windows.Platform;

/// <summary>
/// The Seyf icon and the label "Seyf" for the mounted drive letter in File Explorer, per user (HKCU, no admin):
/// <c>HKCU\Software\Classes\Applications\Explorer.exe\Drives\S\DefaultIcon</c> and <c>DefaultLabel</c>. Only keys
/// Seyf created (marked with <see cref="Marker"/>) are ever changed or removed; a user's own icon for that letter is kept.
/// </summary>
[SupportedOSPlatform("windows")]
internal static class DriveIcon
{
    private const string DrivesKey = @"Software\Classes\Applications\Explorer.exe\Drives";
    private const string Marker = "SeyfOwned";

    /// <summary>Set before mounting, so Explorer shows the icon as the drive appears.</summary>
    public static void Set(string driveLetter)
    {
        var letter = Letter(driveLetter);
        if (letter is null) return;
        try
        {
            using var drives = Registry.CurrentUser.CreateSubKey(DrivesKey);
            using (var existing = drives.OpenSubKey(letter))
            {
                if (existing is not null && existing.GetValue(Marker) is null) return; // the user's own setting for this letter
            }
            using var key = drives.CreateSubKey(letter);
            key.SetValue(Marker, 1, RegistryValueKind.DWord);
            using (var icon = key.CreateSubKey("DefaultIcon")) icon.SetValue("", IconPath());
            using (var label = key.CreateSubKey("DefaultLabel")) label.SetValue("", "Seyf");
            Refresh();
        }
        catch (Exception e) when (e is UnauthorizedAccessException or IOException or System.Security.SecurityException)
        {
            // cosmetic only: the drive works with Windows' own icon
        }
    }

    /// <summary>After unmounting (lock, quit, drive off).</summary>
    public static void Remove(string driveLetter)
    {
        if (Letter(driveLetter) is { } letter) RemoveOwned(letter);
        Refresh();
    }

    /// <summary>At start: drop entries left by a crash, except for a letter that is mounted right now (another Seyf).</summary>
    public static void RemoveStale()
    {
        try
        {
            using var drives = Registry.CurrentUser.OpenSubKey(DrivesKey);
            if (drives is null) return;
            var mounted = DriveInfo.GetDrives().Select(d => char.ToUpperInvariant(d.Name[0]).ToString()).ToHashSet();
            foreach (var letter in drives.GetSubKeyNames().Where(n => n.Length == 1 && !mounted.Contains(n.ToUpperInvariant())))
                RemoveOwned(letter);
        }
        catch (Exception e) when (e is UnauthorizedAccessException or IOException or System.Security.SecurityException)
        {
        }
    }

    private static void RemoveOwned(string letter)
    {
        try
        {
            using var drives = Registry.CurrentUser.OpenSubKey(DrivesKey, writable: true);
            using (var key = drives?.OpenSubKey(letter))
            {
                if (key?.GetValue(Marker) is null) return;
            }
            drives!.DeleteSubKeyTree(letter, throwOnMissingSubKey: false);
        }
        catch (Exception e) when (e is UnauthorizedAccessException or IOException or System.Security.SecurityException)
        {
        }
    }

    private static string? Letter(string driveLetter) =>
        driveLetter.Length >= 1 && char.IsAsciiLetter(driveLetter[0]) ? char.ToUpperInvariant(driveLetter[0]).ToString() : null;

    /// <summary>
    /// A copy of seyf.ico in %LOCALAPPDATA%\Seyf, so the registry never points into a build or download folder that may
    /// move or be deleted; Seyf.exe's own icon if that fails.
    /// </summary>
    private static string IconPath()
    {
        var source = Path.Combine(AppContext.BaseDirectory, "seyf.ico");
        try
        {
            var dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Seyf");
            var ico = Path.Combine(dir, "seyf.ico");
            if (File.Exists(source))
            {
                Directory.CreateDirectory(dir);
                if (!File.Exists(ico) || new System.IO.FileInfo(ico).Length != new System.IO.FileInfo(source).Length) File.Copy(source, ico, overwrite: true);
            }
            if (File.Exists(ico)) return ico;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
        }
        return $"{Environment.ProcessPath},0";
    }

    [DllImport("shell32.dll")]
    private static extern void SHChangeNotify(int eventId, uint flags, IntPtr item1, IntPtr item2);

    /// <summary>Tells Explorer to re-read icons (SHCNE_ASSOCCHANGED), so the change shows without a restart.</summary>
    private static void Refresh()
    {
        try
        {
            SHChangeNotify(0x08000000, 0x0000, IntPtr.Zero, IntPtr.Zero);
        }
        catch (Exception e) when (e is DllNotFoundException or EntryPointNotFoundException)
        {
        }
    }
}
