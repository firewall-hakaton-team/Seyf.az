using Seyf.Core.Api;

namespace Seyf.Windows.Services;

/// <summary>
/// Demo-only switches for the in-memory server, so every Explorer badge can be shown on purpose without a real server.
/// Set from <c>--demo-slow-upload</c>, <c>--demo-fail-uploads</c> and <c>--demo-attention</c>, and from the demo section
/// in Settings. Only <see cref="DemoBackend"/> reads them: they never exist in a signed-in (non-demo) session.
/// </summary>
internal sealed class DemoOptions
{
    /// <summary>Wait this long for every uploaded 4 MiB chunk (zero: as fast as memory). Shows the syncing badge.</summary>
    public TimeSpan UploadDelay { get; set; }
    /// <summary>Refuse every upload as if the server were unreachable. Shows the failed badge.</summary>
    public bool FailUploads { get; set; }
    /// <summary>Seed a "Needs attention" folder: an interrupted upload and a file whose key doesn't open. Shows the
    /// attention badge. Only read when the demo drive is first filled.</summary>
    public bool Attention { get; init; }

    public static readonly TimeSpan SlowDefault = TimeSpan.FromSeconds(3);

    /// <summary>Reads the demo flags; ignored entirely when not in demo mode.</summary>
    public static DemoOptions FromArgs(IReadOnlyList<string> args)
    {
        var o = new DemoOptions { Attention = args.Contains("--demo-attention") };
        o.FailUploads = args.Contains("--demo-fail-uploads");
        foreach (var a in args)
        {
            if (a == "--demo-slow-upload") o.UploadDelay = SlowDefault;
            else if (a.StartsWith("--demo-slow-upload=", StringComparison.Ordinal)
                     && double.TryParse(a["--demo-slow-upload=".Length..], System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out var s)
                     && s is >= 0 and <= 120)
                o.UploadDelay = TimeSpan.FromSeconds(s);
        }
        return o;
    }
}

/// <summary>The demo's in-memory server, with <see cref="DemoOptions"/> applied to uploads. Everything else passes through.</summary>
internal sealed class DemoStorage(IStorageApi inner, DemoOptions options) : IStorageApi
{
    public Task<StorageListResponse> ListAsync(string? dirId, CancellationToken ct = default) => inner.ListAsync(dirId, ct);
    public Task<AppFile> MetadataAsync(string id, CancellationToken ct = default) => inner.MetadataAsync(id, ct);

    public Task<AppFile> CreateAsync(CreateStorageRequest req, CancellationToken ct = default)
    {
        if (options.FailUploads && req.Mime != Seyf.Core.Crypto.DriveCrypto.DirMime) throw Unreachable();
        return inner.CreateAsync(req, ct);
    }

    public async Task<AppFile> UploadChunkAsync(string id, int chunk, byte[] cipher, CancellationToken ct = default)
    {
        if (options.UploadDelay > TimeSpan.Zero) await Task.Delay(options.UploadDelay, ct);
        if (options.FailUploads) throw Unreachable();
        return await inner.UploadChunkAsync(id, chunk, cipher, ct);
    }

    public Task<byte[]> DownloadChunkAsync(string id, int chunk, CancellationToken ct = default) => inner.DownloadChunkAsync(id, chunk, ct);
    public Task<AppFile> RenameAsync(string id, RenameStorageRequest req, CancellationToken ct = default) => inner.RenameAsync(id, req, ct);
    public Task<int> MoveAsync(string[] ids, string? targetDirId, CancellationToken ct = default) => inner.MoveAsync(ids, targetDirId, ct);
    public Task<int> DeleteAsync(string id, CancellationToken ct = default) => inner.DeleteAsync(id, ct);
    public Task<StorageStatsResponse> StatsAsync(CancellationToken ct = default) => inner.StatsAsync(ct);

    /// <summary>The same error a real client gets when the network is down (status 0, "NETWORK").</summary>
    private static SeyfApiException Unreachable() => new(0, "NETWORK", "demo: uploads are switched to fail");
}
