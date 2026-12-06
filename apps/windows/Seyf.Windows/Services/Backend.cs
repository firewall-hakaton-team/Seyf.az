using System.Reflection;
using System.Text;
using System.Text.Json;
using Seyf.Core.Api;
using Seyf.Core.Auth;
using Seyf.Core.Crypto;
using Seyf.Core.Volume;

namespace Seyf.Windows.Services;

/// <summary>Who the app talks to: the real Seyf server, or an in-process demo server.</summary>
internal interface IBackend
{
    IStorageApi Storage { get; }
    bool IsDemo { get; }
    string ServerName { get; }
    /// <summary>True when a stored sign-in could be resumed without the browser.</summary>
    bool HasStoredSignIn { get; }
    Task SignInAsync(Action<Uri> openBrowser, CancellationToken ct);
    Task<MeResponse> MeAsync(CancellationToken ct);
    Task<MyKeysResponse> MyKeysAsync(CancellationToken ct);
    Task SignOutAsync(CancellationToken ct);
    /// <summary>Only in the demo: the test recovery code and key file to try the setup screens with.</summary>
    DemoHints? Hints { get; }
}

internal sealed record DemoHints(string RecoveryCode, string KeyFileJson, string KeyFilePassphrase);

internal sealed class LiveBackend : IBackend
{
    private readonly OidcClient _oidc;
    private readonly SeyfApi _api;

    public LiveBackend(AppConfig cfg, ISecretStore secrets)
    {
        var authHttp = new HttpClient(TlsTrust.CreateHandler(cfg.CaFile)) { Timeout = TimeSpan.FromSeconds(30) };
        _oidc = new OidcClient(new OidcConfig(new Uri(cfg.Issuer), cfg.ClientId, cfg.RedirectPort), authHttp, secrets);
        _api = new SeyfApi(SeyfApi.CreateHttpClient(new Uri(cfg.ApiBase), TlsTrust.CreateHandler(cfg.CaFile)), _oidc.AccessTokenAsync);
        ServerName = new Uri(cfg.ApiBase).Host;
    }

    public IStorageApi Storage => _api;
    public bool IsDemo => false;
    public string ServerName { get; }
    public bool HasStoredSignIn => _oidc.SignedIn;
    public DemoHints? Hints => null;
    public Task SignInAsync(Action<Uri> openBrowser, CancellationToken ct) => _oidc.SignInAsync(openBrowser, ct);
    public Task<MeResponse> MeAsync(CancellationToken ct) => _api.MeAsync(ct);
    public Task<MyKeysResponse> MyKeysAsync(CancellationToken ct) => _api.MyKeysAsync(ct);
    public Task SignOutAsync(CancellationToken ct) => _oidc.SignOutAsync(ct);
}

/// <summary>
/// Offline demo: an in-memory server (same rules as the real one) holding Leyla-style sample files, encrypted with the
/// public test identity from the crypto known-answer tests. Nothing leaves the process.
/// </summary>
internal sealed class DemoBackend : IBackend
{
    private readonly InMemoryStorageApi _api = new() { Quota = 5L * 1024 * 1024 * 1024 };
    private readonly DemoStorage _storage;
    private readonly JsonElement _id;
    private bool _signedIn;

    public DemoBackend(DemoOptions? options = null)
    {
        Options = options ?? new DemoOptions();
        _storage = new DemoStorage(_api, Options);
        using var s = Assembly.GetExecutingAssembly().GetManifestResourceStream("Seyf.Windows.demo-kats.json")!;
        var kats = JsonDocument.Parse(s).RootElement.Clone();
        _id = kats.GetProperty("identity");
        var ke = kats.GetProperty("keyExport");
        Hints = new DemoHints(S("recoveryCode"), ke.GetProperty("file").GetRawText(), ke.GetProperty("passphrase").GetString()!);
    }

    private string S(string k) => _id.GetProperty(k).GetString()!;

    public IStorageApi Storage => _storage;
    public bool IsDemo => true;
    /// <summary>Demo switches (slow or failing uploads); Settings can change them while the app runs.</summary>
    public DemoOptions Options { get; }
    public string ServerName => "demo (offline)";
    public bool HasStoredSignIn => _signedIn;
    public DemoHints? Hints { get; }

