using Seyf.Core.Api;
using Seyf.Core.Crypto;

namespace Seyf.Core.Volume;

/// <summary>NTSTATUS values the volume returns; the WinFsp adapter passes them through unchanged.</summary>
public static class NtStatus
{
    public const int Success = 0;
    public const int InvalidParameter = unchecked((int)0xC000000D);
    public const int InvalidDeviceRequest = unchecked((int)0xC0000010);
    public const int AccessDenied = unchecked((int)0xC0000022);
    public const int ObjectNameInvalid = unchecked((int)0xC0000033);
    public const int ObjectNameNotFound = unchecked((int)0xC0000034);
    public const int ObjectNameCollision = unchecked((int)0xC0000035);
    public const int ObjectPathNotFound = unchecked((int)0xC000003A);
    public const int DataError = unchecked((int)0xC000003E);
    public const int DiskFull = unchecked((int)0xC000007F);
    public const int InsufficientResources = unchecked((int)0xC000009A);
    public const int FileIsADirectory = unchecked((int)0xC00000BA);
    public const int NotSupported = unchecked((int)0xC00000BB);
    public const int DirectoryNotEmpty = unchecked((int)0xC0000101);
    public const int NotADirectory = unchecked((int)0xC0000103);
    public const int CannotDelete = unchecked((int)0xC0000121);
    public const int IoDeviceError = unchecked((int)0xC0000185);
    public const int NetworkUnreachable = unchecked((int)0xC000023C);
    public const int FileTooLarge = unchecked((int)0xC0000904);
}

/// <summary>A refusal with a Windows status. <see cref="Reason"/> is for the tray's error list: never a name, key or content.</summary>
public sealed class FsException(int status, string reason) : Exception(reason)
{
    public int Status { get; } = status;
    public string Reason { get; } = reason;
}

public sealed record VolumeOptions
{
    public TimeSpan ListTtl { get; init; } = TimeSpan.FromSeconds(3);
    public long ChunkCacheBytes { get; init; } = 64L * 1024 * 1024;
    /// <summary>Largest existing file that may be opened for writing (it is re-encrypted whole on save).</summary>
    public long MaxEditBytes { get; init; } = 1024L * 1024 * 1024;
}

/// <summary>A file or folder as Explorer sees it. <see cref="Id"/> is the server UUID (the node id).</summary>
public sealed class Node
{
    public required string Id { get; set; }
    public required string? ParentId { get; set; }
    /// <summary>Name shown in Explorer: the decrypted name, made valid for Windows if needed.</summary>
    public required string Name { get; set; }
    public required bool IsDir { get; init; }
    public long Size { get; set; }
    public DateTimeOffset Created { get; set; }
    public DateTimeOffset Modified { get; set; }
    public byte[]? Key { get; set; }
    public bool Readable => Key is not null;
    public bool Finished { get; set; } = true;
    public int Chunks { get; set; } = 1;
    /// <summary>Created in Explorer and not uploaded yet: lives only in this process until the first close.</summary>
    public bool Pending { get; set; }
    /// <summary>Plaintext being edited, shared by every open handle; wiped when the last handle closes.</summary>
    public PlainBuffer? Local { get; set; }
    public bool Dirty { get; set; }
    public int OpenCount;
    public object Gate { get; } = new();
    public bool IsRoot => Id.Length == 0;
}

/// <summary>An open file or folder. Writes go to the node's <see cref="Node.Local"/> buffer and are uploaded on flush or close.</summary>
public sealed class FileHandle(Node node)
{
    public Node Node { get; } = node;
    public bool DeleteOnClose { get; set; }
    public bool Closed { get; set; }
}

/// <summary>
/// Seyf "My files" as a file system: path → node map per folder, decrypt on read, encrypt on save. Talks to the server only
/// through <see cref="IStorageApi"/>; plaintext and keys stay in this process.
/// </summary>
public sealed class SeyfVolume : IDisposable
{
    private readonly IStorageApi _api;
    private readonly IdentityKeys _keys;
    private readonly VolumeOptions _opt;
    private readonly byte[] _searchKey;
    private readonly ChunkCache _cache;
    private readonly SemaphoreSlim _meta = new(1, 1);
    private readonly Dictionary<string, (List<Node> Children, DateTime At)> _dirs = new(StringComparer.Ordinal);
    private (StorageStatsResponse Stats, DateTime At)? _stats;
    private volatile bool _disposed;

