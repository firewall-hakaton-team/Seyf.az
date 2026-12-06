using Seyf.Core.Auth;
using Seyf.Core.Crypto;
using Seyf.Core.Volume;
using Seyf.Windows.Platform;
using Seyf.Windows.Services;
using Seyf.Windows.ViewModels;
using Xunit;

namespace Seyf.Windows.Tests;

/// <summary>Lock, transfer leases and sign-in state on the offline demo backend.</summary>
public sealed class SessionTests : IAsyncLifetime
{
    private readonly string _dir = Path.Combine(Path.GetTempPath(), "seyf-test-" + Guid.NewGuid().ToString("N")[..8]);
    private DemoBackend _backend = null!;
    private Session _s = null!;
    private readonly FakePlatform _platform = new();

    public async Task InitializeAsync()
    {
        Sodium.Init();
        _backend = new DemoBackend();
        await _backend.SeedAsync();
        _s = new Session(new AppConfig(), _platform, _backend, Path.Combine(_dir, "keys.bin"));
    }

    public Task DisposeAsync()
    {
        if (Directory.Exists(_dir)) Directory.Delete(_dir, true);
        return Task.CompletedTask;
    }

    private async Task UnlockFirstTimeAsync()
    {
        await _s.SignInAsync(_ => { }, default);
        var keys = await _s.KeysFromRecoveryCodeAsync(_backend.Hints!.RecoveryCode, default);
        _s.AcceptKeys(keys);
    }

    [Fact]
    public async Task Failed_saves_are_counted_while_mounted_only()
    {
        await UnlockFirstTimeAsync();
        Assert.Equal(0, _s.FailedSaves);
        await _s.MountAsync();
        _platform.Drive.FailedSaves = 2;
        Assert.Equal(2, _s.FailedSaves);
        await _s.LockAsync(force: true);
        Assert.Equal(0, _s.FailedSaves);
    }

    [Fact]
    public async Task States_follow_sign_in_setup_and_lock()
    {
        Assert.Equal(SessionState.SignedOut, _s.State);
        await _s.SignInAsync(_ => { }, default);
        Assert.Equal(SessionState.NeedsKeys, _s.State);
        _s.AcceptKeys(await _s.KeysFromRecoveryCodeAsync(_backend.Hints!.RecoveryCode, default));
        Assert.Equal(SessionState.Unlocked, _s.State);
        Assert.True(await _s.LockAsync(force: false));
        Assert.Equal(SessionState.Locked, _s.State);
        await _s.UnlockAsync(default);
        Assert.Equal(SessionState.Unlocked, _s.State);
    }

    [Fact]
    public async Task Lock_refuses_while_a_transfer_runs()
    {
        await UnlockFirstTimeAsync();
        using (var t = _s.BeginTransfer(default))
        {
            Assert.Equal(1, _s.ActiveTransfers);
            Assert.False(await _s.LockAsync(force: false));
            Assert.Equal(SessionState.Unlocked, _s.State);
            Assert.False(t.Token.IsCancellationRequested);
        }
        Assert.Equal(0, _s.ActiveTransfers);
        Assert.True(await _s.LockAsync(force: false));
    }

    [Fact]
    public async Task Forced_lock_cancels_the_transfer_and_waits_for_it_before_wiping()
    {
        await UnlockFirstTimeAsync();
        var t = _s.BeginTransfer(default);
        var v = t.Volume;
        var stillUsable = false;
        var worker = Task.Run(async () =>
        {
            try { await Task.Delay(Timeout.Infinite, t.Token); }
            catch (OperationCanceledException) { }
            // Cancelled but not yet released: the volume must not have been wiped under us.
            await Task.Delay(200);
            stillUsable = (await v.ChildrenAsync(v.Root)).Count > 0;
            t.Dispose();
        });
        Assert.True(await _s.LockAsync(force: true));
        await worker;
        Assert.True(stillUsable);
        Assert.Equal(SessionState.Locked, _s.State);
        await Assert.ThrowsAsync<ObjectDisposedException>(() => v.ChildrenAsync(v.Root));
    }

    [Fact]
    public async Task No_transfer_starts_after_lock()
    {
        await UnlockFirstTimeAsync();
        Assert.True(await _s.LockAsync(force: false));
        Assert.Throws<InvalidOperationException>(() => _s.BeginTransfer(default));
    }

    [Fact]
    public async Task Transfers_after_relock_get_a_fresh_token()
    {
        await UnlockFirstTimeAsync();
        Assert.True(await _s.LockAsync(force: true));
        await _s.UnlockAsync(default);
        using var t = _s.BeginTransfer(default);
        Assert.False(t.Token.IsCancellationRequested);
    }

    [Fact]
    public async Task Disposing_a_lease_twice_counts_once()
    {
        await UnlockFirstTimeAsync();
        var a = _s.BeginTransfer(default);
        using var b = _s.BeginTransfer(default);
        a.Dispose();
        a.Dispose();
        Assert.Equal(1, _s.ActiveTransfers);
    }

