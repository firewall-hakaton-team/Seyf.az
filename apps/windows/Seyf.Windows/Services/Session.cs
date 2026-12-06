using Seyf.Core.Api;
using Seyf.Core.Auth;
using Seyf.Core.Crypto;
using Seyf.Core.Volume;
using Seyf.Windows.Platform;

namespace Seyf.Windows.Services;

internal enum SessionState { SignedOut, NeedsKeys, Locked, Unlocked }

/// <summary>
/// Sign-in, key setup, unlock, drive mount and lock, UI-free. While unlocked one <see cref="SeyfVolume"/> serves both the
/// in-app browser and the File Explorer drive. Lock wipes the identity keys, every file key and every plaintext byte.
/// </summary>
internal sealed class Session(AppConfig cfg, IPlatform platform, IBackend backend, string vaultPath)
{
    private readonly KeyVault _vault = new(vaultPath, platform.Protector);
    private readonly object _gate = new();
    private IdentityKeys? _keys;
    private IDriveMount? _mount;
    private long _lastActivity = Environment.TickCount64;
    private int _transfers;
    private CancellationTokenSource _work = new();

    public event Action? Changed;
    /// <summary>Raised from WinFsp threads with a content-free reason (never a file name).</summary>
    public event Action<string>? DriveError;

    public AppConfig Config { get; private set; } = cfg;
    public IBackend Backend => backend;
    public IPlatform Platform => platform;
    public MeResponse? Me { get; private set; }
    public SeyfVolume? Volume { get; private set; }
    public bool IsMounted => _mount is not null;
    /// <summary>Files on the drive whose last save failed (their changes are only in memory).</summary>
    public int FailedSaves
    {
        get
        {
            try { return _mount?.FailedSaves ?? 0; }
            catch (ObjectDisposedException) { return 0; }
        }
    }
    public string? MountedAs { get; private set; }

    public SessionState State =>
        Volume is not null ? SessionState.Unlocked
        : Me is null ? SessionState.SignedOut
        : _vault.HasKeys ? SessionState.Locked
        : SessionState.NeedsKeys;

    /// <summary>In-app uploads and downloads running now (each holds a <see cref="Transfer"/> lease).</summary>
    public int ActiveTransfers => Volatile.Read(ref _transfers);

    public TimeSpan Idle => TimeSpan.FromMilliseconds(Environment.TickCount64 - Interlocked.Read(ref _lastActivity));
    public void Touch() => Interlocked.Exchange(ref _lastActivity, Environment.TickCount64);

    public void UpdateConfig(AppConfig c)
    {
        Config = c;
        Changed?.Invoke();
    }

    /// <summary>Resumes a stored sign-in without the browser. False when there is none (or it expired).</summary>
    public async Task<bool> ResumeAsync(CancellationToken ct)
    {
        if (!backend.HasStoredSignIn) return false;
        try
        {
            await LoadMeAsync(ct);
            return true;
        }
        catch (UnauthorizedAccessException)
        {
            return false;
        }
    }

    public async Task SignInAsync(Action<Uri> openBrowser, CancellationToken ct)
    {
        await backend.SignInAsync(openBrowser, ct);
        await LoadMeAsync(ct);
    }

    private async Task LoadMeAsync(CancellationToken ct)
    {
        var me = await backend.MeAsync(ct);
        if (!me.HasKeys) throw new InvalidOperationException("This account has no keys yet. Open Seyf in your browser once to set them up, then sign in here.");
        Me = me;
        Changed?.Invoke();
    }

    public async Task<IdentityKeys> KeysFromRecoveryCodeAsync(string code, CancellationToken ct)
    {
        var server = await backend.MyKeysAsync(ct);
        var user = RequireUser();
        return await Task.Run(() => KeyVault.FromRecoveryCode(server, user, code), ct);
    }

    /// <summary>Argon2id with 256 MiB takes a second or two; it runs off the UI thread.</summary>
    public async Task<IdentityKeys> KeysFromFileAsync(string json, string passphrase, CancellationToken ct)
    {
        var server = await backend.MyKeysAsync(ct);
        var user = RequireUser();
        return await Task.Run(() => KeyVault.FromKeyFile(server, user, json, passphrase), ct);
    }

    public static string Fingerprint(IdentityKeys k) => KeyVault.FingerprintText(k);

    /// <summary>The user confirmed the fingerprint: pin, store, unlock.</summary>
    public void AcceptKeys(IdentityKeys keys)
    {
        _vault.Save(keys);
        Open(keys);
    }

    /// <summary>Unlock from this PC's stored keys. Stops on any change to the server's key record (the pin).</summary>
    public async Task UnlockAsync(CancellationToken ct)
    {
        var server = await backend.MyKeysAsync(ct);
        var user = RequireUser();
        Open(await Task.Run(() => _vault.Load(server, user), ct));
    }

    private void Open(IdentityKeys keys)
    {
        lock (_gate)
        {
            if (Volume is not null)
            {
                keys.Dispose();
                return;
            }
            _keys = keys;
            _work.Dispose();
            _work = new CancellationTokenSource();
            Volume = new SeyfVolume(backend.Storage, keys, new VolumeOptions { ChunkCacheBytes = (long)Config.CacheMiB << 20 });
            Touch();
        }
        Changed?.Invoke();
    }

