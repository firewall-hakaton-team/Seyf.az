using Seyf.Core.Crypto;
using Seyf.Core.Volume;
using Seyf.Windows.Platform;
using Seyf.Windows.Services;
using Xunit;

namespace Seyf.Windows.Tests;

/// <summary>The demo switches that make each Explorer badge show on purpose.</summary>
public sealed class DemoTests
{
    [Fact]
    public void Flags_are_read_from_the_command_line()
    {
        var none = DemoOptions.FromArgs(["--demo"]);
        Assert.Equal(TimeSpan.Zero, none.UploadDelay);
        Assert.False(none.FailUploads);
        Assert.False(none.Attention);

        var all = DemoOptions.FromArgs(["--demo", "--demo-slow-upload", "--demo-fail-uploads", "--demo-attention"]);
        Assert.Equal(DemoOptions.SlowDefault, all.UploadDelay);
        Assert.True(all.FailUploads);
        Assert.True(all.Attention);

        Assert.Equal(TimeSpan.FromSeconds(10), DemoOptions.FromArgs(["--demo-slow-upload=10"]).UploadDelay);
        Assert.Equal(TimeSpan.FromSeconds(0.5), DemoOptions.FromArgs(["--demo-slow-upload=0.5"]).UploadDelay);
        Assert.Equal(TimeSpan.Zero, DemoOptions.FromArgs(["--demo-slow-upload=999"]).UploadDelay); // out of range: ignored
        Assert.Equal(TimeSpan.Zero, DemoOptions.FromArgs(["--demo-slow-upload=x"]).UploadDelay);
    }

    private static async Task<T> WithVolume<T>(DemoOptions options, Func<DemoBackend, SeyfVolume, Task<T>> body)
    {
        Sodium.Init();
        var backend = new DemoBackend(options);
        await backend.SeedAsync();
        var dir = Path.Combine(Path.GetTempPath(), "seyf-test-" + Guid.NewGuid().ToString("N")[..8]);
        var s = new Session(new AppConfig(), new DemoPlatform(), backend, Path.Combine(dir, "keys.bin"));
        try
        {
            await s.SignInAsync(_ => { }, default);
            s.AcceptKeys(await s.KeysFromRecoveryCodeAsync(backend.Hints!.RecoveryCode, default));
            return await body(backend, s.Volume!);
        }
        finally
        {
            await s.LockAsync(force: true);
            if (Directory.Exists(dir)) Directory.Delete(dir, true);
        }
    }

    [Fact]
    public Task Slow_uploads_show_syncing_until_stored() => WithVolume(new DemoOptions { UploadDelay = TimeSpan.FromMilliseconds(300) }, async (_, v) =>
    {
        var h = await v.CreateAsync("\\Slow.bin", isDir: false);
        await v.WriteAsync(h, 0, new byte[] { 1, 2, 3 });
        var closing = v.CloseAsync(h); // runs until the delayed chunk upload
        Assert.Equal(BadgeState.Syncing, Badges.Of(v.Peek("\\Slow.bin")));
        await closing;
        Assert.Equal(BadgeState.Stored, Badges.Of(v.Peek("\\Slow.bin")));
        return 0;
    });

    [Fact]
    public Task Failed_uploads_keep_the_changes_and_show_failed_until_a_retry() => WithVolume(new DemoOptions { FailUploads = true }, async (backend, v) =>
    {
        var h = await v.CreateAsync("\\Offline.txt", isDir: false);
        await v.WriteAsync(h, 0, new byte[] { 1, 2, 3 });
        await Assert.ThrowsAsync<FsException>(() => v.CloseAsync(h));
        var n = v.Peek("\\Offline.txt")!;
        Assert.True(n.Dirty && n.Pending);
        Assert.Equal(BadgeState.Failed, Badges.Of(n, saveFailed: true));
        Assert.Contains(v.BusyPaths(), b => b.Path == "\\Offline.txt");

        backend.Options.FailUploads = false; // the Settings switch
        var again = v.Open(n);
        await v.FlushAsync(again);
        await v.CloseAsync(again);
        Assert.Equal(BadgeState.Stored, Badges.Of(v.Peek("\\Offline.txt")));
        return 0;
    });

#pragma warning disable CA1416 // SeyfFileSystem is Windows-only, but these calls don't touch WinFsp or Windows APIs
    [Fact]
    public Task Lock_flush_retries_closed_files_whose_save_failed() => WithVolume(new DemoOptions { FailUploads = true }, (backend, v) =>
    {
        var fs = new SeyfFileSystem(v, () => { }, _ => { });
        fs.Create("\\Unsaved.txt", 0, 0, 0, null!, 0, out var node, out var desc, out _, out _);
        v.WriteAsync((FileHandle)desc, 0, new byte[] { 1, 2, 3 }).GetAwaiter().GetResult();
        fs.Cleanup(node, desc, "\\Unsaved.txt", 0); // the copy ends: the save fails
        fs.Close(node, desc);
        Assert.Equal(1, fs.FailedSaves);
        Assert.False(fs.FlushAll(default)); // Lock must hear about it (it asks before losing the changes)
        Assert.Equal(1, fs.FailedSaves);

        backend.Options.FailUploads = false;
        Assert.True(fs.FlushAll(default)); // and saves it once the server takes it
        Assert.Equal(0, fs.FailedSaves);
        Assert.Equal(BadgeState.Stored, Badges.Of(v.Peek("\\Unsaved.txt")));
        return Task.FromResult(0);
    });
#pragma warning restore CA1416

    [Fact]
    public Task Attention_seed_has_an_incomplete_and_an_unreadable_file() => WithVolume(new DemoOptions { Attention = true }, async (_, v) =>
    {
        var kids = await v.ChildrenAsync(await v.RequireAsync("\\Needs attention"));
        Assert.Equal(2, kids.Count);
        Assert.All(kids, k => Assert.Equal(BadgeState.Attention, Badges.Of(k)));
        Assert.Contains(kids, k => k.Name == "Interrupted upload.mov" && !k.Finished);
        Assert.Contains(kids, k => !k.Readable);
        Assert.Equal(BadgeState.Stored, Badges.Of(await v.RequireAsync("\\Notes.md")));
        return 0;
    });

    [Fact]
    public async Task Without_flags_the_demo_has_no_attention_folder()
    {
        await WithVolume(new DemoOptions(), async (_, v) =>
        {
            Assert.Null(await v.ResolveAsync("\\Needs attention"));
            return 0;
        });
    }
}