    public Node Root { get; } = new() { Id = "", ParentId = null, Name = "", IsDir = true };

    public SeyfVolume(IStorageApi api, IdentityKeys keys, VolumeOptions? options = null)
    {
        _api = api;
        _keys = keys;
        _opt = options ?? new VolumeOptions();
        _searchKey = DriveCrypto.SearchKey(keys.XSk);
        _cache = new ChunkCache(_opt.ChunkCacheBytes);
    }

    public long CachedPlaintextBytes => _cache.Bytes;

    /* ---------------- lookup ---------------- */

    public static string[] Split(string path) => path.Split('\\', StringSplitOptions.RemoveEmptyEntries);

    public async Task<Node?> ResolveAsync(string path, CancellationToken ct = default)
    {
        Alive();
        var node = Root;
        foreach (var part in Split(path))
        {
            if (!node.IsDir) return null;
            var kids = await ChildrenAsync(node, ct);
            var next = kids.FirstOrDefault(k => string.Equals(k.Name, part, StringComparison.OrdinalIgnoreCase));
            if (next is null) return null;
            node = next;
        }
        return node;
    }

    public async Task<Node> RequireAsync(string path, CancellationToken ct = default) =>
        await ResolveAsync(path, ct) ?? throw new FsException(NtStatus.ObjectNameNotFound, "not found");

    public async Task<IReadOnlyList<Node>> ChildrenAsync(Node dir, CancellationToken ct = default)
    {
        Alive();
        if (!dir.IsDir) throw new FsException(NtStatus.NotADirectory, "not a folder");
        var key = dir.Id;
        await _meta.WaitAsync(ct);
        try
        {
            if (_dirs.TryGetValue(key, out var hit) && DateTime.UtcNow - hit.At < _opt.ListTtl) return hit.Children.ToList();
            StorageListResponse r;
            try { r = await _api.ListAsync(dir.IsRoot ? null : dir.Id, ct); }
            catch (SeyfApiException e) { throw Map(e); }
            var fresh = Decode(r.Children, dir.IsRoot ? null : dir.Id);
            // Keep identities stable (open handles hold Node objects) and keep local pending files.
            var old = hit.Children ?? [];
            var byId = old.ToDictionary(n => n.Id);
            var merged = new List<Node>();
            foreach (var f in fresh)
            {
                if (byId.TryGetValue(f.Id, out var o))
                {
                    o.Name = f.Name;
                    o.Size = f.Size;
                    o.Modified = f.Modified;
                    o.Finished = f.Finished;
                    o.Chunks = f.Chunks;
                    o.Key ??= f.Key;
                    merged.Add(o);
                }
                else merged.Add(f);
            }
            merged.AddRange(old.Where(n => n.Pending && merged.All(m => m.Id != n.Id)));
            _dirs[key] = (merged, DateTime.UtcNow);
            return merged.ToList();
        }
        finally
        {
            _meta.Release();
        }
    }

