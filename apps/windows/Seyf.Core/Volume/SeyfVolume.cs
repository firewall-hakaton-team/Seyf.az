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
public sealed class FsException(int status, string reason, Exception? inner = null) : Exception(reason, inner)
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
    /// <summary>Bumped (under <see cref="Gate"/>) on every change to <see cref="Local"/>; a save only marks clean the version it uploaded.</summary>
    internal long Generation;
    /// <summary>Serialises save, rename and delete of this node (they change its server id or name).</summary>
    internal SemaphoreSlim SaveLock { get; } = new(1, 1);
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
/// Thread-safe: the folder map is guarded by a short in-memory lock that is never held across network calls; each node's
/// buffer and key by <see cref="Node.Gate"/>. Lock order is folder map, then node gate.
/// After <see cref="Dispose"/> every operation throws <see cref="ObjectDisposedException"/> with the message "Seyf is locked."
/// (an <see cref="InvalidOperationException"/>).
/// </summary>
public sealed class SeyfVolume : IDisposable
{
    private readonly IStorageApi _api;
    private readonly IdentityKeys _keys;
    private readonly VolumeOptions _opt;
    private readonly byte[] _searchKey;
    private readonly ChunkCache _cache;
    private readonly object _meta = new();
    private readonly System.Collections.Concurrent.ConcurrentDictionary<string, byte> _orphans = new(); // ids of half uploads to delete
    private readonly Dictionary<string, (List<Node> Children, DateTime At)> _dirs = new(StringComparer.Ordinal);
    /// <summary>Listings being fetched, so concurrent lookups of one folder share one request.</summary>
    private readonly Dictionary<string, Task<Node[]>> _fetches = new(StringComparer.Ordinal);
    /// <summary>Per folder: bumped when the folder is invalidated or a local change to it ends (a fetch begun before is stale).</summary>
    private readonly Dictionary<string, long> _gen = new(StringComparer.Ordinal);
    /// <summary>Per folder: local changes in flight; while any run, a listing must not wipe items it does not see.</summary>
    private readonly Dictionary<string, int> _busy = new(StringComparer.Ordinal);
    private (StorageStatsResponse Stats, DateTime At)? _stats;
    private volatile bool _disposed;
    private int _disposeOnce;

    /// <summary>The drive root. Its times are when this volume was opened: the server has no root folder to date it, and a
    /// default (year 1) time is outside what Windows can represent (FILETIME starts in 1601).</summary>
    public Node Root { get; } = new() { Id = "", ParentId = null, Name = "", IsDir = true, Created = DateTimeOffset.UtcNow, Modified = DateTimeOffset.UtcNow };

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

    /// <summary>
    /// The node at <paramref name="path"/> from the listings already in memory, whatever their age; null if any folder on
    /// the way was never listed, or after lock. Never touches the network: for quick status questions (Explorer badges).
    /// </summary>
    public Node? Peek(string path)
    {
        if (_disposed) return null;
        lock (_meta)
        {
            if (_disposed) return null;
            var node = Root;
            foreach (var part in Split(path))
            {
                if (!node.IsDir || !_dirs.TryGetValue(node.Id, out var d)) return null;
                var next = d.Children.FirstOrDefault(k => string.Equals(k.Name, part, StringComparison.OrdinalIgnoreCase));
                if (next is null) return null;
                node = next;
            }
            return node;
        }
    }

    /// <summary>
    /// Paths ("\a\b.txt") of listed files with changes not yet on the server (being written, or created and not uploaded),
    /// from memory only. Folders containing one are "syncing" in Explorer.
    /// </summary>
    public List<(string Path, Node Node)> BusyPaths()
    {
        var found = new List<(string, Node)>();
        if (_disposed) return found;
        lock (_meta)
        {
            if (_disposed) return found;
            var stack = new Stack<(Node Dir, string Path)>();
            stack.Push((Root, ""));
            var seen = new HashSet<string>(StringComparer.Ordinal);
            while (stack.Count > 0)
            {
                var (dir, path) = stack.Pop();
                if (!seen.Add(dir.Id) || !_dirs.TryGetValue(dir.Id, out var d)) continue;
                foreach (var c in d.Children)
                {
                    var p = path + "\\" + c.Name;
                    if (c.IsDir) stack.Push((c, p));
                    else if (c.Dirty || c.Pending) found.Add((p, c));
                }
            }
        }
        return found;
    }