    public async Task SignInAsync(Action<Uri> openBrowser, CancellationToken ct)
    {
        await Task.Delay(900, ct); // the browser round trip, simulated
        _signedIn = true;
    }

    public Task<MeResponse> MeAsync(CancellationToken ct) =>
        _signedIn ? Task.FromResult(new MeResponse(S("userId"), "leyla@demo.seyf", "Leyla Məmmədova", ["seyf-user"], true)) : throw new UnauthorizedAccessException("not signed in");

    public Task<MyKeysResponse> MyKeysAsync(CancellationToken ct) => Task.FromResult(new MyKeysResponse(S("keyRecord"), S("krSig"), S("backup")));

    public Task SignOutAsync(CancellationToken ct)
    {
        _signedIn = false;
        return Task.CompletedTask;
    }

    /// <summary>Fills the demo drive once, through the same volume code the app uses.</summary>
    public async Task SeedAsync()
    {
        if (!_api.Rows.IsEmpty) return;
        byte[] B(string k) => Convert.FromBase64String(S(k));
        using var keys = new IdentityKeys(S("userId"), B("edPk"), B("edSk"), B("xPk"), B("xSk"));
        using var v = new SeyfVolume(_api, keys);
        foreach (var d in new[] { @"\Projects", @"\Finance", @"\Design", @"\Broken", @"\Projects\Seyf rollout" })
            await v.CloseAsync(await v.CreateAsync(d, isDir: true));
        async Task File(string path, byte[] data)
        {
            var h = await v.CreateAsync(path, isDir: false);
            if (data.Length > 0) await v.WriteAsync(h, 0, data);
            await v.CloseAsync(h);
        }
        var u = Encoding.UTF8;
        await File(@"\Notes.md", u.GetBytes("# Notes\n\nSeyf Windows drive check. Salam, Leyla!\n\n- Quarterly review moved to Thursday.\n"));
        await File(@"\Annual report 2026.pdf", u.GetBytes("%PDF-1.4\n% demo annual report\n" + new string('.', 180_000)));
        await File(@"\Projects\Roadmap Q1.docx", new byte[96_000]);
        await File(@"\Projects\Müştəri İcmalı — Q4.xlsx", new byte[41_000]);
        await File(@"\Projects\Seyf rollout\Checklist.txt", u.GetBytes("1. Install WinFsp\n2. Sign in\n3. Unlock\n"));
        await File(@"\Finance\Budget 2027.csv", u.GetBytes("item,amount\nservers,1200\nlicences,800\n"));
        await File(@"\Finance\Invoices March.zip", new byte[2_400_000]);
        await File(@"\Design\Logo brief.txt", u.GetBytes("Logo: a quiet shield. Colours: teal on white.\n"));
        await File(@"\Design\Brand board.png", new byte[5_300_000]);
        await File(@"\Broken\Broken ciphertext.bin", u.GetBytes(new string('x', 4096)));
        await File(@"\Empty file.txt", []);
        if (Options.Attention)
        {
            // --demo-attention: two files that need attention, as a real server can have them.
            await v.CloseAsync(await v.CreateAsync(@"\Needs attention", isDir: true));
            await File(@"\Needs attention\Interrupted upload.mov", new byte[64_000]);
            await File(@"\Needs attention\Shared with old keys.docx", new byte[12_000]);
            var kids = await v.ChildrenAsync(await v.RequireAsync(@"\Needs attention"));
            // An upload that never completed: the server never got its last step.
            _api.Rows[kids.Single(k => k.Name == "Interrupted upload.mov").Id].Finished = null;
            // A key sealed to someone else's keys: these keys can't open it, or its name.
            var row = _api.Rows[kids.Single(k => k.Name == "Shared with old keys.docx").Id];
            var sealedKey = Enc.FromB64(row.Req.EncryptedKey);
            sealedKey[^1] ^= 1;
            row.Req = row.Req with { EncryptedKey = Enc.ToB64(sealedKey) };
        }
        // One file whose ciphertext was damaged on the server: every read must fail closed.
        var broken = (await v.ChildrenAsync(await v.RequireAsync(@"\Broken"))).Single();
        _api.TamperDownload = (id, _, ct) =>
        {
            if (id != broken.Id) return ct;
            var c = ct.ToArray();
            c[^20] ^= 1;
            return c;
        };
    }
}