    private List<Node> Decode(AppFile[] files, string? parentId)
    {
        var nodes = new List<Node>();
        foreach (var f in files)
        {
            var isDir = f.Mime == DriveCrypto.DirMime;
            byte[]? key = null;
            string? name = null;
            try
            {
                if (f.Cipher != DriveCrypto.Cipher) throw new CryptographicFailure("unsupported cipher");
                key = DriveCrypto.OpenFileKey(f.EncryptedKey, f.Id, _keys.XPk, _keys.XSk);
                name = DriveCrypto.DecryptName(f.EncryptedName, key, f.Id);
            }
            catch (Exception e) when (e is CryptographicFailure or ArgumentException or FormatException)
            {
                if (key is not null) Sodium.Zero(key);
                key = null;
            }
            nodes.Add(new Node
            {
                Id = f.Id,
                ParentId = parentId,
                Name = name is null ? $"Unreadable {(isDir ? "folder" : "file")} {f.Id[..8]}" : WindowsName(name),
                IsDir = isDir,
                Size = isDir ? 0 : f.Size ?? 0,
                Created = f.CreatedAt,
                Modified = f.FileModifiedAt,
                Key = key,
                Finished = isDir || f.FinishedUploadAt is not null,
                Chunks = f.Chunks ?? 1,
            });
        }
        // Windows names are case-insensitive; the server's are not. Later duplicates get the id as a suffix.
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var n in nodes.OrderBy(n => n.Created))
        {
            if (!seen.Add(n.Name))
            {
                var ext = Path.GetExtension(n.Name);
                n.Name = $"{Path.GetFileNameWithoutExtension(n.Name)} ({n.Id[..8]}){ext}";
                seen.Add(n.Name);
            }
        }
        return nodes;
    }

    private static readonly HashSet<string> Reserved = new(
        ["CON", "PRN", "AUX", "NUL", .. Enumerable.Range(1, 9).SelectMany(i => new[] { $"COM{i}", $"LPT{i}" })], StringComparer.OrdinalIgnoreCase);

    /// <summary>Characters Windows forbids are shown as their full-width look-alikes; trailing dots and spaces are kept visible.</summary>
    public static string WindowsName(string name)
    {
        var chars = name.Select(c => c switch
        {
            '<' => '＜', '>' => '＞', ':' => '：', '"' => '＂', '/' => '／', '\\' => '＼', '|' => '｜', '?' => '？', '*' => '＊',
            < ' ' => '�',
            _ => c,
        }).ToArray();
        var s = new string(chars);
        if (s.EndsWith('.') || s.EndsWith(' ')) s = s[..^1] + (s[^1] == '.' ? '．' : ' ');
        // CON, NUL, COM1, LPT1 ... (with or without an extension) name devices, not files: show the first letter full-width.
        var stem = s.Split('.')[0].TrimEnd();
        if (Reserved.Contains(stem) && char.IsAsciiLetter(s[0])) s = (char)(char.ToUpperInvariant(s[0]) + 0xFEE0) + s[1..];
        if (s.Length > 255) s = s[..250] + "…" + s[^4..];
        return s;
    }

    /* ---------------- open, create ---------------- */

    public FileHandle Open(Node node)
    {
        Interlocked.Increment(ref node.OpenCount);
        return new FileHandle(node);
    }

    /// <summary>Creates a folder on the server now, or a file locally (uploaded on first close).</summary>
    public async Task<FileHandle> CreateAsync(string path, bool isDir, CancellationToken ct = default)
    {
        Alive();
        var parts = Split(path);
        if (parts.Length == 0) throw new FsException(NtStatus.ObjectNameCollision, "root exists");
        var name = parts[^1];
        ValidateName(name);
        var parent = await ResolveAsync(string.Join('\\', parts[..^1]), ct) ?? throw new FsException(NtStatus.ObjectPathNotFound, "parent missing");
        if (!parent.IsDir) throw new FsException(NtStatus.NotADirectory, "parent is a file");
        var kids = await ChildrenAsync(parent, ct);
        if (kids.Any(k => string.Equals(k.Name, name, StringComparison.OrdinalIgnoreCase))) throw new FsException(NtStatus.ObjectNameCollision, "exists");
        var parentId = parent.IsRoot ? null : parent.Id;
        var id = Enc.RandomUuidV4();
        var key = DriveCrypto.GenerateFileKey();
        var now = DateTimeOffset.UtcNow;
        Node node;
        if (isDir)
        {
            try
            {
                var f = await _api.CreateAsync(new CreateStorageRequest(id, DriveCrypto.SealFileKey(key, id, _keys.XPk), DriveCrypto.NameHash(name, _searchKey),
                    DriveCrypto.EncryptName(name, key, id), DriveCrypto.SearchTokens(name, _searchKey), DriveCrypto.DirMime, null, null, parentId, now), ct);
                if (f.Id != id) throw new FsException(NtStatus.IoDeviceError, "server changed the id");
                node = new Node { Id = id, ParentId = parentId, Name = name, IsDir = true, Created = f.CreatedAt, Modified = now, Key = key };
            }
            catch (SeyfApiException e)
            {
                Sodium.Zero(key);
                throw Map(e);
            }
        }
        else
        {
            node = new Node { Id = id, ParentId = parentId, Name = name, IsDir = false, Created = now, Modified = now, Key = key, Pending = true, Local = new PlainBuffer(), Dirty = true };
        }
        await AddChild(parent, node, ct);
        return Open(node);
    }

    /* ---------------- read ---------------- */

    /// <summary>Reads plaintext at <paramref name="offset"/>. Every chunk must authenticate; a failure returns no bytes.</summary>
    public async Task<int> ReadAsync(FileHandle h, long offset, Memory<byte> into, CancellationToken ct = default)
    {
        Alive();
        var n = h.Node;
        if (n.IsDir) throw new FsException(NtStatus.FileIsADirectory, "folder");
        lock (n.Gate)
        {
            if (n.Local is { } local) return local.Read(offset, into.Span);
        }
        if (!n.Readable) throw new FsException(NtStatus.AccessDenied, "key does not open");
        if (!n.Finished) throw new FsException(NtStatus.IoDeviceError, "upload not finished");
        if (offset >= n.Size || into.Length == 0) return 0;
        var want = (int)Math.Min(into.Length, n.Size - offset);
        var total = DriveCrypto.ChunkCount(n.Size);
        var done = 0;
        while (done < want)
        {
            var pos = offset + done;
            var idx = (int)(pos / DriveCrypto.ChunkSize);
            var at = (int)(pos % DriveCrypto.ChunkSize);
            var dest = into.Slice(done, Math.Min(want - done, DriveCrypto.ChunkSize - at));
            if (!_cache.TryCopy(n.Id, idx, at, dest.Span, out var got))
            {
                var plain = await FetchChunk(n, idx, total, ct);
                got = Math.Min(dest.Length, plain.Length - at);
                plain.AsSpan(at, got).CopyTo(dest.Span);
                _cache.Put(n.Id, idx, plain);
                if (plain.Length > _opt.ChunkCacheBytes) Sodium.Zero(plain);
            }
            if (got <= 0) throw new FsException(NtStatus.DataError, "short chunk");
            done += got;
        }
        return done;
    }

    private async Task<byte[]> FetchChunk(Node n, int idx, int total, CancellationToken ct)
    {
        byte[] cipher;
        try { cipher = await _api.DownloadChunkAsync(n.Id, idx, ct); }
        catch (SeyfApiException e) { throw Map(e); }
        byte[] plain;
        try
        {
            plain = DriveCrypto.DecryptChunk(cipher, n.Key!, n.Id, idx, total);
        }
        catch (Exception e) when (e is CryptographicFailure or ArgumentException)
        {
            throw new FsException(NtStatus.DataError, "chunk does not authenticate");
        }
        // The stored size is server metadata: a chunk of the wrong length (truncation, reordering) is refused too.
        var expected = idx < total - 1 ? DriveCrypto.ChunkSize : (int)(n.Size - (long)(total - 1) * DriveCrypto.ChunkSize);
        if (plain.Length != expected)
        {
            Sodium.Zero(plain);
            throw new FsException(NtStatus.DataError, "chunk has the wrong length");
        }
        return plain;
    }

    /* ---------------- write ---------------- */

    public async Task WriteAsync(FileHandle h, long offset, ReadOnlyMemory<byte> data, CancellationToken ct = default)
    {
        Alive();
        await EnsureBuffer(h.Node, keepContent: true, ct);
        var n = h.Node;
        lock (n.Gate)
        {
            if (offset + data.Length > _opt.MaxEditBytes) throw new FsException(NtStatus.FileTooLarge, "too large to edit");
            n.Local!.Write(offset, data.Span);
            n.Dirty = true;
            n.Size = n.Local.Length;
            n.Modified = DateTimeOffset.UtcNow;
        }
    }

    public async Task SetSizeAsync(FileHandle h, long size, CancellationToken ct = default)
    {
        Alive();
        if (h.Node.IsDir) throw new FsException(NtStatus.FileIsADirectory, "folder");
        var n = h.Node;
        if (n.Local is null && size == n.Size) return;
        if (size > _opt.MaxEditBytes) throw new FsException(NtStatus.FileTooLarge, "too large to edit");
        await EnsureBuffer(n, keepContent: size != 0, ct);
        lock (n.Gate)
        {
            n.Local!.SetLength(size);
            n.Dirty = true;
            n.Size = size;
            n.Modified = DateTimeOffset.UtcNow;
        }
    }

    /// <summary>Overwrite/supersede on open: start from an empty buffer without downloading the old content.</summary>
    public async Task TruncateOnOpenAsync(FileHandle h, CancellationToken ct = default) => await SetSizeAsync(h, 0, ct);

    private async Task EnsureBuffer(Node n, bool keepContent, CancellationToken ct)
    {
        if (n.IsDir) throw new FsException(NtStatus.FileIsADirectory, "folder");
        if (n.Local is not null) return;
        if (!n.Readable) throw new FsException(NtStatus.AccessDenied, "key does not open");
        var buf = new PlainBuffer();
        if (keepContent && n.Size > 0)
        {
            if (n.Size > _opt.MaxEditBytes) throw new FsException(NtStatus.FileTooLarge, "too large to edit");
            if (!n.Finished) throw new FsException(NtStatus.IoDeviceError, "upload not finished");
            var tmp = new byte[DriveCrypto.ChunkSize];
            try
            {
                for (long at = 0; at < n.Size;)
                {
                    var got = await ReadAsync(new FileHandle(n), at, tmp, ct);
                    buf.Write(at, tmp.AsSpan(0, got));
                    at += got;
                }
            }
            catch
            {
                buf.Dispose();
                throw;
            }
            finally
            {
                Sodium.Zero(tmp);
            }
        }
        lock (n.Gate)
        {
            if (n.Local is null) n.Local = buf;
            else buf.Dispose();
        }
    }

    /// <summary>Encrypts and uploads a dirty buffer. Existing files are replaced as a new id: upload, delete the old one, rename.</summary>
    public async Task FlushAsync(FileHandle h, CancellationToken ct = default)
    {
        Alive();
        var n = h.Node;
        if (!n.Dirty || n.Local is null) return;
        var parentId = n.ParentId;
        if (n.Pending)
        {
            await UploadAsync(n.Id, n.Name, n.Key!, n.Local, parentId, n.Modified, ct);
            n.Pending = false;
        }
        else
        {
            var newId = Enc.RandomUuidV4();
            var newKey = DriveCrypto.GenerateFileKey();
            var temp = $".seyf-saving-{newId[..8]}";
            await UploadAsync(newId, temp, newKey, n.Local, parentId, n.Modified, ct);
            try
            {
                await _api.DeleteAsync(n.Id, ct);
                _cache.Invalidate(n.Id);
                await _api.RenameAsync(newId, NameFields(n.Name, newKey, newId), ct);
            }
            catch (SeyfApiException e)
            {
                throw Map(e);
            }
            if (n.Key is not null) Sodium.Zero(n.Key);
            n.Id = newId;
            n.Key = newKey;
        }
        n.Size = n.Local.Length;
        n.Chunks = DriveCrypto.ChunkCount(n.Size);
        n.Finished = true;
        n.Dirty = false;
        Touch(parentId);
    }

    private async Task UploadAsync(string id, string name, byte[] key, PlainBuffer data, string? parentId, DateTimeOffset modified, CancellationToken ct)
    {
        var total = DriveCrypto.ChunkCount(data.Length);
        try
        {
            var f = await _api.CreateAsync(new CreateStorageRequest(id, DriveCrypto.SealFileKey(key, id, _keys.XPk), DriveCrypto.NameHash(name, _searchKey),
                DriveCrypto.EncryptName(name, key, id), DriveCrypto.SearchTokens(name, _searchKey), MimeOf(name), data.Length, total, parentId, modified), ct);
            if (f.Id != id) throw new FsException(NtStatus.IoDeviceError, "server changed the id");
        }
        catch (SeyfApiException e)
        {
            throw Map(e);
        }
        try
        {
            for (var i = 0; i < total; i++)
            {
                var cipher = DriveCrypto.EncryptChunk(data.Chunk(i), key, id, i, total);
                await _api.UploadChunkAsync(id, i, cipher, ct);
            }
        }
        catch (Exception e)
        {
            // Never leave a half file behind under the real name.
            try { await _api.DeleteAsync(id, CancellationToken.None); } catch (SeyfApiException) { }
            throw e is SeyfApiException a ? Map(a) : e;
        }
    }

    /* ---------------- rename, delete ---------------- */

    public async Task RenameAsync(string from, string to, bool replace, CancellationToken ct = default)
    {
        Alive();
        var node = await RequireAsync(from, ct);
        if (node.IsRoot) throw new FsException(NtStatus.AccessDenied, "root");
        var parts = Split(to);
        var newName = parts[^1];
        ValidateName(newName);
        var newParent = await ResolveAsync(string.Join('\\', parts[..^1]), ct) ?? throw new FsException(NtStatus.ObjectPathNotFound, "target folder missing");
        if (!newParent.IsDir) throw new FsException(NtStatus.NotADirectory, "target is a file");
        for (var p = newParent; node.IsDir && p is not null && !p.IsRoot; p = p.ParentId is null ? null : await FindDir(p.ParentId, ct))
            if (p.Id == node.Id) throw new FsException(NtStatus.InvalidParameter, "into itself");
        var target = (await ChildrenAsync(newParent, ct)).FirstOrDefault(k => string.Equals(k.Name, newName, StringComparison.OrdinalIgnoreCase));
        if (target is not null && target.Id != node.Id)
        {
            if (!replace) throw new FsException(NtStatus.ObjectNameCollision, "exists");
            if (target.IsDir) throw new FsException(NtStatus.AccessDenied, "cannot replace a folder");
            await DeleteNodeAsync(target, ct);
        }
        var newParentId = newParent.IsRoot ? null : newParent.Id;
        var oldParentId = node.ParentId;
        if (!node.Pending)
        {
            if (!node.Readable) throw new FsException(NtStatus.AccessDenied, "key does not open");
            try
            {
                if (newParentId != oldParentId) await _api.MoveAsync([node.Id], newParentId, ct);
                if (!string.Equals(node.Name, newName, StringComparison.Ordinal)) await _api.RenameAsync(node.Id, NameFields(newName, node.Key!, node.Id), ct);
            }
            catch (SeyfApiException e)
            {
                throw Map(e);
            }
        }
        await _meta.WaitAsync(ct);
        try
        {
            if (_dirs.TryGetValue(oldParentId ?? "", out var o)) o.Children.Remove(node);
            node.Name = newName;
            node.ParentId = newParentId;
            if (_dirs.TryGetValue(newParentId ?? "", out var nw) && !nw.Children.Contains(node)) nw.Children.Add(node);
        }
        finally
        {
            _meta.Release();
        }
        Touch(oldParentId);
        Touch(newParentId);
    }

    public async Task<int> CanDeleteAsync(Node n, CancellationToken ct = default)
    {
        if (n.IsRoot) return NtStatus.AccessDenied;
        if (n.IsDir && (await ChildrenAsync(n, ct)).Count > 0) return NtStatus.DirectoryNotEmpty;
        return NtStatus.Success;
    }

    public async Task DeleteNodeAsync(Node n, CancellationToken ct = default)
    {
        Alive();
        if (!n.Pending)
        {
            try { await _api.DeleteAsync(n.Id, ct); }
            catch (SeyfApiException e) when (e.Status == 404) { }
            catch (SeyfApiException e) { throw Map(e); }
        }
        _cache.Invalidate(n.Id);
        lock (n.Gate)
        {
            n.Local?.Dispose();
            n.Local = null;
            n.Dirty = false;
        }
        n.Pending = false;
        await _meta.WaitAsync(ct);
        try
        {
            if (_dirs.TryGetValue(n.ParentId ?? "", out var d)) d.Children.Remove(n);
            _dirs.Remove(n.Id);
        }
        finally
        {
            _meta.Release();
        }
        if (n.Key is not null) Sodium.Zero(n.Key);
        n.Key = null;
    }

    /// <summary>Close: upload if dirty, delete if marked, then wipe this handle's plaintext.</summary>
    public async Task CloseAsync(FileHandle h, CancellationToken ct = default)
    {
        if (h.Closed) return;
        h.Closed = true;
        var n = h.Node;
        try
        {
            if (h.DeleteOnClose) await DeleteNodeAsync(n, ct);
            else if (n.Dirty) await FlushAsync(h, ct);
        }
        finally
        {
            if (Interlocked.Decrement(ref n.OpenCount) <= 0)
            {
                lock (n.Gate)
                {
                    // A pending file that never uploaded is dropped with its last handle (the upload already failed loudly).
                    if (!n.Dirty)
                    {
                        n.Local?.Dispose();
                        n.Local = null;
                    }
                }
            }
        }
    }

    /* ---------------- volume ---------------- */

    public async Task<(long Total, long Free)> SpaceAsync(CancellationToken ct = default)
    {
        Alive();
        if (_stats is not { } s || DateTime.UtcNow - s.At > TimeSpan.FromSeconds(30))
        {
            try { _stats = (await _api.StatsAsync(ct), DateTime.UtcNow); }
            catch (SeyfApiException) { _stats ??= (new StorageStatsResponse(0, 0), DateTime.UtcNow); }
        }
        var st = _stats!.Value.Stats;
        var total = st.Quota > 0 ? st.Quota : 1L << 40;
        return (total, Math.Max(0, total - st.UsedSpace));
    }

    /// <summary>Lock or unmount: wipe every key and every cached or buffered plaintext byte held by the volume.</summary>
    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        _cache.Dispose();
        foreach (var (children, _) in _dirs.Values)
        {
            foreach (var n in children)
            {
                if (n.Key is not null) Sodium.Zero(n.Key);
                n.Key = null;
                n.Local?.Dispose();
                n.Local = null;
            }
        }
        _dirs.Clear();
        Sodium.Zero(_searchKey);
    }

    /* ---------------- helpers ---------------- */

    private void Alive()
    {
        if (_disposed) throw new FsException(NtStatus.AccessDenied, "locked");
    }

    private async Task AddChild(Node parent, Node node, CancellationToken ct)
    {
        await _meta.WaitAsync(ct);
        try
        {
            if (_dirs.TryGetValue(parent.Id, out var d)) d.Children.Add(node);
            if (node.IsDir) _dirs[node.Id] = ([], DateTime.UtcNow);
        }
        finally
        {
            _meta.Release();
        }
    }

    private async Task<Node?> FindDir(string id, CancellationToken ct)
    {
        await _meta.WaitAsync(ct);
        try
        {
            return _dirs.Values.SelectMany(d => d.Children).FirstOrDefault(n => n.Id == id);
        }
        finally
        {
            _meta.Release();
        }
    }

    /// <summary>Forces the next listing of <paramref name="dir"/> to ask the server (a Refresh button).</summary>
    public void Invalidate(Node dir) => Touch(dir.IsRoot ? null : dir.Id);

    /// <summary>Marks a folder listing stale so the next lookup sees the server's view (other clients' changes).</summary>
    private void Touch(string? dirId)
    {
        _meta.Wait();
        try
        {
            if (_dirs.TryGetValue(dirId ?? "", out var d)) _dirs[dirId ?? ""] = (d.Children, DateTime.MinValue);
        }
        finally
        {
            _meta.Release();
        }
    }

    private RenameStorageRequest NameFields(string name, byte[] key, string id) =>
        new(DriveCrypto.NameHash(name, _searchKey), DriveCrypto.EncryptName(name, key, id), DriveCrypto.SearchTokens(name, _searchKey));

    private static void ValidateName(string name)
    {
        if (name.Length == 0 || name is "." or "..") throw new FsException(NtStatus.ObjectNameInvalid, "bad name");
        try
        {
            if (Enc.Utf8(name).Length > DriveCrypto.NameMax) throw new FsException(NtStatus.ObjectNameInvalid, "name too long");
        }
        catch (System.Text.EncoderFallbackException)
        {
            throw new FsException(NtStatus.ObjectNameInvalid, "bad name");
        }
    }

    public static FsException Map(SeyfApiException e) => e.Status switch
    {
        0 => new FsException(NtStatus.NetworkUnreachable, "server unreachable"),
        400 => new FsException(NtStatus.InvalidParameter, $"refused ({e.Code})"),
        401 or 403 => new FsException(NtStatus.AccessDenied, "not signed in"),
        404 or 410 => new FsException(NtStatus.ObjectNameNotFound, "not found"),
        409 => new FsException(NtStatus.ObjectNameCollision, "name collision"),
        413 or 422 => new FsException(NtStatus.DiskFull, "quota full"),
        429 => new FsException(NtStatus.InsufficientResources, "rate limited"),
        _ => new FsException(NtStatus.IoDeviceError, $"server error {e.Status}"),
    };

    private static readonly Dictionary<string, string> Mimes = new(StringComparer.OrdinalIgnoreCase)
    {
        [".txt"] = "text/plain", [".md"] = "text/markdown", [".csv"] = "text/csv", [".json"] = "application/json", [".pdf"] = "application/pdf",
        [".png"] = "image/png", [".jpg"] = "image/jpeg", [".jpeg"] = "image/jpeg", [".gif"] = "image/gif", [".svg"] = "image/svg+xml",
        [".zip"] = "application/zip", [".docx"] = "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        [".xlsx"] = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        [".pptx"] = "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    };

    public static string MimeOf(string name) => Mimes.TryGetValue(Path.GetExtension(name), out var m) ? m : "application/octet-stream";
}
