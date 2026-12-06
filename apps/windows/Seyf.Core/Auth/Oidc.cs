using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace Seyf.Core.Auth;

public sealed record OidcConfig(Uri Issuer, string ClientId, int RedirectPort)
{
    public Uri RedirectUri => new($"http://127.0.0.1:{RedirectPort}/callback");
    public Uri AuthorizeEndpoint => new($"{Issuer.AbsoluteUri.TrimEnd('/')}/protocol/openid-connect/auth");
    public Uri TokenEndpoint => new($"{Issuer.AbsoluteUri.TrimEnd('/')}/protocol/openid-connect/token");
    public Uri LogoutEndpoint => new($"{Issuer.AbsoluteUri.TrimEnd('/')}/protocol/openid-connect/logout");
}

public sealed record TokenSet(string AccessToken, string? RefreshToken, DateTimeOffset ExpiresAt);

/// <summary>Where the refresh token lives between runs (Windows Credential Manager on Windows).</summary>
public interface ISecretStore
{
    string? Read(string name);
    void Write(string name, string secret);
    void Delete(string name);
}

/// <summary>
/// OIDC authorization code + PKCE (S256) with the system browser and a loopback redirect on 127.0.0.1 (RFC 8252).
/// Public client: no secret. The access token stays in memory; the refresh token goes to <see cref="ISecretStore"/>.
/// </summary>
public sealed class OidcClient(OidcConfig cfg, HttpClient http, ISecretStore secrets)
{
    public const string RefreshSecretName = "Seyf/seyf-windows/refresh";
    private readonly SemaphoreSlim _gate = new(1, 1);
    private TokenSet? _tokens;

    public bool SignedIn => _tokens is not null || secrets.Read(RefreshSecretName) is not null;

    public static (string Verifier, string Challenge) NewPkce()
    {
        var verifier = Base64Url(RandomNumberGenerator.GetBytes(32));
        return (verifier, Challenge(verifier));
    }

    public static string Challenge(string verifier) => Base64Url(SHA256.HashData(Encoding.ASCII.GetBytes(verifier)));

    public static string Base64Url(byte[] b) => Convert.ToBase64String(b).TrimEnd('=').Replace('+', '-').Replace('/', '_');

    public Uri AuthorizeUrl(string state, string challenge) => new(cfg.AuthorizeEndpoint + "?" + Form(new()
    {
        ["client_id"] = cfg.ClientId,
        ["response_type"] = "code",
        ["redirect_uri"] = cfg.RedirectUri.AbsoluteUri,
        ["scope"] = "openid email profile",
        ["state"] = state,
        ["code_challenge"] = challenge,
        ["code_challenge_method"] = "S256",
    }));

    /// <summary>Interactive sign-in: opens <paramref name="openBrowser"/>, waits for one callback, exchanges the code.</summary>
    public async Task SignInAsync(Action<Uri> openBrowser, CancellationToken ct)
    {
        var (verifier, challenge) = NewPkce();
        var state = Base64Url(RandomNumberGenerator.GetBytes(16));
        using var listener = new TcpListener(IPAddress.Loopback, cfg.RedirectPort);
        listener.Start(1);
        openBrowser(AuthorizeUrl(state, challenge));
        var code = await LoopbackReceiver.ReceiveCodeAsync(listener, state, ct);
        listener.Stop();
        var t = await TokenRequest(new()
        {
            ["grant_type"] = "authorization_code",
            ["client_id"] = cfg.ClientId,
            ["code"] = code,
            ["redirect_uri"] = cfg.RedirectUri.AbsoluteUri,
            ["code_verifier"] = verifier,
        }, ct);
        Store(t);
    }

    /// <summary>A valid access token from memory, refreshed with the stored refresh token when it is about to expire.</summary>
    public async Task<string> AccessTokenAsync(CancellationToken ct)
    {
        await _gate.WaitAsync(ct);
        try
        {
            if (_tokens is { } t && t.ExpiresAt - DateTimeOffset.UtcNow > TimeSpan.FromSeconds(30)) return t.AccessToken;
            var refresh = _tokens?.RefreshToken ?? secrets.Read(RefreshSecretName) ?? throw new UnauthorizedAccessException("not signed in");
            try
            {
                Store(await TokenRequest(new() { ["grant_type"] = "refresh_token", ["client_id"] = cfg.ClientId, ["refresh_token"] = refresh }, ct));
            }
            catch (UnauthorizedAccessException)
            {
                SignOutLocal();
                throw;
            }
            return _tokens!.AccessToken;
        }
        finally
        {
            _gate.Release();
        }
    }

