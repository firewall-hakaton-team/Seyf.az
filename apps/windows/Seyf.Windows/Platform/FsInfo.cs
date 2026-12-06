using System.Collections.Concurrent;
using Seyf.Core.Volume;

namespace Seyf.Windows.Platform;

/// <summary>
/// Pure helpers for the drive's file information (OS-independent, so they are tested on any platform).
/// </summary>
internal static class FsInfo
{
    private static readonly long Epoch = new DateTime(1601, 1, 1, 0, 0, 0, DateTimeKind.Utc).Ticks;

    /// <summary>
    /// A time as FILETIME (UTC). Times Windows can't represent (before 1601, e.g. an unset <c>default</c>) become 0,
    /// "no time", instead of throwing: one bad date must never make a folder or the whole drive unreadable.
    /// </summary>
    public static ulong FileTime(DateTimeOffset t)
    {
        var ticks = t.UtcTicks;
        return ticks <= Epoch ? 0 : (ulong)(ticks - Epoch);
    }
}

/// <summary>
/// A stable, unique file id (FileInfo.IndexNumber) per node id for this mount. Explorer and its icon and thumbnail
/// caches key items by file id; giving every item the same id (0) makes them collide.
/// </summary>
internal sealed class FileIds
{
    private readonly ConcurrentDictionary<string, ulong> _ids = new(StringComparer.Ordinal);
    private long _next = 1;

    public ulong Of(Node n) => n.IsRoot ? 1 : _ids.GetOrAdd(n.Id, _ => (ulong)Interlocked.Increment(ref _next));
}
