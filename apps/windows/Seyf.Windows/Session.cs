using System.Diagnostics;
using Fsp;
using Seyf.Core.Api;
using Seyf.Core.Auth;
using Seyf.Core.Crypto;
using Seyf.Core.Volume;

namespace Seyf.Windows;

internal enum SessionState { SignedOut, NeedsKeys, Locked, Mounted }

/// <summary>
/// Everything between the tray menu and the drive: sign-in, key unlock, mount, lock. UI-free so each step reads top to bottom.
/// Keys live in <see cref="_keys"/> only while mounted; lock and unmount wipe them together with all file keys and plaintext.
/// </summary>
internal sealed class Session : IDisposable
{
    private readonly AppConfig _cfg;
    private readonly OidcClient _oidc;
    private readonly SeyfApi _api;
    private readonly KeyVault _vault = new(AppConfig.KeysPath, new DpapiProtector());
    private readonly Action<string> _report;
    private readonly object _gate = new();
    private IdentityKeys? _keys;
    private SeyfVolume? _volume;
    private SeyfFileSystem? _fs;
    private FileSystemHost? _host;
    private long _lastActivity = Environment.TickCount64;

    public Session(AppConfig cfg, Action<string> report)
    {
        _cfg = cfg;
        _report = report;
        var authHttp = new HttpClient(TlsTrust.CreateHandler(cfg.CaFile)) { Timeout = TimeSpan.FromSeconds(30) };
        _oidc = new OidcClient(new OidcConfig(new Uri(cfg.Issuer), cfg.ClientId, cfg.RedirectPort), authHttp, new CredentialStore());
        _api = new SeyfApi(SeyfApi.CreateHttpClient(new Uri(cfg.ApiBase), TlsTrust.CreateHandler(cfg.CaFile)), _oidc.AccessTokenAsync);
    }

    public string? UserId { get; private set; }
    public string? Email { get; private set; }

    public SessionState State =>
        _host is not null ? SessionState.Mounted
        : UserId is null ? SessionState.SignedOut
        : _vault.HasKeys ? SessionState.Locked
        : SessionState.NeedsKeys;

    public TimeSpan Idle => TimeSpan.FromMilliseconds(Environment.TickCount64 - Interlocked.Read(ref _lastActivity));

    private void Touch() => Interlocked.Exchange(ref _lastActivity, Environment.TickCount64);

    /// <summary>Uses the stored refresh token if there is one; otherwise <paramref name="interactive"/> opens the browser.</summary>
    public async Task SignInAsync(bool interactive, CancellationToken ct)
    {
        if (!_oidc.SignedIn)
        {
            if (!interactive) return;
            await _oidc.SignInAsync(OpenUrl, ct);
        }
        var me = await _api.MeAsync(ct);
        if (!me.HasKeys) throw new InvalidOperationException("This account has no keys yet. Open the web app once to set them up, then sign in here.");
        UserId = me.UserId;
        Email = me.Email;
    }

    /// <summary>First run on this PC: keys from the recovery code, checked against the signed record. Not saved until confirmed.</summary>
    public async Task<IdentityKeys> KeysFromRecoveryCodeAsync(string code, CancellationToken ct)
    {
        var server = await _api.MyKeysAsync(ct);
        return KeyVault.FromRecoveryCode(server, RequireUser(), code);
    }

    /// <summary>First run on this PC: keys from a .seyfkey export. Argon2id takes a moment, so it runs off the UI thread.</summary>
    public async Task<IdentityKeys> KeysFromFileAsync(string json, string passphrase, CancellationToken ct)
    {
        var server = await _api.MyKeysAsync(ct);
        var user = RequireUser();
        return await Task.Run(() => KeyVault.FromKeyFile(server, user, json, passphrase), ct);
    }

    public static string Fingerprint(IdentityKeys k) => KeyVault.FingerprintText(k);

    /// <summary>The user confirmed the fingerprint: pin and store (DPAPI), then mount.</summary>
    public Task AcceptKeysAndMountAsync(IdentityKeys keys)
    {
        _vault.Save(keys);
        return MountAsync(keys);
    }

    /// <summary>Unlock from the DPAPI vault. Stops on any change to the server's key record (the pin).</summary>
    public async Task UnlockAndMountAsync(CancellationToken ct)
    {
        var server = await _api.MyKeysAsync(ct);
        var keys = _vault.Load(server, RequireUser());
        await MountAsync(keys);
    }

    private Task MountAsync(IdentityKeys keys) => Task.Run(() =>
    {
        lock (_gate)
        {
            if (_host is not null)
            {
                keys.Dispose();
                return;
            }
            SeyfVolume? volume = null;
            FileSystemHost? host = null;
            try
            {
                volume = new SeyfVolume(_api, keys, new VolumeOptions { ChunkCacheBytes = (long)_cfg.CacheMiB << 20 });
                var fs = new SeyfFileSystem(volume, Touch, _report);
                host = new FileSystemHost(fs);
                var status = host.MountEx(_cfg.Drive, 0, null, false, 0);
                if (status != NtStatus.Success)
                    throw new InvalidOperationException($"Could not mount {_cfg.Drive} (0x{status:X8}). Is the letter already in use?");
                (_keys, _volume, _fs, _host) = (keys, volume, fs, host);
                Touch();
            }
            catch (Exception e) when (e is DllNotFoundException or TypeInitializationException or BadImageFormatException)
            {
                host?.Dispose();
                volume?.Dispose();
                keys.Dispose();
                throw new InvalidOperationException("WinFsp is not installed. Install it from https://winfsp.dev/rel/ and try again.");
            }
            catch
            {
                host?.Dispose();
                volume?.Dispose();
                keys.Dispose();
                throw;
            }
        }
    });

    /// <summary>
    /// Lock: save anything still being written, unmount, then wipe every key and plaintext byte. Returns false (and stays mounted)
    /// if a save fails and <paramref name="force"/> is false, so an idle lock never drops unsaved work.
    /// </summary>
    public Task<bool> LockAsync(bool force) => Task.Run(() =>
    {
        lock (_gate)
        {
            if (_host is null) return true;
            if (!_fs!.FlushAll() && !force) return false;
            _host.Unmount();
            _host.Dispose();
            _volume!.Dispose();
            _keys!.Dispose();
            (_host, _fs, _volume, _keys) = (null, null, null, null);
            return true;
        }
    });

    public async Task SignOutAsync(CancellationToken ct)
    {
        await LockAsync(force: true);
        _vault.Forget();
        await _oidc.SignOutAsync(ct);
        UserId = Email = null;
    }

    public void OpenDrive() => OpenUrl(new Uri(_cfg.Drive + "\\"));
    public void OpenWebApp() => OpenUrl(new Uri(_cfg.WebApp));
    public string Drive => _cfg.Drive;
    public int IdleLockMinutes => _cfg.IdleLockMinutes;

    private string RequireUser() => UserId ?? throw new InvalidOperationException("Sign in first.");

    private static void OpenUrl(Uri u) => Process.Start(new ProcessStartInfo(u.IsFile ? u.LocalPath : u.AbsoluteUri) { UseShellExecute = true });

    public void Dispose() => LockAsync(force: true).GetAwaiter().GetResult();
}
