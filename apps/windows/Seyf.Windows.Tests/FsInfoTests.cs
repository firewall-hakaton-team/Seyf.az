using Seyf.Core.Volume;
using Seyf.Windows.Platform;
using Xunit;

namespace Seyf.Windows.Tests;

/// <summary>The drive's file information must never throw: one bad date made the whole S: root unreadable.</summary>
public sealed class FsInfoTests
{
    [Fact]
    public void Times_before_1601_are_no_time_instead_of_an_error()
    {
        Assert.Equal(0UL, FsInfo.FileTime(default));
        Assert.Equal(0UL, FsInfo.FileTime(DateTimeOffset.MinValue));
        Assert.Equal(0UL, FsInfo.FileTime(new DateTimeOffset(1601, 1, 1, 0, 0, 0, TimeSpan.Zero)));
    }

    [Fact]
    public void Real_times_match_Windows_FILETIME()
    {
        var t = new DateTimeOffset(2026, 12, 6, 10, 30, 0, TimeSpan.FromHours(4));
        Assert.Equal((ulong)t.ToFileTime(), FsInfo.FileTime(t));
        Assert.Equal((ulong)DateTimeOffset.MaxValue.ToFileTime(), FsInfo.FileTime(DateTimeOffset.MaxValue));
    }

    [Fact]
    public async Task The_volume_root_has_a_representable_time()
    {
        Seyf.Core.Crypto.Sodium.Init();
        var backend = new Seyf.Windows.Services.DemoBackend();
        await backend.SeedAsync();
        var dir = Path.Combine(Path.GetTempPath(), "seyf-test-" + Guid.NewGuid().ToString("N")[..8]);
        var s = new Seyf.Windows.Services.Session(new Seyf.Windows.Services.AppConfig(), new DemoPlatform(), backend, Path.Combine(dir, "keys.bin"));
        try
        {
            await s.SignInAsync(_ => { }, default);
            s.AcceptKeys(await s.KeysFromRecoveryCodeAsync(backend.Hints!.RecoveryCode, default));
            var root = s.Volume!.Root;
            Assert.True(root.Modified.Year >= 2000);
            Assert.True(root.Created.Year >= 2000);
            Assert.NotEqual(0UL, FsInfo.FileTime(root.Modified));
        }
        finally
        {
            await s.LockAsync(force: true);
            if (Directory.Exists(dir)) Directory.Delete(dir, true);
        }
    }

    [Fact]
    public void File_ids_are_unique_stable_and_never_zero()
    {
        var ids = new FileIds();
        Node N(string id) => new() { Id = id, ParentId = null, Name = id, IsDir = false };
        var root = new Node { Id = "", ParentId = null, Name = "", IsDir = true };
        var a = ids.Of(N("a"));
        var b = ids.Of(N("b"));
        Assert.NotEqual(0UL, ids.Of(root));
        Assert.NotEqual(a, b);
        Assert.NotEqual(ids.Of(root), a);
        Assert.Equal(a, ids.Of(N("a")));
    }
}
