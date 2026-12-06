using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Net.Security;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Seyf.Core.Api;

/// <summary>Wire types from packages/contracts (storage, keys, me). Ciphertext and keyed hashes only.</summary>
public sealed record AppFile(
    string Id,
    bool IsOwner,
    string EncryptedKey,
    string EncryptedName,
    string NameHash,
    string Mime,
    long? Size,
    int? Chunks,
    int? ChunksStored,
    string? FileId,
    string Cipher,
    string? Sha256,
    DateTimeOffset FileModifiedAt,
    DateTimeOffset CreatedAt,
    DateTimeOffset? FinishedUploadAt,
    int[]? UploadedChunks = null);

public sealed record StorageListResponse(AppFile[] Parents, AppFile[] Children);

public sealed record CreateStorageRequest(
    string Id,
    string EncryptedKey,
    string NameHash,
    string EncryptedName,
    string[]? SearchTokens,
    string Mime,
    long? Size,
    int? Chunks,
    string? FileId,
    [property: JsonConverter(typeof(IsoUtcConverter))] DateTimeOffset? FileModifiedAt);

/// <summary>
/// The API's ISO_UTC form ("2026-12-06T10:00:00.123Z": UTC, at most milliseconds, "Z"). .NET's default
/// ("2026-12-06T10:00:00.1234567+00:00") is refused with 400 VALIDATION.
/// </summary>
public sealed class IsoUtcConverter : JsonConverter<DateTimeOffset>
{
    public const string Format = "yyyy-MM-dd'T'HH:mm:ss.fff'Z'";

    public override DateTimeOffset Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options) =>
        DateTimeOffset.Parse(reader.GetString()!, System.Globalization.CultureInfo.InvariantCulture, System.Globalization.DateTimeStyles.AssumeUniversal);

    public override void Write(Utf8JsonWriter writer, DateTimeOffset value, JsonSerializerOptions options) =>
        writer.WriteStringValue(value.UtcDateTime.ToString(Format, System.Globalization.CultureInfo.InvariantCulture));
}

public sealed record RenameStorageRequest(string NameHash, string EncryptedName, string[]? SearchTokens);
public sealed record MoveManyRequest(string[] Ids, string? FileId);
public sealed record CountResponse(int Count);
public sealed record StorageStatsResponse(long UsedSpace, long Quota);
public sealed record MeResponse(string UserId, string Email, string DisplayName, string[] Roles, bool HasKeys);
public sealed record MyKeysResponse(string KeyRecord, string KrSig, string Backup);

/// <summary>The storage routes the Windows client uses. Never a decrypt route: the server has none.</summary>
public interface IStorageApi
{
    Task<StorageListResponse> ListAsync(string? dirId, CancellationToken ct = default);
    Task<AppFile> MetadataAsync(string id, CancellationToken ct = default);
    Task<AppFile> CreateAsync(CreateStorageRequest req, CancellationToken ct = default);
    Task<AppFile> UploadChunkAsync(string id, int chunk, byte[] cipher, CancellationToken ct = default);
    Task<byte[]> DownloadChunkAsync(string id, int chunk, CancellationToken ct = default);
    Task<AppFile> RenameAsync(string id, RenameStorageRequest req, CancellationToken ct = default);
    Task<int> MoveAsync(string[] ids, string? targetDirId, CancellationToken ct = default);
    Task<int> DeleteAsync(string id, CancellationToken ct = default);
    Task<StorageStatsResponse> StatsAsync(CancellationToken ct = default);
}

/// <summary>An API refusal: HTTP status plus the contract's stable error code. Never carries request data.</summary>
public sealed class SeyfApiException(int status, string code, string? detail = null) : Exception($"{status} {code}{(detail is null ? "" : ": " + detail)}")
{
    public int Status { get; } = status;
    public string Code { get; } = code;
}

