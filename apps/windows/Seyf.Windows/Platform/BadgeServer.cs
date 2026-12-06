using System.Collections.Concurrent;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Security.AccessControl;
using System.Security.Principal;
using Microsoft.Win32;
using Seyf.Core.Volume;

namespace Seyf.Windows.Platform;

/// <summary>
/// Answers SeyfBadges.dll (the File Explorer overlay handlers) while the drive is mounted: "what badge does S:\a\b.pdf
/// get?". Answers come from memory only (<see cref="SeyfVolume.Peek"/>), never the network, so Explorer is never slowed
/// down. Items Explorer asked about are re-checked every second and Explorer is told when one changes
/// (SHCNE_UPDATEITEM), so badges follow uploads, saves and failures live. No path is ever logged (invariant 7).
/// </summary>
/// <remarks>
/// The DLL finds this server through <c>HKCU\Software\Seyf\Badges</c> (Drive, Pipe), written on start and removed on
/// stop and by <see cref="RemoveStale"/> after a crash; without it the DLL shows no badges at all.
/// The pipe is reachable by the signed-in user only.
/// </remarks>
[SupportedOSPlatform("windows")]
internal sealed class BadgeServer : IDisposable
{
    internal const string Key = @"Software\Seyf\Badges";
    private const int Listeners = 16; // Explorer asks from several threads at once; the DLL retries when all are busy
    private const int MaxWatched = 4096;

    private readonly SeyfVolume _volume;
    private readonly string _letter; // "S"
    private readonly Func<Node, bool> _saveFailed;
    private readonly string _pipe = $"Seyf.Badges.{Environment.ProcessId}";
    private readonly CancellationTokenSource _stop = new();
    private readonly ConcurrentDictionary<string, BadgeState> _watched = new(StringComparer.OrdinalIgnoreCase);
    private readonly Timer _timer;
    private int _ticking;
    private List<string>? _again; // refreshed once more at _againAt
    private DateTime _againAt;
    private int _syncingAnswers; // how often Explorer was told "syncing": a count only, for troubleshooting
    private readonly PipeSecurity _security = CurrentUserOnly();

    public BadgeServer(SeyfVolume volume, string driveLetter, Func<Node, bool> saveFailed)
    {
        _volume = volume;
        _letter = driveLetter[..1].ToUpperInvariant();
        _saveFailed = saveFailed;
        for (var i = 0; i < Listeners; i++) _ = Task.Run(Listen);
        _timer = new Timer(_ => Tick(), null, TimeSpan.FromSeconds(1), TimeSpan.FromSeconds(1));
        try
        {
            using var k = Registry.CurrentUser.CreateSubKey(Key);
            k.SetValue("Drive", _letter);
            k.SetValue("Pipe", @"\\.\pipe\" + _pipe);
        }
        catch (Exception e) when (e is UnauthorizedAccessException or IOException or System.Security.SecurityException)
        {
            // no badges, the drive still works
        }
    }

    /// <summary>The badge for a full path ("S:\a\b.pdf"). <paramref name="busy"/> is computed once per batch.</summary>
    internal BadgeState StateOf(string fullPath, List<(string Path, BadgeState State)>? busy = null)
    {
        if (fullPath.Length < 4 || !fullPath.StartsWith(_letter + ":\\", StringComparison.OrdinalIgnoreCase)) return BadgeState.None;
        var rel = fullPath[2..].TrimEnd('\\');
        if (rel.Length == 0) return BadgeState.None; // the drive itself
        var n = _volume.Peek(rel);
        if (n is null) return BadgeState.None;
        return n.IsDir ? Badges.OfFolder(rel, busy ?? Busy()) : Badges.Of(n, _saveFailed(n));
    }

    private List<(string Path, BadgeState State)> Busy() =>
        _volume.BusyPaths().Select(b => (b.Path, Badges.Of(b.Node, _saveFailed(b.Node)))).ToList();

    private async Task Listen()
    {
        var ct = _stop.Token;
        while (!ct.IsCancellationRequested)
        {
            try
            {
                await using var server = Create();
                await server.WaitForConnectionAsync(ct);
                using var deadline = CancellationTokenSource.CreateLinkedTokenSource(ct);
                deadline.CancelAfter(TimeSpan.FromSeconds(1));
                var head = new byte[2];
                await server.ReadExactlyAsync(head, deadline.Token);
                var chars = head[0] | head[1] << 8;
                if (chars is 0 or > 1024) continue;
                var body = new byte[chars * 2];
                await server.ReadExactlyAsync(body, deadline.Token);
                var path = System.Text.Encoding.Unicode.GetString(body);
                if (path == "?syncing") // troubleshooting (docs/windows-client.md): how many "syncing" answers so far, 255 max
                {
                    server.WriteByte((byte)Math.Min(255, Volatile.Read(ref _syncingAnswers)));
                    server.Flush();
                    continue;
                }
                var state = StateOf(path);
                if (state == BadgeState.Syncing) Interlocked.Increment(ref _syncingAnswers);
                if (state != BadgeState.None || _watched.ContainsKey(path)) Watch(path, state);
                server.WriteByte((byte)state);
                server.Flush();
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested)
            {
                return;
            }
            catch (Exception e) when (e is IOException or OperationCanceledException or ObjectDisposedException or UnauthorizedAccessException)
            {
                // a client that went away or a slow one: next connection
                if (e is UnauthorizedAccessException) await Task.Delay(1000, CancellationToken.None); // pipe name taken
            }
        }
    }

    private static PipeSecurity CurrentUserOnly()
    {
        var security = new PipeSecurity();
        security.AddAccessRule(new PipeAccessRule(WindowsIdentity.GetCurrent().User!, PipeAccessRights.ReadWrite | PipeAccessRights.CreateNewInstance, AccessControlType.Allow));
        return security;
    }

    private NamedPipeServerStream Create() =>
        NamedPipeServerStreamAcl.Create(_pipe, PipeDirection.InOut, Listeners, PipeTransmissionMode.Byte,
            PipeOptions.Asynchronous, 0, 0, _security);

    private void Watch(string path, BadgeState state)
    {
        if (_watched.Count >= MaxWatched) _watched.Clear();
        _watched[path] = state;
    }

    /// <summary>
    /// Re-checks the items Explorer showed and tells Explorer about every one whose badge changed. Files being saved, or
    /// whose save failed, are announced even if Explorer never asked about them (a new file being copied in, or a question
    /// that didn't get through), so their arrows or red X show without waiting for the copy to end.
    /// </summary>
    private void Tick()
    {
        if (Interlocked.Exchange(ref _ticking, 1) == 1) return;
        var changed = new List<string>();
        try
        {
            var busy = Busy();
            foreach (var (rel, state) in busy)
            {
                var path = _letter + ":" + rel;
                if (_watched.TryGetValue(path, out var known) && known == state) continue;
                Watch(path, state);
                changed.Add(path);
            }
            foreach (var (path, old) in _watched)
            {
                if (_stop.IsCancellationRequested) return;
                var now = StateOf(path, busy);
                if (now == old) continue;
                _watched[path] = now;
                changed.Add(path);
            }
            if (_stop.IsCancellationRequested) return;
            if (_again is not null && DateTime.UtcNow >= _againAt)
            {
                changed.AddRange(_again);
                _again = null;
            }
            else if (changed.Count > 0)
            {
                // Explorer may draw a badge it has not shown since it started as blank on the first redraw: ask once more.
                (_again ??= []).AddRange(changed);
                _againAt = DateTime.UtcNow.AddSeconds(2);
            }
            if (changed.Count > 0) Refresh(changed);
        }
        catch (Exception e) when (e is not OutOfMemoryException)
        {
            // locked mid-tick, or a listing changed under us: the next tick tries again
        }
        finally
        {
            Volatile.Write(ref _ticking, 0);
        }
    }

    /// <summary>
    /// Tells Explorer the items changed (SHCNE_UPDATEITEM), and their folders too (SHCNE_UPDATEDIR, what F5 does): a
    /// folder view re-asks the badge of every item then, the same way as when the folder is opened, which is the case
    /// that draws every badge reliably.
    /// </summary>
    private static void Refresh(List<string> paths)
    {
        var folders = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var path in paths.Distinct(StringComparer.OrdinalIgnoreCase))
        {
            Shell.UpdateItem(path);
            var cut = path.TrimEnd('\\').LastIndexOf('\\');
            if (cut >= 2) folders.Add(path[..(cut == 2 ? 3 : cut)]); // "S:\" for an item at the top
        }
        foreach (var f in folders) Shell.UpdateDir(f);
    }

