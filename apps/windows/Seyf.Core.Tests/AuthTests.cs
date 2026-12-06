using System.Text.Json;
using Seyf.Core.Api;
using Seyf.Core.Auth;
using Seyf.Core.Crypto;
using Xunit;

namespace Seyf.Core.Tests;

public class AuthTests
{
    private static readonly JsonElement K = JsonDocument.Parse(File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "kats.json"))).RootElement;
    private static readonly JsonElement Id = K.GetProperty("identity");
    private static string S(string k) => Id.GetProperty(k).GetString()!;
    private static MyKeysResponse Server() => new(S("keyRecord"), S("krSig"), S("backup"));
    private static string UserId => S("userId");

    /// <summary>Test protector: XOR with a fixed pad, enough to prove the vault never writes the plain layout.</summary>
    private sealed class XorProtector : IProtector
    {
        public byte[] Protect(byte[] p) => p.Select((b, i) => (byte)(b ^ (0x5a + i))).ToArray();
        public byte[] Unprotect(byte[] b) => Protect(b);
    }

    [Fact]
    public void Pkce_matches_the_RFC_7636_example()
    {
        Assert.Equal("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", OidcClient.Challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"));
        var (v, c) = OidcClient.NewPkce();
        Assert.Equal(43, v.Length);
        Assert.Equal(OidcClient.Challenge(v), c);
    }

    [Fact]
    public void Authorize_url_uses_pkce_and_the_loopback_redirect()
    {
        var cfg = new OidcConfig(new Uri("https://auth.seyf.localhost/realms/seyf"), "seyf-windows", 47613);
        var url = new OidcClient(cfg, new HttpClient(), new MemorySecrets()).AuthorizeUrl("st", "ch").AbsoluteUri;
        Assert.StartsWith("https://auth.seyf.localhost/realms/seyf/protocol/openid-connect/auth?", url);
        Assert.Contains("client_id=seyf-windows", url);
        Assert.Contains("code_challenge_method=S256", url);
        Assert.Contains("redirect_uri=http%3A%2F%2F127.0.0.1%3A47613%2Fcallback", url);
        Assert.DoesNotContain("secret", url);
    }

    [Fact]
    public void Loopback_accepts_only_the_expected_state()
    {
        Assert.Equal("abc", LoopbackReceiver.Handle("GET /callback?state=s1&code=abc HTTP/1.1", "s1").Code);
        Assert.Null(LoopbackReceiver.Handle("GET /callback?state=evil&code=abc HTTP/1.1", "s1").Code);
        Assert.Null(LoopbackReceiver.Handle("GET /favicon.ico HTTP/1.1", "s1").Code);
        Assert.Throws<UnauthorizedAccessException>(() => LoopbackReceiver.Handle("GET /callback?state=s1&error=access_denied HTTP/1.1", "s1"));
    }

    [Fact]
    public void Recovery_code_and_key_file_both_bootstrap_the_same_keys()
    {
        using var a = KeyVault.FromRecoveryCode(Server(), UserId, S("recoveryCode"));
        var ke = K.GetProperty("keyExport");
        using var b = KeyVault.FromKeyFile(Server(), UserId, ke.GetProperty("file").GetRawText(), ke.GetProperty("passphrase").GetString()!);
        Assert.Equal(a.XSk, b.XSk);
        Assert.Equal(S("fingerprintText"), KeyVault.FingerprintText(a));
        Assert.Throws<CryptographicFailure>(() => KeyVault.FromRecoveryCode(Server(), "7a2d3c4b-5e6f-4a70-9b81-ac3d4e5f6071", S("recoveryCode")));
    }

    [Fact]
    public void Vault_round_trips_and_stops_on_a_changed_server_key()
    {
        var dir = Directory.CreateTempSubdirectory("seyf-vault-");
        try
        {
            var path = Path.Combine(dir.FullName, "keys.bin");
            var vault = new KeyVault(path, new XorProtector());
            using (var k = KeyVault.FromRecoveryCode(Server(), UserId, S("recoveryCode"))) vault.Save(k);
            var disk = File.ReadAllBytes(path);
            Assert.False(disk.AsSpan().IndexOf(Convert.FromBase64String(S("xSk"))) >= 0);

            using (var loaded = vault.Load(Server(), UserId)) Assert.Equal(Convert.FromBase64String(S("xSk")), loaded.XSk);

            // The server now serves a different, validly signed record for this user (reset or substitution): the pin stops it.
            Assert.Throws<KeyPinMismatchException>(() => vault.Load(Server() with { KeyRecord = S("rotatedKeyRecord"), KrSig = S("rotatedKrSig") }, UserId));
            Assert.Throws<CryptographicFailure>(() => vault.Load(Server(), "7a2d3c4b-5e6f-4a70-9b81-ac3d4e5f6071"));
            var kr = Convert.FromBase64String(S("keyRecord"));
            kr[50] ^= 1;
            Assert.Throws<CryptographicFailure>(() => vault.Load(Server() with { KeyRecord = Convert.ToBase64String(kr) }, UserId));

            vault.Forget();
            Assert.False(File.Exists(path));
        }
        finally
        {
            dir.Delete(true);
        }
    }

    private sealed class MemorySecrets : ISecretStore
    {
        private readonly Dictionary<string, string> _d = [];
        public string? Read(string n) => _d.GetValueOrDefault(n);
        public void Write(string n, string s) => _d[n] = s;
        public void Delete(string n) => _d.Remove(n);
    }
}