    public async Task SignOutAsync(CancellationToken ct)
    {
        var refresh = _tokens?.RefreshToken ?? secrets.Read(RefreshSecretName);
        SignOutLocal();
        if (refresh is null) return;
        try
        {
            using var _ = await http.PostAsync(cfg.LogoutEndpoint, new FormUrlEncodedContent(new Dictionary<string, string> { ["client_id"] = cfg.ClientId, ["refresh_token"] = refresh }), ct);
        }
        catch (HttpRequestException) { }
    }

    public void SignOutLocal()
    {
        _tokens = null;
        secrets.Delete(RefreshSecretName);
    }

    private void Store(TokenSet t)
    {
        _tokens = t;
        if (t.RefreshToken is not null) secrets.Write(RefreshSecretName, t.RefreshToken);
    }

    private async Task<TokenSet> TokenRequest(Dictionary<string, string> form, CancellationToken ct)
    {
        using var res = await http.PostAsync(cfg.TokenEndpoint, new FormUrlEncodedContent(form), ct);
        if (res.StatusCode is HttpStatusCode.BadRequest or HttpStatusCode.Unauthorized) throw new UnauthorizedAccessException("sign-in expired");
        res.EnsureSuccessStatusCode();
        using var doc = JsonDocument.Parse(await res.Content.ReadAsStringAsync(ct));
        var r = doc.RootElement;
        var access = r.GetProperty("access_token").GetString() ?? throw new UnauthorizedAccessException("no access token");
        var refresh = r.TryGetProperty("refresh_token", out var rt) ? rt.GetString() : null;
        var expires = r.TryGetProperty("expires_in", out var e) ? e.GetInt32() : 60;
        return new TokenSet(access, refresh, DateTimeOffset.UtcNow.AddSeconds(expires));
    }

    private static string Form(Dictionary<string, string> f) => string.Join("&", f.Select(kv => $"{Uri.EscapeDataString(kv.Key)}={Uri.EscapeDataString(kv.Value)}"));
}

/// <summary>Minimal one-shot HTTP receiver for the redirect. Accepts only GET /callback with the expected state.</summary>
public static class LoopbackReceiver
{
    public static async Task<string> ReceiveCodeAsync(TcpListener listener, string expectedState, CancellationToken ct)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromMinutes(5));
        while (true)
        {
            using var client = await listener.AcceptTcpClientAsync(timeout.Token);
            await using var stream = client.GetStream();
            var line = await ReadRequestLine(stream, timeout.Token);
            var (status, body, code) = Handle(line, expectedState);
            var page = Encoding.UTF8.GetBytes($"<!doctype html><meta charset=utf-8><title>Seyf</title><p style=\"font:16px sans-serif\">{WebUtility.HtmlEncode(body)}</p>");
            var head = Encoding.ASCII.GetBytes($"HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {page.Length}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n");
            await stream.WriteAsync(head, timeout.Token);
            await stream.WriteAsync(page, timeout.Token);
            if (code is not null) return code;
        }
    }

    internal static (string Status, string Body, string? Code) Handle(string requestLine, string expectedState)
    {
        var parts = requestLine.Split(' ');
        if (parts.Length < 2 || parts[0] != "GET" || !parts[1].StartsWith("/callback?", StringComparison.Ordinal)) return ("404 Not Found", "Not found.", null);
        var q = parts[1]["/callback?".Length..].Split('&').Select(p => p.Split('=', 2)).Where(p => p.Length == 2)
            .GroupBy(p => Uri.UnescapeDataString(p[0])).ToDictionary(g => g.Key, g => Uri.UnescapeDataString(g.First()[1].Replace('+', ' ')));
        if (!q.TryGetValue("state", out var state) || !CryptographicOperations.FixedTimeEquals(Encoding.ASCII.GetBytes(state), Encoding.ASCII.GetBytes(expectedState)))
            return ("400 Bad Request", "This sign-in link is not the one Seyf started. Close this tab and try again.", null);
        if (q.TryGetValue("error", out _)) throw new UnauthorizedAccessException("sign-in was cancelled");
        if (!q.TryGetValue("code", out var code) || code.Length == 0) return ("400 Bad Request", "No code.", null);
        return ("200 OK", "Signed in to Seyf. You can close this tab.", code);
    }

    private static async Task<string> ReadRequestLine(NetworkStream s, CancellationToken ct)
    {
        var buf = new byte[8192];
        var n = 0;
        while (n < buf.Length)
        {
            var got = await s.ReadAsync(buf.AsMemory(n), ct);
            if (got == 0) break;
            n += got;
            var text = Encoding.ASCII.GetString(buf, 0, n);
            var eol = text.IndexOf("\r\n", StringComparison.Ordinal);
            if (eol >= 0) return text[..eol];
        }
        return "";
    }
}