    [Fact]
    public async Task Expired_sign_in_locks_but_keeps_this_PCs_keys()
    {
        await UnlockFirstTimeAsync();
        await _s.SignInExpiredAsync();
        Assert.Equal(SessionState.SignedOut, _s.State);
        await _s.SignInAsync(_ => { }, default);
        Assert.Equal(SessionState.Locked, _s.State);
    }

    [Fact]
    public async Task Sign_out_forgets_this_PCs_keys()
    {
        await UnlockFirstTimeAsync();
        await _s.SignOutAsync(default);
        Assert.Equal(SessionState.SignedOut, _s.State);
        await _s.SignInAsync(_ => { }, default);
        Assert.Equal(SessionState.NeedsKeys, _s.State);
    }

    [Fact]
    public async Task Wrong_recovery_code_is_refused()
    {
        await _s.SignInAsync(_ => { }, default);
        await Assert.ThrowsAnyAsync<Exception>(() => _s.KeysFromRecoveryCodeAsync("AAAA-BBBB-CCCC-DDDD", default));
        Assert.Equal(SessionState.NeedsKeys, _s.State);
    }
    [Fact]
    public async Task A_refused_lock_changes_nothing()
    {
        await UnlockFirstTimeAsync();
        _platform.Drive.Saves = false; // a drive file can't be saved (offline)
        await _s.MountAsync();
        Assert.False(await _s.LockAsync(force: false));
        Assert.Equal(SessionState.Unlocked, _s.State);
        Assert.True(_s.IsMounted);
        using var t = _s.BeginTransfer(default);
        Assert.False(t.Token.IsCancellationRequested); // later transfers still run
    }

    [Fact]
    public async Task Forced_lock_wipes_even_when_the_drive_throws()
    {
        await UnlockFirstTimeAsync();
        await _s.MountAsync();
        _platform.Drive.Throw = true; // token refresh fails, unmount fails
        var v = _s.Volume!;
        Assert.True(await _s.LockAsync(force: true));
        Assert.Equal(SessionState.Locked, _s.State);
        Assert.False(_s.IsMounted);
        await Assert.ThrowsAsync<ObjectDisposedException>(() => v.ChildrenAsync(v.Root));
    }

    [Fact]
    public async Task Transfers_can_start_and_end_while_the_drive_is_saving()
    {
        await UnlockFirstTimeAsync();
        await _s.MountAsync();
        var release = new ManualResetEventSlim();
        _platform.Drive.OnFlush = () => release.Wait(TimeSpan.FromSeconds(5));
        var locking = _s.LockAsync(force: false);
        await Task.Delay(100);
        var started = Task.Run(() => { using var t = _s.BeginTransfer(default); }); // must not wait for the flush
        Assert.Same(started, await Task.WhenAny(started, Task.Delay(TimeSpan.FromSeconds(2))));
        release.Set();
        Assert.True(await locking);
    }
}

/// <summary>Demo platform with a drive whose saves can fail, throw or stall.</summary>
internal sealed class FakePlatform : IPlatform
{
    private readonly DemoPlatform _demo = new();
    public FakeDrive Drive { get; } = new();
    public IProtector Protector => _demo.Protector;
    public ISecretStore Secrets => _demo.Secrets;
    public string? MountUnavailableReason => null;
    public IDriveMount Mount(SeyfVolume volume, string driveLetter, Action touch, Action<string> report) => Drive;
    public IReadOnlyList<string> FreeDriveLetters() => ["S:"];
    public bool Open(string pathOrUrl) => false;

    internal sealed class FakeDrive : IDriveMount
    {
        public bool Saves { get; set; } = true;
        public int FailedSaves { get; set; }
        public bool Throw { get; set; }
        public Action? OnFlush { get; set; }

        public bool FlushAll(CancellationToken ct)
        {
            OnFlush?.Invoke();
            if (Throw) throw new UnauthorizedAccessException("sign-in expired");
            return Saves;
        }

        public void Dispose()
        {
            if (Throw) throw new InvalidOperationException("unmount failed");
        }
    }
}

public sealed class FileItemTests
{
    private static FileItem Item(string name, bool dir = false, long size = 0) =>
        new(new Node { Id = "x", ParentId = "", Name = name, IsDir = dir, Size = size, Key = new byte[32] }, "\\");

    [Fact]
    public void Screen_reader_text_names_kind_and_size()
    {
        Assert.Equal("Docs, folder", Item("Docs", dir: true).A11yText);
        var f = Item("Q3.pdf", size: 2048);
        Assert.StartsWith("Q3.pdf, PDF document, ", f.A11yText);
        Assert.Equal(f.A11yText, f.ToString());
    }

    [Fact]
    public void Full_path_is_relative_to_the_listed_folder()
    {
        Assert.Equal("\\a.txt", Item("a.txt").FullPath);
        var nested = new FileItem(new Node { Id = "y", ParentId = "p", Name = "b.txt", IsDir = false, Key = new byte[32] }, "\\Projects\\2026");
        Assert.Equal("\\Projects\\2026\\b.txt", nested.FullPath);
    }
}
