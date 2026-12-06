using Seyf.Core.Volume;

namespace Seyf.Windows.Platform;

/// <summary>
/// The status badge an item on the Seyf drive shows in File Explorer. The same states and colours as the web app's
/// badges (skin.css <c>.badge.ok / .info / .warn / .danger</c>); see docs/windows-client.md, "Status badges".
/// The numeric values are the wire protocol with SeyfBadges.dll: keep them in step with seyf_badges.c.
/// </summary>
public enum BadgeState : byte
{
    /// <summary>Not on the Seyf drive, not listed yet, or Seyf is locked: no badge.</summary>
    None = 0,
    /// <summary>Encrypted and stored on the server (web: "Uploaded", tone ok: lime disc, ink tick).</summary>
    Stored = 1,
    /// <summary>Changes on this PC not stored yet: being written, encrypted or uploaded (web: "Uploading", tone info).</summary>
    Syncing = 2,
    /// <summary>Stored but not usable: upload never completed, or the key doesn't open it (web: "Incomplete" /
    /// "Can't be opened", tone warn: amber).</summary>
    Attention = 3,
    /// <summary>Saving the latest changes failed; they are only on this PC (web: "Failed", tone danger: red).</summary>
    Failed = 4,
}

/// <summary>Node state → badge. Pure, so it is tested on any OS.</summary>
public static class Badges
{
    /// <param name="n">The node, or null when it isn't in the listings in memory.</param>
    /// <param name="saveFailed">The drive's last save of this file failed and it still has unsaved changes.</param>
    public static BadgeState Of(Node? n, bool saveFailed = false)
    {
        if (n is null) return BadgeState.None;
        if (n.IsDir) return BadgeState.Stored;
        if (saveFailed && (n.Dirty || n.Pending)) return BadgeState.Failed;
        if (n.Dirty || n.Pending) return BadgeState.Syncing;
        if (!n.Readable || !n.Finished) return BadgeState.Attention;
        return BadgeState.Stored;
    }

    /// <summary>
    /// A folder: red if a file below it failed to save, syncing if one is being saved, otherwise stored. (Incomplete or
    /// unreadable files below don't colour the folder: they are not something happening now.)
    /// </summary>
    public static BadgeState OfFolder(string folderPath, IEnumerable<(string Path, BadgeState State)> busy)
    {
        var prefix = folderPath.TrimEnd('\\') + "\\";
        var worst = BadgeState.Stored;
        foreach (var (path, state) in busy)
        {
            if (!path.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) continue;
            if (state == BadgeState.Failed) return BadgeState.Failed;
            if (state == BadgeState.Syncing) worst = BadgeState.Syncing;
        }
        return worst;
    }
}
