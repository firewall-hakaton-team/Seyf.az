using System.Collections.Concurrent;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;


namespace Seyf.Core.Api;

/// <summary>
/// In-memory server (tests and the desktop app's offline demo) with the rules of apps/api/src/storage (ids, name-hash uniqueness per folder, chunk checksums and ranges,
/// completion on the last chunk, recursive delete, quota). It holds only what the real server would: ciphertext and hashes.
/// </summary>
public sealed class InMemoryStorageApi : IStorageApi
{
    public sealed class Row
    {
        public required CreateStorageRequest Req;
        public required DateTimeOffset CreatedAt;
        public DateTimeOffset? Finished;
        public string NameHash = "";
        public string EncryptedName = "";
        public string? Parent;
        public readonly ConcurrentDictionary<int, byte[]> Chunks = new();
    }

    public readonly ConcurrentDictionary<string, Row> Rows = new();
    public readonly List<string> RequestLog = [];
    public long Quota = 10L * 1024 * 1024 * 1024;
    public Func<string, int, byte[], byte[]>? TamperDownload;
    private readonly object _lock = new();

    private static SeyfApiException E(int s, string c) => new(s, c);

    private void Log(string what, object? body = null)
    {
        lock (_lock) RequestLog.Add(body is null ? what : what + " " + JsonSerializer.Serialize(body, SeyfApi.Json));
    }

    private AppFile View(string id, Row r) => new(id, true, r.Req.EncryptedKey, r.EncryptedName, r.NameHash, r.Req.Mime, r.Req.Size, r.Req.Chunks,
        r.Req.Mime == "dir" ? null : r.Chunks.Count, r.Parent, "seyf-drive-v1", null, r.Req.FileModifiedAt ?? r.CreatedAt, r.CreatedAt, r.Finished,
        r.Chunks.Keys.Order().ToArray());

    public Task<StorageListResponse> ListAsync(string? dirId, CancellationToken ct = default)
    {
        Log($"GET /storage?dirId={dirId}");
        lock (_lock)
        {
            if (dirId is not null && (!Rows.TryGetValue(dirId, out var d) || d.Req.Mime != "dir")) throw E(404, "NOT_FOUND");
            return Task.FromResult(new StorageListResponse([], Rows.Where(kv => kv.Value.Parent == dirId).Select(kv => View(kv.Key, kv.Value)).ToArray()));
        }
    }

    public Task<AppFile> MetadataAsync(string id, CancellationToken ct = default)
    {
        lock (_lock) return Task.FromResult(Rows.TryGetValue(id, out var r) ? View(id, r) : throw E(404, "NOT_FOUND"));
    }

    /// <summary>
    /// The request as the real client sends it (SeyfApi.Json), checked against CreateStorageDto in
    /// apps/api/src/storage/storage.dto.ts (forbidNonWhitelisted: an unknown field is refused too). Keep in step.
    /// </summary>
    internal static bool WireValid(CreateStorageRequest req)
    {
        static bool M(JsonElement e, string pattern) =>
            e.ValueKind == JsonValueKind.String && System.Text.RegularExpressions.Regex.IsMatch(e.GetString()!, pattern);
        const string uuid = "^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$";
        const string hex = "^[0-9a-f]{16,128}$";
        using var doc = JsonDocument.Parse(JsonSerializer.Serialize(req, SeyfApi.Json));
        foreach (var p in doc.RootElement.EnumerateObject())
        {
            var ok = p.Name switch
            {
                "id" => M(p.Value, uuid),
                "encryptedKey" => p.Value.ValueKind == JsonValueKind.String && p.Value.GetString()!.Length <= 4 * ((1024 + 2) / 3),
                "nameHash" => M(p.Value, hex),
                "encryptedName" => p.Value.ValueKind == JsonValueKind.String && p.Value.GetString()!.Length <= 4 * ((4096 + 2) / 3),
                "searchTokens" => p.Value.ValueKind == JsonValueKind.Array && p.Value.GetArrayLength() <= 256
                                  && p.Value.EnumerateArray().All(t => M(t, "^[0-9a-f]{16,128}:[1-9][0-9]{0,3}$")),
                "mime" => M(p.Value, @"^(?:dir|[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,126}/[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,126})$"),
                "size" => p.Value.ValueKind == JsonValueKind.Number && p.Value.TryGetInt64(out var s) && s >= 0,
                "chunks" => p.Value.ValueKind == JsonValueKind.Number && p.Value.TryGetInt32(out var c) && c >= 1,
                "fileId" => p.Value.ValueKind == JsonValueKind.Null || M(p.Value, uuid),
                "fileModifiedAt" => M(p.Value, @"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$"),
                "sha256" => M(p.Value, "^[0-9a-f]{32,128}$"),
                _ => false,
            };
            if (!ok) return false;
        }
        return true;
    }