    public async Task<Node> RequireAsync(string path, CancellationToken ct = default) =>
        await ResolveAsync(path, ct) ?? throw new FsException(NtStatus.ObjectNameNotFound, "not found");

    public async Task<IReadOnlyList<Node>> ChildrenAsync(Node dir, CancellationToken ct = default)
    {
        Alive();
        if (!dir.IsDir) throw new FsException(NtStatus.NotADirectory, "not a folder");
        var key = dir.Id;
        Task<Node[]>? fetch;
        TaskCompletionSource<Node[]>? mine = null;
        long gen = 0;
        lock (_meta)
        {
            Alive();
            if (_dirs.TryGetValue(key, out var hit) && DateTime.UtcNow - hit.At < _opt.ListTtl) return hit.Children.ToList();
            if (!_fetches.TryGetValue(key, out fetch))
            {
                mine = new TaskCompletionSource<Node[]>(TaskCreationOptions.RunContinuationsAsynchronously);
                fetch = mine.Task;
                _fetches[key] = fetch;
                gen = _gen.GetValueOrDefault(key);
            }
        }
        // The request runs outside the lock and is not tied to this caller's token: others may be waiting on it.
        if (mine is not null) _ = FetchListing(key, dir.IsRoot ? null : dir.Id, gen, mine);
        return (await fetch.WaitAsync(ct)).ToList();
    }

    private async Task FetchListing(string key, string? dirId, long gen, TaskCompletionSource<Node[]> done)
    {
        List<Node>? fresh = null;
        try
        {
            StorageListResponse r;
            try { r = await _api.ListAsync(dirId, CancellationToken.None); }
            catch (SeyfApiException e) { throw Map(e); }
            fresh = Decode(r.Children, dirId);
            Node[] result;
            lock (_meta)
            {
                Remove();
                Alive();
                result = Merge(key, fresh, gen).ToArray();
                fresh = null;
            }
            done.SetResult(result);
        }
        catch (Exception e)
        {
            if (fresh is not null)
                foreach (var f in fresh)
                    Sodium.Zero(f.Key);
            lock (_meta) Remove();
            done.TrySetException(e);
        }

        void Remove()
        {
            if (_fetches.TryGetValue(key, out var cur) && cur == done.Task) _fetches.Remove(key);
        }
    }

    /// <summary>Merges a server listing into the cached one. Caller holds <see cref="_meta"/>; takes ownership of every key in <paramref name="fresh"/>.</summary>
    private List<Node> Merge(string key, List<Node> fresh, long gen)
    {
        _dirs.TryGetValue(key, out var hit);
        var old = hit.Children ?? [];
        // A change made here while the request was out may not be in the answer: keep what it does not show, and ask again next time.
        var stale = _gen.GetValueOrDefault(key) != gen;
        var keepMissing = stale || _busy.GetValueOrDefault(key) > 0;
        // Keep identities stable (open handles hold Node objects) and keep local pending files.
        var byId = new Dictionary<string, Node>(StringComparer.Ordinal);
        foreach (var o in old) byId.TryAdd(o.Id, o);
        var used = new HashSet<Node>(ReferenceEqualityComparer.Instance);
        var merged = new List<Node>();
        foreach (var f in fresh)
        {
            if (byId.TryGetValue(f.Id, out var o) && used.Add(o))
            {
                lock (o.Gate)
                {
                    o.Name = f.Name;
                    if (o.Local is null)
                    {
                        // While a buffer is open its length is the file's size, not the server's.
                        o.Size = f.Size;
                        o.Modified = f.Modified;
                    }
                    o.Finished = f.Finished;
                    o.Chunks = f.Chunks;
                    if (o.Key is null && !_disposed)
                    {
                        o.Key = f.Key;
                        f.Key = null;
                    }
                }
                // The node already holds this key: the fresh copy is a duplicate.
                if (f.Key is not null) Sodium.Zero(f.Key);
                f.Key = null;
                merged.Add(o);
            }
            else if (merged.All(m => m.Id != f.Id)) merged.Add(f);
            else if (f.Key is not null)
            {
                Sodium.Zero(f.Key);
                f.Key = null;
            }
        }
        foreach (var o in old)
        {
            if (used.Contains(o)) continue;
            // Local work (a new file, unsaved edits) must survive; anything else the server no longer lists is wiped.
            if (o.Pending || o.Dirty) Attach(merged, o);
            else if (keepMissing && merged.All(m => m.Id != o.Id)) merged.Add(o);
            else Wipe(o);
        }
        _dirs[key] = (merged, stale ? DateTime.MinValue : DateTime.UtcNow);
        return merged;
    }