    public void Dispose()
    {
        _stop.Cancel();
        _timer.Dispose();
        // A tick already running may still be telling Explorer about items: let it finish before the drive goes.
        SpinWait.SpinUntil(() => Volatile.Read(ref _ticking) == 0, TimeSpan.FromSeconds(2));
        Unpublish(_letter);
        _watched.Clear();
    }

    private static void Unpublish(string? onlyLetter)
    {
        try
        {
            using var k = Registry.CurrentUser.OpenSubKey(Key, writable: true);
            if (k is null) return;
            if (onlyLetter is not null && !string.Equals(k.GetValue("Drive") as string, onlyLetter, StringComparison.OrdinalIgnoreCase)) return;
            k.DeleteValue("Drive", false);
            k.DeleteValue("Pipe", false);
        }
        catch (Exception e) when (e is UnauthorizedAccessException or IOException or System.Security.SecurityException)
        {
        }
    }

    /// <summary>At start: a crashed Seyf left its drive letter published; drop it unless that drive is mounted now.</summary>
    public static void RemoveStale()
    {
        try
        {
            using var k = Registry.CurrentUser.OpenSubKey(Key);
            if (k?.GetValue("Drive") is not string letter) return;
            var mounted = DriveInfo.GetDrives().Any(d => string.Equals(d.Name[..1], letter, StringComparison.OrdinalIgnoreCase));
            if (!mounted) Unpublish(letter);
        }
        catch (Exception e) when (e is UnauthorizedAccessException or IOException or System.Security.SecurityException)
        {
        }
    }

    private static class Shell
    {
        [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
        private static extern void SHChangeNotify(int eventId, uint flags, string item1, IntPtr item2);

        /// <summary>SHCNE_UPDATEITEM with SHCNF_PATHW | SHCNF_FLUSHNOWAIT: Explorer asks the overlay handlers again.</summary>
        public static void UpdateItem(string path) => Send(0x00002000, path);

        /// <summary>SHCNE_UPDATEDIR: the folder's views list it again and re-ask every badge.</summary>
        public static void UpdateDir(string path) => Send(0x00001000, path);

        private static void Send(int eventId, string path)
        {
            try
            {
                SHChangeNotify(eventId, 0x0005 | 0x3000, path, IntPtr.Zero);
            }
            catch (Exception e) when (e is DllNotFoundException or EntryPointNotFoundException)
            {
            }
        }
    }
}