    public Task<AppFile> CreateAsync(CreateStorageRequest req, CancellationToken ct = default)
    {
        Log("POST /storage", req);
        if (!WireValid(req)) throw E(400, "VALIDATION");
        lock (_lock)
        {
            if (!Crypto.Enc.IsUuid(req.Id)) throw E(400, "VALIDATION");
            if (req.Mime == "dir" ? req.Size is not null || req.Chunks is not null : req.Size is null || req.Chunks != Math.Max(1, (req.Size.Value + 4194303) / 4194304))
                throw E(400, "VALIDATION");
            if (req.FileId is not null && (!Rows.TryGetValue(req.FileId, out var p) || p.Req.Mime != "dir")) throw E(404, "NOT_FOUND");
            if (Rows.ContainsKey(req.Id) || Rows.Values.Any(r => r.Parent == req.FileId && r.NameHash == req.NameHash)) throw E(409, "CONFLICT");
            if (Rows.Values.Sum(r => r.Req.Size ?? 0) + (req.Size ?? 0) > Quota) throw E(422, "UNPROCESSABLE");
            var row = new Row { Req = req, CreatedAt = DateTimeOffset.UtcNow, NameHash = req.NameHash, EncryptedName = req.EncryptedName, Parent = req.FileId };
            if (req.Mime == "dir") row.Finished = row.CreatedAt;
            Rows[req.Id] = row;
            return Task.FromResult(View(req.Id, row));
        }
    }

    public Task<AppFile> UploadChunkAsync(string id, int chunk, byte[] cipher, CancellationToken ct = default)
    {
        Log($"POST /storage/{id}?chunk={chunk} ({cipher.Length} bytes)");
        lock (_lock)
        {
            if (!Rows.TryGetValue(id, out var r)) throw E(404, "NOT_FOUND");
            if (r.Req.Mime == "dir" || chunk < 0 || chunk >= r.Req.Chunks) throw E(400, "VALIDATION");
            if (cipher.Length < 1 || cipher.Length > 4194304 + 40) throw E(400, "VALIDATION");
            if (!r.Chunks.TryAdd(chunk, (byte[])cipher.Clone())) throw E(409, "CONFLICT");
            if (r.Chunks.Count == r.Req.Chunks) r.Finished = DateTimeOffset.UtcNow;
            return Task.FromResult(View(id, r));
        }
    }

    public Task<byte[]> DownloadChunkAsync(string id, int chunk, CancellationToken ct = default)
    {
        Log($"GET /storage/{id}?chunk={chunk}");
        lock (_lock)
        {
            if (!Rows.TryGetValue(id, out var r) || !r.Chunks.TryGetValue(chunk, out var c)) throw E(404, "NOT_FOUND");
            var copy = (byte[])c.Clone();
            return Task.FromResult(TamperDownload?.Invoke(id, chunk, copy) ?? copy);
        }
    }

    public Task<AppFile> RenameAsync(string id, RenameStorageRequest req, CancellationToken ct = default)
    {
        Log($"PUT /storage/{id}", req);
        lock (_lock)
        {
            if (!Rows.TryGetValue(id, out var r)) throw E(404, "NOT_FOUND");
            if (Rows.Any(kv => kv.Key != id && kv.Value.Parent == r.Parent && kv.Value.NameHash == req.NameHash)) throw E(409, "CONFLICT");
            r.NameHash = req.NameHash;
            r.EncryptedName = req.EncryptedName;
            return Task.FromResult(View(id, r));
        }
    }

    public Task<int> MoveAsync(string[] ids, string? targetDirId, CancellationToken ct = default)
    {
        Log($"POST /storage/move-many -> {targetDirId}");
        lock (_lock)
        {
            if (targetDirId is not null && (!Rows.TryGetValue(targetDirId, out var t) || t.Req.Mime != "dir")) throw E(404, "NOT_FOUND");
            foreach (var id in ids)
            {
                var r = Rows[id];
                if (Rows.Any(kv => kv.Key != id && kv.Value.Parent == targetDirId && kv.Value.NameHash == r.NameHash)) throw E(409, "CONFLICT");
                r.Parent = targetDirId;
            }
            return Task.FromResult(ids.Length);
        }
    }

    public Task<int> DeleteAsync(string id, CancellationToken ct = default)
    {
        Log($"DELETE /storage/{id}");
        lock (_lock)
        {
            if (!Rows.ContainsKey(id)) throw E(404, "NOT_FOUND");
            var n = 0;
            void Del(string x)
            {
                foreach (var c in Rows.Where(kv => kv.Value.Parent == x).Select(kv => kv.Key).ToList()) Del(c);
                if (Rows.TryRemove(x, out _)) n++;
            }
            Del(id);
            return Task.FromResult(n);
        }
    }

    public Task<StorageStatsResponse> StatsAsync(CancellationToken ct = default)
    {
        lock (_lock) return Task.FromResult(new StorageStatsResponse(Rows.Values.Sum(r => r.Req.Size ?? 0), Quota));
    }

    /// <summary>Everything the server stored or was sent, as one string, for blindness checks.</summary>
    public string Everything()
    {
        lock (_lock)
        {
            var sb = new StringBuilder();
            foreach (var l in RequestLog) sb.AppendLine(l);
            foreach (var (id, r) in Rows)
            {
                sb.AppendLine(JsonSerializer.Serialize(View(id, r), SeyfApi.Json));
                foreach (var c in r.Chunks.Values) sb.AppendLine(Encoding.Latin1.GetString(c));
            }
            return sb.ToString();
        }
    }

    public static string Sha(byte[] b) => Convert.ToHexString(SHA256.HashData(b));
}