    private List<Node> Decode(AppFile[] files, string? parentId)
    {
        var nodes = new List<Node>();
        try
        {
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
                try
                {
                    nodes.Add(new Node
                    {
                        Id = f.Id,
                        ParentId = parentId,
                        Name = name is null ? $"Unreadable {(isDir ? "folder" : "file")} {f.Id[..Math.Min(8, f.Id.Length)]}" : WindowsName(name),
                        IsDir = isDir,
                        Size = isDir ? 0 : f.Size ?? 0,
                        Created = f.CreatedAt,
                        Modified = f.FileModifiedAt,
                        Key = key,
                        Finished = isDir || f.FinishedUploadAt is not null,
                        Chunks = f.Chunks ?? 1,
                    });
                }
                catch
                {
                    Sodium.Zero(key);
                    throw;
                }
            }
            // Windows names are case-insensitive; the server's are not. Later duplicates get the id as a suffix.
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var n in nodes.OrderBy(n => n.Created))
            {
                if (!seen.Add(n.Name))
                {
                    var ext = Path.GetExtension(n.Name);
                    n.Name = $"{Path.GetFileNameWithoutExtension(n.Name)} ({n.Id[..Math.Min(8, n.Id.Length)]}){ext}";
                    seen.Add(n.Name);
                }
            }
            return nodes;
        }
        catch
        {
            foreach (var n in nodes) Sodium.Zero(n.Key);
            throw;
        }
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
        if (s.EndsWith('.') || s.EndsWith(' ')) s = s[..^1] + (s[^1] == '.' ? '．' : ' ');
        // CON, NUL, COM1, LPT1 ... (with or without an extension) name devices, not files: show the first letter full-width.
        var stem = s.Split('.')[0].TrimEnd();
        if (Reserved.Contains(stem) && char.IsAsciiLetter(s[0])) s = (char)(char.ToUpperInvariant(s[0]) + 0xFEE0) + s[1..];
        if (s.Length > 255) s = s[..250] + "…" + s[^4..];
        return s;
    }

    /* ---------------- open, create ---------------- */

    public FileHandle Open(Node node)
    {
        Alive();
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
        Node? node = null;
        try
        {
            if (isDir)
            {
                BeginChange(parentId);
                try
                {
                    AppFile f;
                    try { f = await _api.CreateAsync(NewItem(id, name, key, DriveCrypto.DirMime, null, null, parentId, now), ct); }
                    catch (SeyfApiException e) { throw Map(e); }
                    if (f.Id != id) throw new FsException(NtStatus.IoDeviceError, "server changed the id");
                    node = new Node { Id = id, ParentId = parentId, Name = name, IsDir = true, Created = f.CreatedAt, Modified = now, Key = key };
                    AddChild(parent, node);
                }
                finally
                {
                    EndChange(parentId);
                }
            }
            else
            {
                node = new Node { Id = id, ParentId = parentId, Name = name, IsDir = false, Created = now, Modified = now, Key = key, Pending = true, Local = new PlainBuffer(), Dirty = true };
                AddChild(parent, node);
            }
        }
        catch
        {
            if (node is not null) Wipe(node);
            Sodium.Zero(key);
            throw;
        }
        return Open(node);
    }

    /* ---------------- read ---------------- */

    /// <summary>Reads plaintext at <paramref name="offset"/>. Every chunk must authenticate; a failure returns no bytes.</summary>
    public async Task<int> ReadAsync(FileHandle h, long offset, Memory<byte> into, CancellationToken ct = default)
    {
        Alive();
        var n = h.Node;
        if (n.IsDir) throw new FsException(NtStatus.FileIsADirectory, "folder");
        string id;
        long size;
        byte[] key;
        lock (n.Gate)
        {
            Alive();
            if (n.Local is { } local) return local.Read(offset, into.Span);
            if (n.Key is null) throw new FsException(NtStatus.AccessDenied, "key does not open");
            if (!n.Finished) throw new FsException(NtStatus.IoDeviceError, "upload not finished");
            // Id, size and key change together when a save replaces the file: take one consistent view.
            id = n.Id;
            size = n.Size;
            key = (byte[])n.Key.Clone();
        }
        try
        {
            if (offset >= size || into.Length == 0) return 0;
            var want = (int)Math.Min(into.Length, size - offset);
            var total = DriveCrypto.ChunkCount(size);
            var done = 0;
            while (done < want)
            {
                var pos = offset + done;
                var idx = (int)(pos / DriveCrypto.ChunkSize);
                var at = (int)(pos % DriveCrypto.ChunkSize);
                var dest = into.Slice(done, Math.Min(want - done, DriveCrypto.ChunkSize - at));
                if (!_cache.TryCopy(id, idx, at, dest.Span, out var got))
                {
                    var plain = await FetchChunk(id, key, size, idx, total, ct);
                    got = Math.Min(dest.Length, plain.Length - at);
                    if (got > 0) plain.AsSpan(at, got).CopyTo(dest.Span);
                    // The cache takes the array (or zeroes it if it already holds this chunk or is locked): it is not used after this.
                    _cache.Put(id, idx, plain);
                }
                if (got <= 0) throw new FsException(NtStatus.DataError, "short chunk");
                done += got;
            }
            return done;
        }
        finally
        {
            Sodium.Zero(key);
        }
    }

    private async Task<byte[]> FetchChunk(string id, byte[] key, long size, int idx, int total, CancellationToken ct)
    {
        byte[] cipher;
        try { cipher = await _api.DownloadChunkAsync(id, idx, ct); }
        catch (SeyfApiException e) { throw Map(e); }
        Alive();
        byte[] plain;
        try
        {
            plain = DriveCrypto.DecryptChunk(cipher, key, id, idx, total);
        }
        catch (Exception e) when (e is CryptographicFailure or ArgumentException)
        {
            throw new FsException(NtStatus.DataError, "chunk does not authenticate");
        }
        // The stored size is server metadata: a chunk of the wrong length (truncation, reordering) is refused too.
        var expected = idx < total - 1 ? DriveCrypto.ChunkSize : (int)(size - (long)(total - 1) * DriveCrypto.ChunkSize);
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
        if (offset + data.Length > _opt.MaxEditBytes) throw new FsException(NtStatus.FileTooLarge, "too large to edit");
        await EnsureBuffer(h.Node, keepContent: true, ct);
        var n = h.Node;
        lock (n.Gate)
        {
            var local = LiveBuffer(n);
            local.Write(offset, data.Span);
            n.Generation++;
            n.Dirty = true;
            n.Size = local.Length;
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
            LiveBuffer(n).SetLength(size);
            n.Generation++;
            n.Dirty = true;
            n.Size = size;
            n.Modified = DateTimeOffset.UtcNow;
        }
    }

    /// <summary>Overwrite/supersede on open: start from an empty buffer without downloading the old content.</summary>
    public async Task TruncateOnOpenAsync(FileHandle h, CancellationToken ct = default) => await SetSizeAsync(h, 0, ct);

    /// <summary>The node's edit buffer. Caller holds <see cref="Node.Gate"/>.</summary>
    private PlainBuffer LiveBuffer(Node n)
    {
        Alive();
        return n.Local ?? throw new FsException(NtStatus.ObjectNameNotFound, "file was deleted or discarded");
    }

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
            if (_disposed || n.Local is not null) buf.Dispose();
            else n.Local = buf;
            Alive();
        }
    }

    /// <summary>
    /// Encrypts and uploads a dirty buffer. Existing files are replaced as a new id: upload, delete the old one, rename.
    /// Saves of one node run one at a time; a write made while the upload runs keeps the node dirty for the next save.
    /// </summary>
    public async Task FlushAsync(FileHandle h, CancellationToken ct = default)
    {
        Alive();
        var n = h.Node;
        if (!n.Dirty) return;
        await n.SaveLock.WaitAsync(ct);
        try
        {
            await SaveLocked(n, ct);
        }
        finally
        {
            n.SaveLock.Release();
        }
    }

    /// <summary>Caller holds <see cref="Node.SaveLock"/>.</summary>
    private async Task SaveLocked(Node n, CancellationToken ct)
    {
        PlainBuffer local;
        long gen, length;
        string name, oldId;
        string? parentId;
        DateTimeOffset modified;
        bool pending;
        byte[]? key;
        lock (n.Gate)
        {
            Alive();
            if (!n.Dirty || n.Local is null) return;
            if (n.Pending && n.Key is null) throw new FsException(NtStatus.AccessDenied, "key does not open");
            local = n.Local;
            gen = n.Generation;
            length = local.Length;
            name = n.Name;
            oldId = n.Id;
            parentId = n.ParentId;
            modified = n.Modified;
            pending = n.Pending;
            key = pending ? (byte[])n.Key!.Clone() : DriveCrypto.GenerateFileKey();
        }
        var id = pending ? oldId : Enc.RandomUuidV4();
        BeginChange(parentId);
        try
        {
            await UploadAsync(n, local, id, pending ? name : $".seyf-saving-{id[..8]}", key, length, parentId, modified, ct);
            if (pending)
            {
                var kept = false;
                lock (n.Gate)
                {
                    if (!_disposed && n.Local == local && n.Pending)
                    {
                        n.Pending = false;
                        kept = true;
                    }
                }
                if (!kept)
                {
                    // Abandoned or locked while it uploaded: do not leave it on the server either.
                    await TryDelete(id);
                    Alive();
                    throw new FsException(NtStatus.ObjectNameNotFound, "file was discarded");
                }
            }
            else
            {
                try { await _api.DeleteAsync(oldId, ct); }
                catch (SeyfApiException e) when (e.Status is 404 or 410) { /* already gone: the new copy replaces nothing */ }
                catch (Exception e)
                {
                    // The old file is still there: drop the new copy so no ".seyf-saving-" file is left behind.
                    await TryDelete(id);
                    throw e is SeyfApiException a ? Map(a) : e;
                }
                _cache.Invalidate(oldId);
                // From here the new id is the file's only copy on the server: adopt it now, so a failed rename below is
                // retried by the next save (the node stays dirty) instead of orphaning the upload.
                lock (n.Gate)
                {
                    if (_disposed) throw Locked();
                    Sodium.Zero(n.Key);
                    n.Id = id;
                    n.Key = key;
                    key = null;
                }
                Reattach(n);
                byte[] k;
                lock (n.Gate) k = (byte[])(n.Key ?? throw Locked()).Clone();
                try { await _api.RenameAsync(id, NameFields(name, k, id), ct); }
                catch (SeyfApiException e) { throw Map(e); }
                finally { Sodium.Zero(k); }
            }
            lock (n.Gate)
            {
                n.Chunks = DriveCrypto.ChunkCount(length);
                n.Finished = true;
                if (n.Local is not null) n.Size = n.Local.Length;
                if (n.Generation == gen) n.Dirty = false;
            }
        }
        finally
        {
            Sodium.Zero(key);
            EndChange(parentId);
        }
    }

    /// <summary>Uploads <paramref name="length"/> bytes of <paramref name="local"/>, copying each chunk out under the node's gate.</summary>
    private async Task UploadAsync(Node n, PlainBuffer local, string id, string name, byte[] key, long length, string? parentId, DateTimeOffset modified, CancellationToken ct)
    {
        var total = DriveCrypto.ChunkCount(length);
        await SweepOrphans(ct);
        try
        {
            var f = await _api.CreateAsync(NewItem(id, name, key, MimeOf(name), length, total, parentId, modified), ct);
            if (f.Id != id) throw new FsException(NtStatus.IoDeviceError, "server changed the id");
        }
        catch (SeyfApiException e)
        {
            throw Map(e);
        }
        var buf = new byte[Math.Min(DriveCrypto.ChunkSize, Math.Max(1, length))];
        try
        {
            for (var i = 0; i < total; i++)
            {
                var len = (int)Math.Min(DriveCrypto.ChunkSize, length - (long)i * DriveCrypto.ChunkSize);
                lock (n.Gate)
                {
                    Alive();
                    if (n.Local != local) throw new FsException(NtStatus.ObjectNameNotFound, "file was deleted or discarded");
                    var got = local.Read((long)i * DriveCrypto.ChunkSize, buf.AsSpan(0, len));
                    // Shrunk since the save began: the rest reads as zeros (the node stays dirty and is saved again).
                    Sodium.Zero(buf.AsSpan(got, len - got));
                }
                var cipher = DriveCrypto.EncryptChunk(buf.AsSpan(0, len), key, id, i, total);
                await _api.UploadChunkAsync(id, i, cipher, ct);
            }
        }
        catch (Exception e)
        {
            // Never leave a half file behind under the real name.
            await TryDelete(id);
            throw e is SeyfApiException a ? Map(a) : e;
        }
        finally
        {
            Sodium.Zero(buf);
        }
    }

    /// <summary>
    /// Deletes a half-uploaded copy. If the server can't be reached the id is remembered and deleted before the next
    /// upload: a new file keeps its id across retries, so a leftover entry would refuse every later save (409) and stay
    /// listed as an unreadable, incomplete file.
    /// </summary>
    private async Task TryDelete(string id)
    {
        try
        {
            await _api.DeleteAsync(id, CancellationToken.None);
            _orphans.TryRemove(id, out _);
        }
        catch (SeyfApiException e)
        {
            if (e.Status is 404 or 410) _orphans.TryRemove(id, out _);
            else _orphans[id] = 0;
        }
    }

    /// <summary>Deletes copies an earlier failed save left on the server. Stops at the first one the server won't take.</summary>
    private async Task SweepOrphans(CancellationToken ct)
    {
        foreach (var id in _orphans.Keys)
        {
            try { await _api.DeleteAsync(id, ct); }
            catch (SeyfApiException e) when (e.Status is not (404 or 410)) { return; }
            _orphans.TryRemove(id, out _);
        }
    }

    /* ---------------- rename, delete ---------------- */

    public async Task RenameAsync(string from, string to, bool replace, CancellationToken ct = default)
    {
        Alive();
        var node = await RequireAsync(from, ct);
        if (node.IsRoot) throw new FsException(NtStatus.AccessDenied, "root");
        var parts = Split(to);
        if (parts.Length == 0) throw new FsException(NtStatus.ObjectNameInvalid, "bad name");
        var newName = parts[^1];
        ValidateName(newName);
        var newParent = await ResolveAsync(string.Join('\\', parts[..^1]), ct) ?? throw new FsException(NtStatus.ObjectPathNotFound, "target folder missing");
        if (!newParent.IsDir) throw new FsException(NtStatus.NotADirectory, "target is a file");
        for (var p = newParent; node.IsDir && p is not null && !p.IsRoot; p = p.ParentId is null ? null : FindDir(p.ParentId))
            if (p.Id == node.Id) throw new FsException(NtStatus.InvalidParameter, "into itself");
        var target = (await ChildrenAsync(newParent, ct)).FirstOrDefault(k => string.Equals(k.Name, newName, StringComparison.OrdinalIgnoreCase));
        if (target is not null && target.Id != node.Id)
        {
            if (!replace) throw new FsException(NtStatus.ObjectNameCollision, "exists");
            if (target.IsDir) throw new FsException(NtStatus.AccessDenied, "cannot replace a folder");
            await DeleteNodeAsync(target, ct);
        }
        var newParentId = newParent.IsRoot ? null : newParent.Id;
        await node.SaveLock.WaitAsync(ct);
        var oldParentId = node.ParentId;
        BeginChange(oldParentId, newParentId);
        try
        {
            Alive();
            if (!node.Pending)
            {
                byte[] key;
                lock (node.Gate) key = (byte[])(node.Key ?? throw new FsException(NtStatus.AccessDenied, "key does not open")).Clone();
                try
                {
                    if (newParentId != oldParentId) await _api.MoveAsync([node.Id], newParentId, ct);
                    if (!string.Equals(node.Name, newName, StringComparison.Ordinal)) await _api.RenameAsync(node.Id, NameFields(newName, key, node.Id), ct);
                }
                catch (SeyfApiException e)
                {
                    throw Map(e);
                }
                finally
                {
                    Sodium.Zero(key);
                }
            }
            lock (_meta)
            {
                Alive();
                if (_dirs.TryGetValue(oldParentId ?? "", out var o)) o.Children.Remove(node);
                node.Name = newName;
                node.ParentId = newParentId;
                if (_dirs.TryGetValue(newParentId ?? "", out var nw)) Attach(nw.Children, node);
            }
        }
        finally
        {
            EndChange(oldParentId, newParentId);
            node.SaveLock.Release();
        }
    }

    public async Task<int> CanDeleteAsync(Node n, CancellationToken ct = default)
    {
        Alive();
        if (n.IsRoot) return NtStatus.AccessDenied;
        if (n.IsDir && (await ChildrenAsync(n, ct)).Count > 0) return NtStatus.DirectoryNotEmpty;
        return NtStatus.Success;
    }

    public async Task DeleteNodeAsync(Node n, CancellationToken ct = default)
    {
        Alive();
        await n.SaveLock.WaitAsync(ct);
        var parentId = n.ParentId;
        BeginChange(parentId);
        try
        {
            if (!n.Pending)
            {
                try { await _api.DeleteAsync(n.Id, ct); }
                catch (SeyfApiException e) when (e.Status == 404) { }
                catch (SeyfApiException e) { throw Map(e); }
            }
            _cache.Invalidate(n.Id);
            lock (_meta)
            {
                if (_dirs.TryGetValue(parentId ?? "", out var d)) d.Children.Remove(n);
                ForgetDir(n.Id);
                Wipe(n);
            }
        }
        finally
        {
            EndChange(parentId);
            n.SaveLock.Release();
        }
    }

    /// <summary>Close: upload if dirty, delete if marked, then wipe this handle's plaintext.</summary>
    /// <remarks>
    /// If the upload of a new file fails, the handle is closed but the file stays pending in memory. Setting
    /// <see cref="FileHandle.DeleteOnClose"/> and calling this again (or calling <see cref="Abandon"/>) discards it.
    /// </remarks>
    public async Task CloseAsync(FileHandle h, CancellationToken ct = default)
    {
        var n = h.Node;
        if (h.Closed)
        {
            if (h.DeleteOnClose && n.Pending) Abandon(h);
            return;
        }
        h.Closed = true;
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
                    // A dirty buffer (a failed save) is kept so a later save can retry; Abandon discards it.
                    if (!n.Dirty)
                    {
                        n.Local?.Dispose();
                        n.Local = null;
                    }
                }
            }
        }
    }

    /// <summary>
    /// Gives up on what <paramref name="h"/> was writing, typically after <see cref="CloseAsync"/> or <see cref="FlushAsync"/>
    /// threw. Closes the handle if it is still open. A new file that has not reached the server (<see cref="Node.Pending"/>)
    /// is removed from its folder and its plaintext and key are wiped (any other handle on it then fails). For an existing
    /// file, unsaved changes are discarded once no other handle has it open; the server copy is left as it was.
    /// Makes no network call, never throws for a closed handle or a locked volume, and may be called more than once.
    /// </summary>
    public void Abandon(FileHandle h)
    {
        var n = h.Node;
        bool last;
        if (!h.Closed)
        {
            h.Closed = true;
            last = Interlocked.Decrement(ref n.OpenCount) <= 0;
        }
        else last = Volatile.Read(ref n.OpenCount) <= 0;
        bool remove;
        lock (n.Gate)
        {
            remove = n.Pending;
            if (!remove && last)
            {
                n.Local?.Dispose();
                n.Local = null;
                n.Dirty = false;
            }
        }
        if (!remove) return;
        lock (_meta)
        {
            if (_dirs.TryGetValue(n.ParentId ?? "", out var d)) d.Children.Remove(n);
            Wipe(n);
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

    /// <summary>
    /// Lock or unmount: wipe every key and every cached or buffered plaintext byte held by the volume. Safe to call more
    /// than once and while other threads use the volume (they then fail with "Seyf is locked."). Saves in flight are abandoned.
    /// </summary>
    public void Dispose()
    {
        if (Interlocked.Exchange(ref _disposeOnce, 1) != 0) return;
        _disposed = true;
        List<Exception>? errors = null;
        try
        {
            _cache.Dispose();
        }
        catch (Exception e)
        {
            (errors ??= []).Add(e);
        }
        try
        {
            lock (_meta)
            {
                foreach (var (children, _) in _dirs.Values)
                {
                    foreach (var n in children)
                    {
                        try { Wipe(n); }
                        catch (Exception e) { (errors ??= []).Add(e); }
                    }
                }
                _dirs.Clear();
                _fetches.Clear();
                Sodium.Zero(_searchKey);
            }
        }
        finally
        {
            Sodium.Zero(_searchKey);
        }
        if (errors is not null) throw new AggregateException("wiping the volume failed", errors);
    }

    /* ---------------- helpers ---------------- */

    private static ObjectDisposedException Locked() => new(objectName: null, message: "Seyf is locked.");

    private void Alive()
    {
        if (_disposed) throw Locked();
    }

    /// <summary>Zeroes a node's key and plaintext and marks it clean. Safe on any node, any number of times.</summary>
    private static void Wipe(Node n)
    {
        lock (n.Gate)
        {
            Sodium.Zero(n.Key);
            n.Key = null;
            n.Local?.Dispose();
            n.Local = null;
            n.Dirty = false;
            n.Pending = false;
        }
    }

    /// <summary>Adds <paramref name="node"/> to a listing, replacing (and wiping) another object with the same id. Caller holds <see cref="_meta"/>.</summary>
    private static void Attach(List<Node> list, Node node)
    {
        for (var i = list.Count - 1; i >= 0; i--)
        {
            if (list[i].Id != node.Id || ReferenceEquals(list[i], node)) continue;
            Wipe(list[i]);
            list.RemoveAt(i);
        }
        if (!list.Contains(node)) list.Add(node);
    }

    /// <summary>After a save gave <paramref name="n"/> a new id, drop any copy of that id a listing picked up meanwhile.</summary>
    private void Reattach(Node n)
    {
        lock (_meta)
        {
            if (_dirs.TryGetValue(n.ParentId ?? "", out var d)) Attach(d.Children, n);
        }
    }

    /// <summary>Drops a deleted folder's cached listing (and those below it), wiping what they held. Caller holds <see cref="_meta"/>.</summary>
    private void ForgetDir(string id)
    {
        if (id.Length == 0 || !_dirs.Remove(id, out var d)) return;
        foreach (var c in d.Children)
        {
            ForgetDir(c.Id);
            Wipe(c);
        }
    }

    private void AddChild(Node parent, Node node)
    {
        lock (_meta)
        {
            Alive();
            if (_dirs.TryGetValue(parent.Id, out var d)) Attach(d.Children, node);
            if (node.IsDir) _dirs[node.Id] = ([], DateTime.UtcNow);
        }
    }

    private Node? FindDir(string id)
    {
        lock (_meta)
        {
            return _dirs.Values.SelectMany(d => d.Children).FirstOrDefault(n => n.Id == id);
        }
    }

    private void BeginChange(params string?[] dirIds)
    {
        lock (_meta)
        {
            foreach (var d in dirIds) _busy[d ?? ""] = _busy.GetValueOrDefault(d ?? "") + 1;
        }
    }

    private void EndChange(params string?[] dirIds)
    {
        lock (_meta)
        {
            foreach (var d in dirIds)
            {
                var k = d ?? "";
                if (_busy.GetValueOrDefault(k) <= 1) _busy.Remove(k);
                else _busy[k]--;
                MarkStale(k);
            }
        }
    }

    /// <summary>Caller holds <see cref="_meta"/>.</summary>
    private void MarkStale(string key)
    {
        _gen[key] = _gen.GetValueOrDefault(key) + 1;
        if (_dirs.TryGetValue(key, out var d)) _dirs[key] = (d.Children, DateTime.MinValue);
        // A request already out may predate the change: later lookups start a new one.
        _fetches.Remove(key);
    }

    /// <summary>
    /// Forces the next listing of <paramref name="dir"/> to ask the server (a Refresh button). Cheap and safe on the UI
    /// thread: it only takes a short in-memory lock (never held across network calls) and never throws, even after lock.
    /// </summary>
    public void Invalidate(Node dir)
    {
        lock (_meta) MarkStale(dir.Id);
    }

    /// <summary>Name fields for the server. Under <see cref="_meta"/> so <see cref="Dispose"/> cannot zero the search key mid-use.</summary>
    private RenameStorageRequest NameFields(string name, byte[] key, string id)
    {
        lock (_meta)
        {
            Alive();
            return new(DriveCrypto.NameHash(name, _searchKey), DriveCrypto.EncryptName(name, key, id), DriveCrypto.SearchTokens(name, _searchKey));
        }
    }

    private CreateStorageRequest NewItem(string id, string name, byte[] key, string mime, long? size, int? chunks, string? parentId, DateTimeOffset modified)
    {
        var nf = NameFields(name, key, id);
        return new(id, DriveCrypto.SealFileKey(key, id, _keys.XPk), nf.NameHash, nf.EncryptedName, nf.SearchTokens, mime, size, chunks, parentId, modified);
    }

    /// <summary>
    /// Refuses names that cannot be one path component: empty, "." or "..", containing a control character or any of
    /// <c>\ / : * ? " &lt; &gt; |</c>, or longer than the drive allows. Names shown on the drive use full-width look-alikes
    /// for those characters (see <see cref="WindowsName"/>), so they pass. Call this on a raw name before building a path from it.
    /// </summary>
    public static void ValidateName(string name)
    {
        if (name.Length == 0 || name is "." or "..") throw new FsException(NtStatus.ObjectNameInvalid, "bad name");
        foreach (var c in name)
            if (c < ' ' || c is '\\' or '/' or ':' or '*' or '?' or '"' or '<' or '>' or '|')
                throw new FsException(NtStatus.ObjectNameInvalid, "bad character in name");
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
        401 => new FsException(NtStatus.AccessDenied, "not signed in", e), // the inner 401 lets the app send the user to sign in
        403 => new FsException(NtStatus.AccessDenied, "not allowed"),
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