    public Task MountAsync() => Task.Run(() =>
    {
        lock (_gate)
        {
            if (_mount is not null) return;
            var v = Volume ?? throw new InvalidOperationException("Unlock first.");
            _mount = platform.Mount(v, Config.Drive, Touch, r => DriveError?.Invoke(r));
            MountedAs = Config.Drive;
        }
        Changed?.Invoke();
    });

    /// <summary>Saves files still being written, then removes the drive letter. False (still mounted) if a save failed.</summary>
    public Task<bool> UnmountAsync(bool force) => Task.Run(() =>
    {
        IDriveMount? m;
        lock (_gate) m = _mount;
        if (m is null) return true;
        if (!Flush(m, force) && !force) return false;
        lock (_gate)
        {
            if (!ReferenceEquals(_mount, m)) return true; // unmounted meanwhile
            RemoveMountLocked();
        }
        Changed?.Invoke();
        return true;
    });

    /// <summary>
    /// Uploads drive files still being written, outside <see cref="_gate"/> so transfers never wait on the network. A
    /// forced flush gets a short deadline: a lock must not keep keys in memory for minutes.
    /// </summary>
    private bool Flush(IDriveMount m, bool force)
    {
        using var cts = new CancellationTokenSource(force ? TimeSpan.FromSeconds(20) : TimeSpan.FromMinutes(2));
        try
        {
            return m.FlushAll(cts.Token);
        }
        catch (Exception e) when (e is not OutOfMemoryException)
        {
            DriveError?.Invoke("saving drive files failed");
            return false;
        }
    }

    private void RemoveMountLocked()
    {
        if (_mount is null) return;
        try
        {
            _mount.Dispose();
        }
        catch (Exception e) when (e is not OutOfMemoryException)
        {
            DriveError?.Invoke("removing the drive failed");
        }
        finally
        {
            _mount = null;
            MountedAs = null;
        }
    }

    /// <summary>
    /// A lease for one in-app transfer. Lock cancels <see cref="Token"/> and waits for the lease to end before it wipes
    /// the volume, so no upload keeps encrypting with a key that is being zeroed.
    /// </summary>
    public sealed class Transfer : IDisposable
    {
        private readonly Session _s;
        private readonly CancellationTokenSource _cts;
        private int _done;
        internal Transfer(Session s, SeyfVolume v, CancellationTokenSource cts) => (_s, Volume, _cts) = (s, v, cts);
        public SeyfVolume Volume { get; }
        public CancellationToken Token => _cts.Token;

        public void Dispose()
        {
            if (Interlocked.Exchange(ref _done, 1) == 1) return;
            _cts.Dispose();
            lock (_s._gate)
            {
                _s._transfers--;
                Monitor.PulseAll(_s._gate);
            }
        }
    }

    /// <summary>Starts a transfer on the unlocked volume; throws if Seyf is locked.</summary>
    public Transfer BeginTransfer(CancellationToken user)
    {
        lock (_gate)
        {
            var v = Volume ?? throw new InvalidOperationException("Seyf is locked.");
            _transfers++;
            return new Transfer(this, v, CancellationTokenSource.CreateLinkedTokenSource(_work.Token, user));
        }
    }

    /// <summary>
    /// Unmount, then wipe every key and plaintext byte. Without force it refuses (false) while a transfer runs or a file
    /// on the drive can't be saved, and changes nothing. With force it cancels transfers, waits briefly for them to stop,
    /// and always wipes, whatever fails on the way.
    /// </summary>
    public Task<bool> LockAsync(bool force) => Task.Run(() =>
    {
        IDriveMount? m;
        lock (_gate)
        {
            if (Volume is null && _mount is null) return true;
            if (_transfers > 0 && !force) return false;
            if (force)
            {
                _work.Cancel();
                var until = Environment.TickCount64 + 10_000;
                while (_transfers > 0 && Environment.TickCount64 < until) Monitor.Wait(_gate, 250);
            }
            m = _mount;
        }
        if (m is not null && !Flush(m, force) && !force) return false;
        lock (_gate)
        {
            if (_transfers > 0 && !force) return false; // one started while the drive was saving
            try
            {
                _work.Cancel();
                RemoveMountLocked();
            }
            finally
            {
                try
                {
                    Volume?.Dispose();
                }
                finally
                {
                    _keys?.Dispose();
                    (Volume, _keys) = (null, null);
                }
            }
        }
        Changed?.Invoke();
        return true;
    });

    /// <summary>The sign-in expired or was revoked: lock, forget who is signed in, keep this PC's stored keys.</summary>
    public async Task SignInExpiredAsync()
    {
        try
        {
            await LockAsync(force: true);
        }
        finally
        {
            Me = null;
            Changed?.Invoke();
        }
    }

    public async Task SignOutAsync(CancellationToken ct)
    {
        try
        {
            await LockAsync(force: true);
            _vault.Forget();
            try
            {
                await backend.SignOutAsync(ct);
            }
            catch (Exception e) when (e is not OutOfMemoryException)
            {
                // best effort: the server session ends on its own; the local tokens are gone either way
            }
        }
        finally
        {
            Me = null;
            Changed?.Invoke();
        }
    }

    public async Task<StorageStatsResponse?> StatsAsync(CancellationToken ct)
    {
        try
        {
            return await backend.Storage.StatsAsync(ct);
        }
        catch (Exception e) when (e is not OutOfMemoryException)
        {
            return null; // usage is cosmetic: offline, expired or refused all just hide it
        }
    }

    private string RequireUser() => Me?.UserId ?? throw new InvalidOperationException("Sign in first.");
}
