using Seyf.Core.Crypto;
using Seyf.Core.Volume;
using Seyf.Windows.Platform;
using Seyf.Windows.Services;
using Xunit;

namespace Seyf.Windows.Tests;

/// <summary>Node state → File Explorer badge, and the memory-only lookups the badge server uses.</summary>
public sealed class BadgeTests
{
    private static Node File(bool readable = true, bool finished = true, bool dirty = false, bool pending = false) => new()
    {
        Id = Guid.NewGuid().ToString(), ParentId = null, Name = "f.pdf", IsDir = false,
        Key = readable ? new byte[32] : null, Finished = finished, Dirty = dirty, Pending = pending,
    };

    [Fact]
    public void Not_listed_has_no_badge() => Assert.Equal(BadgeState.None, Badges.Of(null));

    [Fact]
    public void Stored_file_gets_the_tick() => Assert.Equal(BadgeState.Stored, Badges.Of(File()));

    [Fact]
    public void Folder_gets_the_tick() =>
        Assert.Equal(BadgeState.Stored, Badges.Of(new Node { Id = "d", ParentId = null, Name = "d", IsDir = true }));

    [Theory]
    [InlineData(true, false)]  // being written in Explorer, not saved yet
    [InlineData(false, true)]  // created here, first upload not done
    [InlineData(true, true)]
    public void Unsaved_changes_are_syncing(bool dirty, bool pending) =>
        Assert.Equal(BadgeState.Syncing, Badges.Of(File(dirty: dirty, pending: pending)));

    [Fact]
    public void A_failed_save_with_changes_still_here_is_red() =>
        Assert.Equal(BadgeState.Failed, Badges.Of(File(dirty: true), saveFailed: true));

    [Fact]
    public void A_failed_save_that_was_saved_since_is_the_tick() =>
        Assert.Equal(BadgeState.Stored, Badges.Of(File(), saveFailed: true));

    [Fact]
    public void Unreadable_is_attention() => Assert.Equal(BadgeState.Attention, Badges.Of(File(readable: false)));

    [Fact]
    public void Incomplete_upload_is_attention() => Assert.Equal(BadgeState.Attention, Badges.Of(File(finished: false)));

    [Fact]
    public void Folder_takes_the_worst_state_below_it()
    {
        (string, BadgeState)[] busy = [("\\Projects\\a.txt", BadgeState.Syncing), ("\\Projects\\Deep\\b.txt", BadgeState.Failed), ("\\Other\\c.txt", BadgeState.Syncing)];
        Assert.Equal(BadgeState.Failed, Badges.OfFolder("\\Projects", busy));
        Assert.Equal(BadgeState.Failed, Badges.OfFolder("\\Projects\\Deep", busy));
        Assert.Equal(BadgeState.Syncing, Badges.OfFolder("\\Other", busy));
        Assert.Equal(BadgeState.Stored, Badges.OfFolder("\\Design", busy));
        Assert.Equal(BadgeState.Stored, Badges.OfFolder("\\Proj", busy)); // a prefix of a name is not a parent
        Assert.Equal(BadgeState.Failed, Badges.OfFolder("\\", busy));
    }

    [Fact]
    public void Wire_values_match_the_dll() // seyf_badges.c: 0 none, 1 stored, 2 syncing, 3 attention, 4 failed
    {
        Assert.Equal(0, (byte)BadgeState.None);
        Assert.Equal(1, (byte)BadgeState.Stored);
        Assert.Equal(2, (byte)BadgeState.Syncing);
        Assert.Equal(3, (byte)BadgeState.Attention);
        Assert.Equal(4, (byte)BadgeState.Failed);
    }

    [Fact]
    public async Task Peek_and_busy_paths_use_memory_only_and_follow_a_new_file()
    {
        Sodium.Init();
        var backend = new DemoBackend();
        await backend.SeedAsync();
        var dir = Path.Combine(Path.GetTempPath(), "seyf-test-" + Guid.NewGuid().ToString("N")[..8]);
        var s = new Session(new AppConfig(), new DemoPlatform(), backend, Path.Combine(dir, "keys.bin"));
        try
        {
            await s.SignInAsync(_ => { }, default);
            s.AcceptKeys(await s.KeysFromRecoveryCodeAsync(backend.Hints!.RecoveryCode, default));
            var v = s.Volume!;
            Assert.Null(v.Peek("\\Projects")); // root never listed: no network call to find out
            await v.ChildrenAsync(v.Root);
            var projects = v.Peek("\\projects"); // case-insensitive, like Explorer
            Assert.NotNull(projects);
            Assert.Null(v.Peek("\\Projects\\anything")); // Projects not listed yet

            var h = await v.CreateAsync("\\Board minutes.pdf", isDir: false);
            Assert.Contains(v.BusyPaths(), b => b.Path == "\\Board minutes.pdf");
            Assert.Equal(BadgeState.Syncing, Badges.Of(v.Peek("\\Board minutes.pdf")));
            await v.WriteAsync(h, 0, new byte[] { 1, 2, 3 });
            await v.CloseAsync(h);
            Assert.DoesNotContain(v.BusyPaths(), b => b.Path == "\\Board minutes.pdf");
            Assert.Equal(BadgeState.Stored, Badges.Of(v.Peek("\\Board minutes.pdf")));
        }
        finally
        {
            await s.LockAsync(force: true);
            if (Directory.Exists(dir)) Directory.Delete(dir, true);
        }
    }
}