/// <summary>Bearer-token client for https://seyf.localhost/api. The token comes from memory via <paramref name="token"/>.</summary>
public sealed class SeyfApi(HttpClient http, Func<CancellationToken, Task<string>> token) : IStorageApi
{
    public static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };

    public static HttpClient CreateHttpClient(Uri apiBase, HttpMessageHandler handler)
    {
        var b = apiBase.AbsoluteUri.EndsWith('/') ? apiBase : new Uri(apiBase.AbsoluteUri + "/");
        return new HttpClient(handler, disposeHandler: true) { BaseAddress = b, Timeout = TimeSpan.FromMinutes(5) };
    }

    public Task<MeResponse> MeAsync(CancellationToken ct = default) => Send<MeResponse>(HttpMethod.Get, "me", null, ct);
    public Task<MyKeysResponse> MyKeysAsync(CancellationToken ct = default) => Send<MyKeysResponse>(HttpMethod.Get, "keys/me", null, ct);

    public Task<StorageListResponse> ListAsync(string? dirId, CancellationToken ct = default) =>
        Send<StorageListResponse>(HttpMethod.Get, dirId is null ? "storage" : $"storage?dirId={Uri.EscapeDataString(dirId)}", null, ct);

    public Task<AppFile> MetadataAsync(string id, CancellationToken ct = default) => Send<AppFile>(HttpMethod.Get, $"storage/{Esc(id)}/metadata", null, ct);

    public Task<AppFile> CreateAsync(CreateStorageRequest req, CancellationToken ct = default) => Send<AppFile>(HttpMethod.Post, "storage", JsonContent.Create(req, options: Json), ct);

    public async Task<AppFile> UploadChunkAsync(string id, int chunk, byte[] cipher, CancellationToken ct = default)
    {
        // The server checks the SHA-256 of the ciphertext it receives (storage.service.ts).
        var checksum = Convert.ToHexString(SHA256.HashData(cipher)).ToLowerInvariant();
        var body = new ByteArrayContent(cipher);
        body.Headers.ContentType = new MediaTypeHeaderValue("application/octet-stream");
        return await Send<AppFile>(HttpMethod.Post, $"storage/{Esc(id)}?chunk={chunk}&checksum={checksum}", body, ct);
    }

    public async Task<byte[]> DownloadChunkAsync(string id, int chunk, CancellationToken ct = default)
    {
        using var res = await Raw(HttpMethod.Get, $"storage/{Esc(id)}?chunk={chunk}", null, ct);
        return await res.Content.ReadAsByteArrayAsync(ct);
    }

    public Task<AppFile> RenameAsync(string id, RenameStorageRequest req, CancellationToken ct = default) =>
        Send<AppFile>(HttpMethod.Put, $"storage/{Esc(id)}", JsonContent.Create(req, options: Json), ct);

    public async Task<int> MoveAsync(string[] ids, string? targetDirId, CancellationToken ct = default) =>
        (await Send<CountResponse>(HttpMethod.Post, "storage/move-many", JsonContent.Create(new { ids, fileId = targetDirId }, options: new JsonSerializerOptions(JsonSerializerDefaults.Web)), ct)).Count;

    public async Task<int> DeleteAsync(string id, CancellationToken ct = default) => (await Send<CountResponse>(HttpMethod.Delete, $"storage/{Esc(id)}", null, ct)).Count;

    public Task<StorageStatsResponse> StatsAsync(CancellationToken ct = default) => Send<StorageStatsResponse>(HttpMethod.Post, "storage/stats", null, ct);

    private static string Esc(string s) => Uri.EscapeDataString(s);

    private async Task<T> Send<T>(HttpMethod m, string path, HttpContent? body, CancellationToken ct)
    {
        using var res = await Raw(m, path, body, ct);
        return await res.Content.ReadFromJsonAsync<T>(Json, ct) ?? throw new SeyfApiException((int)res.StatusCode, "BAD_RESPONSE");
    }

    private async Task<HttpResponseMessage> Raw(HttpMethod m, string path, HttpContent? body, CancellationToken ct)
    {
        using var req = new HttpRequestMessage(m, path) { Content = body };
        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", await token(ct));
        HttpResponseMessage res;
        try
        {
            res = await http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, ct);
        }
        catch (HttpRequestException e)
        {
            // TLS failures land here too; the message names the cause, never the URL query or token.
            throw new SeyfApiException(0, "NETWORK", e.InnerException?.GetType().Name ?? e.GetType().Name);
        }
        if (res.IsSuccessStatusCode) return res;
        var code = "HTTP_" + (int)res.StatusCode;
        try
        {
            var err = await res.Content.ReadFromJsonAsync<JsonElement>(Json, ct);
            if (err.ValueKind == JsonValueKind.Object && err.TryGetProperty("error", out var e) && e.ValueKind == JsonValueKind.String) code = e.GetString()!;
        }
        catch (JsonException) { }
        catch (NotSupportedException) { }
        var status = (int)res.StatusCode;
        res.Dispose();
        throw new SeyfApiException(status, code);
    }
}

/// <summary>
/// TLS for the local stack: trust exactly one extra root (Caddy's local CA) for this client only, or the OS store when none
/// is configured. Never disables validation, never changes process-wide settings.
/// </summary>
public static class TlsTrust
{
    public static SocketsHttpHandler CreateHandler(string? caPemPath)
    {
        var h = new SocketsHttpHandler { AutomaticDecompression = DecompressionMethods.None, PooledConnectionLifetime = TimeSpan.FromMinutes(5) };
        if (string.IsNullOrEmpty(caPemPath)) return h;
        var root = X509Certificate2.CreateFromPem(File.ReadAllText(caPemPath));
        h.SslOptions = new SslClientAuthenticationOptions { RemoteCertificateValidationCallback = (_, cert, _, errors) => Validate(root, cert, errors) };
        return h;
    }

    internal static bool Validate(X509Certificate2 root, X509Certificate? cert, SslPolicyErrors errors)
    {
        if (cert is null) return false;
        // Name and presence errors are never forgiven; only "untrusted root" is re-checked against the configured CA.
        if ((errors & (SslPolicyErrors.RemoteCertificateNameMismatch | SslPolicyErrors.RemoteCertificateNotAvailable)) != 0) return false;
        if (errors == SslPolicyErrors.None) return true;
        using var chain = new X509Chain();
        chain.ChainPolicy.TrustMode = X509ChainTrustMode.CustomRootTrust;
        chain.ChainPolicy.CustomTrustStore.Add(root);
        chain.ChainPolicy.RevocationMode = X509RevocationMode.NoCheck;
        using var leaf = new X509Certificate2(cert);
        return chain.Build(leaf);
    }
}
