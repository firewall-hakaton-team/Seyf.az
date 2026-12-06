using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Seyf.Core.Api;
using Seyf.Core.Crypto;
using Seyf.Core.Volume;
using Xunit;

namespace Seyf.Core.Tests;

public class VolumeTests
{
    private static readonly JsonElement Id = JsonDocument.Parse(File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "kats.json"))).RootElement.GetProperty("identity");
    private static byte[] B(string k) => Convert.FromBase64String(Id.GetProperty(k).GetString()!);
    private static IdentityKeys Keys() => new(Id.GetProperty("userId").GetString()!, B("edPk"), B("edSk"), B("xPk"), B("xSk"));
    private const int MiB = 1024 * 1024;

    private static byte[] Data(int len, int seed)
    {
        var b = new byte[len];
        new Random(seed).NextBytes(b);
        return b;
    }

    /// <summary>Stores an item the way the web app does (apps/web/src/lib/storage.ts).</summary>
    private static async Task<string> Seed(InMemoryStorageApi api, IdentityKeys k, string? parent, string name, byte[]? content, byte[]? sealTo = null)
    {
        var id = Enc.RandomUuidV4();
        var key = DriveCrypto.GenerateFileKey();
        var search = DriveCrypto.SearchKey(k.XSk);
        var size = content?.LongLength;
        var total = content is null ? (int?)null : DriveCrypto.ChunkCount(content.Length);
        await api.CreateAsync(new CreateStorageRequest(id, DriveCrypto.SealFileKey(key, id, sealTo ?? k.XPk), DriveCrypto.NameHash(name, search),
            DriveCrypto.EncryptName(name, key, id), DriveCrypto.SearchTokens(name, search), content is null ? "dir" : "application/octet-stream", size, total, parent,
            new DateTimeOffset(2026, 11, 30, 9, 15, 0, TimeSpan.Zero)));
        if (content is not null)
            for (var i = 0; i < total; i++)
            {
                var start = (long)i * DriveCrypto.ChunkSize;
                var len = (int)Math.Min(DriveCrypto.ChunkSize, content.Length - start);
                await api.UploadChunkAsync(id, i, DriveCrypto.EncryptChunk(content.AsSpan((int)start, len), key, id, i, total!.Value));
            }
        return id;
    }

    private static async Task<byte[]> ReadAll(SeyfVolume v, string path)
    {
        var n = await v.RequireAsync(path);
        var h = v.Open(n);
        var o = new byte[n.Size];
        var at = 0;
        while (at < o.Length)
        {
            var got = await v.ReadAsync(h, at, o.AsMemory(at, Math.Min(64 * 1024, o.Length - at)));
            Assert.True(got > 0);
            at += got;
        }
        await v.CloseAsync(h);
        return o;
    }

    private static async Task WriteFile(SeyfVolume v, string path, byte[] data, int block = 1 * MiB)
    {
        var h = await v.CreateAsync(path, isDir: false);
        for (var at = 0; at < data.Length; at += block) await v.WriteAsync(h, at, data.AsMemory(at, Math.Min(block, data.Length - at)));
        await v.CloseAsync(h);
    }

    [Fact]
    public async Task Lists_decrypted_names_sizes_and_times_and_flags_unreadable_items()
    {
        var api = new InMemoryStorageApi();
        using var k = Keys();
        var projects = await Seed(api, k, null, "Projects", null);
        await Seed(api, k, null, "Notes.md", Encoding.UTF8.GetBytes("# Notes\nSalam"));
        await Seed(api, k, projects, "plan.txt", Data(10, 1));
        var stranger = Sodium.ScalarMultBase(Sodium.RandomBytes(32));
        await Seed(api, k, null, "secret of someone else", Data(5, 2), sealTo: stranger);

        using var v = new SeyfVolume(api, k);
        var root = await v.ChildrenAsync(v.Root);
        Assert.Contains(root, n => n is { Name: "Projects", IsDir: true });
        var notes = Assert.Single(root, n => n.Name == "Notes.md");
        Assert.Equal(13, notes.Size);
        Assert.Equal(new DateTimeOffset(2026, 11, 30, 9, 15, 0, TimeSpan.Zero), notes.Modified);
        var bad = Assert.Single(root, n => n.Name.StartsWith("Unreadable file"));
        Assert.False(bad.Readable);
        Assert.Equal(NtStatus.AccessDenied, (await Assert.ThrowsAsync<FsException>(() => v.ReadAsync(v.Open(bad), 0, new byte[5]))).Status);
        Assert.Equal(10, (await v.RequireAsync(@"\projects\PLAN.TXT")).Size);
        Assert.Null(await v.ResolveAsync(@"\Projects\missing.txt"));
    }

    [Fact]
    public async Task Multi_chunk_file_written_in_Explorer_reads_back_identically_with_random_reads()
    {
        var api = new InMemoryStorageApi();
        using var k = Keys();
        var data = Data(9 * MiB + 123, 3);
        using (var v = new SeyfVolume(api, k)) await WriteFile(v, @"\big.bin", data);

        var row = Assert.Single(api.Rows.Values);
        Assert.Equal(3, row.Chunks.Count);
        Assert.NotNull(row.Finished);

        using var v2 = new SeyfVolume(api, k);
        Assert.Equal(InMemoryStorageApi.Sha(data), InMemoryStorageApi.Sha(await ReadAll(v2, @"\big.bin")));
        var h = v2.Open(await v2.RequireAsync(@"\big.bin"));
        foreach (var off in new long[] { 0, 4 * MiB - 3, 8 * MiB + 1, data.Length - 7 })
        {
            var buf = new byte[10];
            var got = await v2.ReadAsync(h, off, buf);
            Assert.Equal(data.AsSpan((int)off, got).ToArray(), buf[..got]);
        }
        Assert.Equal(0, await v2.ReadAsync(h, data.Length, new byte[4]));
    }

    [Fact]
    public async Task Zero_byte_unicode_and_long_names_round_trip()
    {
        var api = new InMemoryStorageApi();
        using var k = Keys();
        var unicode = "Müştəri İcmalı — 😀.txt";
        var longName = new string('ə', 200) + ".md";
        using (var v = new SeyfVolume(api, k))
        {
            var h = await v.CreateAsync(@"\empty.txt", isDir: false);
            await v.CloseAsync(h);
            await WriteFile(v, "\\" + unicode, Encoding.UTF8.GetBytes("Salam dünya"));
            await WriteFile(v, "\\" + longName, Encoding.UTF8.GetBytes("long"));
        }
        var empty = api.Rows.Values.Single(r => r.Req.Size == 0);
        Assert.Equal(40, Assert.Single(empty.Chunks).Value.Length);

        using var v2 = new SeyfVolume(api, k);
        Assert.Equal(0, (await v2.RequireAsync(@"\empty.txt")).Size);
        Assert.Empty(await ReadAll(v2, @"\empty.txt"));
        Assert.Equal("Salam dünya", Encoding.UTF8.GetString(await ReadAll(v2, "\\" + unicode)));
        Assert.Equal("long", Encoding.UTF8.GetString(await ReadAll(v2, "\\" + longName)));
    }

    [Fact]
    public async Task Saving_over_an_existing_file_replaces_it_and_partial_edits_keep_the_rest()
    {
        var api = new InMemoryStorageApi();
        using var k = Keys();
        await Seed(api, k, null, "Notes.md", Encoding.UTF8.GetBytes("hello world"));
        using var v = new SeyfVolume(api, k);

        // Notepad-style save: open, truncate, write all, close.
        var h = v.Open(await v.RequireAsync(@"\Notes.md"));
        await v.TruncateOnOpenAsync(h);
        await v.WriteAsync(h, 0, Encoding.UTF8.GetBytes("brand new text"));
        await v.CloseAsync(h);
        Assert.Single(api.Rows);
        Assert.Equal("brand new text", Encoding.UTF8.GetString(await ReadAll(new SeyfVolume(api, k), @"\Notes.md")));

        // In-place patch: the untouched bytes survive.
        var h2 = v.Open(await v.RequireAsync(@"\Notes.md"));
        await v.WriteAsync(h2, 0, Encoding.UTF8.GetBytes("BRAND"));
        await v.CloseAsync(h2);
        Assert.Equal("BRAND new text", Encoding.UTF8.GetString(await ReadAll(new SeyfVolume(api, k), @"\Notes.md")));
        Assert.DoesNotContain(api.Rows.Values, r => r.Finished is null);
    }

    [Fact]
    public async Task Create_folder_rename_move_replace_and_delete()
    {
        var api = new InMemoryStorageApi();
        using var k = Keys();
        using var v = new SeyfVolume(api, k);
        await v.CloseAsync(await v.CreateAsync(@"\Projects", isDir: true));
        await WriteFile(v, @"\Projects\a.txt", Encoding.UTF8.GetBytes("A"));
        await WriteFile(v, @"\b.txt", Encoding.UTF8.GetBytes("B"));

        Assert.Equal(NtStatus.ObjectNameCollision, (await Assert.ThrowsAsync<FsException>(() => v.CreateAsync(@"\projects", isDir: true))).Status);
        await v.RenameAsync(@"\Projects\a.txt", @"\Projects\renamed.txt", replace: false);
        await v.RenameAsync(@"\Projects\renamed.txt", @"\Projects\RENAMED.txt", replace: false); // case only
        await v.RenameAsync(@"\Projects\RENAMED.txt", @"\moved.txt", replace: false);
        Assert.Equal(NtStatus.ObjectNameCollision, (await Assert.ThrowsAsync<FsException>(() => v.RenameAsync(@"\moved.txt", @"\b.txt", replace: false))).Status);
        await v.RenameAsync(@"\moved.txt", @"\b.txt", replace: true);

        using var v2 = new SeyfVolume(api, k);
        Assert.Equal("A", Encoding.UTF8.GetString(await ReadAll(v2, @"\b.txt")));
        Assert.Empty(await v2.ChildrenAsync(await v2.RequireAsync(@"\Projects")));
        Assert.Null(await v2.ResolveAsync(@"\moved.txt"));

        await WriteFile(v2, @"\Projects\keep.txt", [1]);
        var dir = await v2.RequireAsync(@"\Projects");
        Assert.Equal(NtStatus.DirectoryNotEmpty, await v2.CanDeleteAsync(dir));
        var f = v2.Open(await v2.RequireAsync(@"\b.txt"));
        f.DeleteOnClose = true;
        await v2.CloseAsync(f);
        Assert.Null(await new SeyfVolume(api, k).ResolveAsync(@"\b.txt"));
    }

    [Fact]
    public async Task Corrupted_or_truncated_ciphertext_fails_closed_without_plaintext()
    {
        var api = new InMemoryStorageApi();
        using var k = Keys();
        var data = Data(5 * MiB, 4);
        await Seed(api, k, null, "Broken ciphertext.bin", data);
        api.TamperDownload = (_, i, c) =>
        {
            if (i == 1) c[c.Length / 2] ^= 0x40;
            return c;
        };
        using var v = new SeyfVolume(api, k);
        var h = v.Open(await v.RequireAsync(@"\Broken ciphertext.bin"));
        var buf = new byte[2 * MiB];
        Assert.Equal(1 * MiB, await v.ReadAsync(h, 3 * MiB, buf.AsMemory(0, MiB))); // chunk 0 is fine
        Array.Clear(buf);
        var e = await Assert.ThrowsAsync<FsException>(() => v.ReadAsync(h, 4 * MiB, buf));
        Assert.Equal(NtStatus.DataError, e.Status);
        Assert.All(buf, b => Assert.Equal(0, b)); // nothing from the forged chunk reached the caller

        // A chunk swapped for another file's valid chunk, or a shortened one, is refused too.
        api.TamperDownload = (_, i, c) => i == 1 ? c[..(c.Length - 100)] : c;
        using var v2 = new SeyfVolume(api, k);
        var h2 = v2.Open(await v2.RequireAsync(@"\Broken ciphertext.bin"));
        var e2 = await Assert.ThrowsAsync<FsException>(() => v2.ReadAsync(h2, 4 * MiB, buf));
        Assert.Equal(NtStatus.DataError, e2.Status);
    }

    [Fact]
    public async Task The_server_receives_only_ciphertext()
    {
        var api = new InMemoryStorageApi();
        using var k = Keys();
        const string marker = "SEYFCANARYWINDOWS7Q";
        using (var v = new SeyfVolume(api, k))
        {
            await v.CloseAsync(await v.CreateAsync($@"\Folder {marker}", isDir: true));
            await WriteFile(v, $@"\Folder {marker}\report {marker}.txt", Encoding.UTF8.GetBytes($"content {marker} " + new string('x', 5000)));
            await v.RenameAsync($@"\Folder {marker}\report {marker}.txt", $@"\Folder {marker}\renamed {marker}.txt", false);
        }
        var all = api.Everything();
        Assert.DoesNotContain(marker, all);
        Assert.DoesNotContain(Enc.ToB64(k.XSk), all);
        Assert.DoesNotContain(Convert.ToHexString(k.XSk), all, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain(Enc.ToB64(k.EdSk), all);
    }

    [Fact]
    public async Task Lock_wipes_keys_and_cached_plaintext_and_refuses_further_access()
    {
        var api = new InMemoryStorageApi();
        using var k = Keys();
        await Seed(api, k, null, "a.bin", Data(3 * MiB, 5));
        var v = new SeyfVolume(api, k, new VolumeOptions { ChunkCacheBytes = 8 * MiB });
        var n = await v.RequireAsync(@"\a.bin");
        var key = n.Key!;
        await ReadAll(v, @"\a.bin");
        Assert.True(v.CachedPlaintextBytes > 0);
        v.Dispose();
        Assert.Equal(0, v.CachedPlaintextBytes);
        Assert.All(key, b => Assert.Equal(0, b));
        Assert.Null(n.Key);
        Assert.Equal("Seyf is locked.", (await Assert.ThrowsAsync<ObjectDisposedException>(() => v.ResolveAsync(@"\a.bin"))).Message);
    }

    [Fact]
    public async Task Chunk_cache_stays_within_its_bound()
    {
        var api = new InMemoryStorageApi();
        using var k = Keys();
        await Seed(api, k, null, "big.bin", Data(17 * MiB, 6));
        using var v = new SeyfVolume(api, k, new VolumeOptions { ChunkCacheBytes = 8 * MiB });
        await ReadAll(v, @"\big.bin");
        Assert.InRange(v.CachedPlaintextBytes, 1, 8 * MiB);
    }

    [Fact]
    public async Task Server_errors_map_to_Windows_statuses()
    {
        var api = new InMemoryStorageApi { Quota = 10 };
        using var k = Keys();
        using var v = new SeyfVolume(api, k);
        var h = await v.CreateAsync(@"\too big.bin", isDir: false);
        await v.WriteAsync(h, 0, new byte[100]);
        Assert.Equal(NtStatus.DiskFull, (await Assert.ThrowsAsync<FsException>(() => v.FlushAsync(h))).Status);
        Assert.Equal(NtStatus.NetworkUnreachable, SeyfVolume.Map(new SeyfApiException(0, "NETWORK")).Status);
        Assert.Equal(NtStatus.AccessDenied, SeyfVolume.Map(new SeyfApiException(401, "UNAUTHENTICATED")).Status);
        Assert.Equal(NtStatus.ObjectNameNotFound, SeyfVolume.Map(new SeyfApiException(404, "NOT_FOUND")).Status);
    }

    [Fact]
    public void Names_Windows_cannot_show_are_mapped_visibly()
    {
        Assert.Equal("a：b？.txt", SeyfVolume.WindowsName("a:b?.txt"));
        Assert.Equal("trailing．", SeyfVolume.WindowsName("trailing."));
        Assert.Equal("plain.txt", SeyfVolume.WindowsName("plain.txt"));
        Assert.Equal("Ｃon", SeyfVolume.WindowsName("con"));
        Assert.Equal("ＮUL.txt", SeyfVolume.WindowsName("NUL.txt"));
        Assert.Equal("ＣOM1.tar.gz", SeyfVolume.WindowsName("COM1.tar.gz"));
        Assert.Equal("console.txt", SeyfVolume.WindowsName("console.txt"));
        Assert.Equal("COM10", SeyfVolume.WindowsName("COM10"));
        Assert.Equal(255, SeyfVolume.WindowsName(new string('x', 400) + ".txt").Length);
    }

    /* ---------------- concurrency, wiping, abandon, names ---------------- */

    /// <summary>The in-memory server with small random delays, so concurrent calls really interleave.</summary>
    private sealed class SlowApi(InMemoryStorageApi inner) : IStorageApi
    {
        public Func<string, int, Task>? BeforeUploadChunk;
        public int Lists;
        private static Task D() => Task.Delay(Random.Shared.Next(1, 4));
        public async Task<StorageListResponse> ListAsync(string? dirId, CancellationToken ct = default) { Interlocked.Increment(ref Lists); await D(); return await inner.ListAsync(dirId, ct); }
        public async Task<AppFile> MetadataAsync(string id, CancellationToken ct = default) { await D(); return await inner.MetadataAsync(id, ct); }
        public async Task<AppFile> CreateAsync(CreateStorageRequest req, CancellationToken ct = default) { await D(); return await inner.CreateAsync(req, ct); }
        public async Task<AppFile> UploadChunkAsync(string id, int chunk, byte[] cipher, CancellationToken ct = default)
        {
            await D();
            if (BeforeUploadChunk is { } b) await b(id, chunk);
            return await inner.UploadChunkAsync(id, chunk, cipher, ct);
        }
        public async Task<byte[]> DownloadChunkAsync(string id, int chunk, CancellationToken ct = default) { await D(); return await inner.DownloadChunkAsync(id, chunk, ct); }
        public async Task<AppFile> RenameAsync(string id, RenameStorageRequest req, CancellationToken ct = default) { await D(); return await inner.RenameAsync(id, req, ct); }
        public async Task<int> MoveAsync(string[] ids, string? targetDirId, CancellationToken ct = default) { await D(); return await inner.MoveAsync(ids, targetDirId, ct); }
        public async Task<int> DeleteAsync(string id, CancellationToken ct = default) { await D(); return await inner.DeleteAsync(id, ct); }
        public async Task<StorageStatsResponse> StatsAsync(CancellationToken ct = default) { await D(); return await inner.StatsAsync(ct); }
    }

    /// <summary>The server goes away after the first chunk of a new file (so the clean-up delete fails too), then comes back.</summary>
    private sealed class OutageApi(InMemoryStorageApi inner) : IStorageApi
    {
        public bool Down;
        private bool _tripped;
        private void Check() { if (Down) throw new SeyfApiException(502, "BAD_GATEWAY", "down"); }
        public Task<StorageListResponse> ListAsync(string? dirId, CancellationToken ct = default) { Check(); return inner.ListAsync(dirId, ct); }
        public Task<AppFile> MetadataAsync(string id, CancellationToken ct = default) { Check(); return inner.MetadataAsync(id, ct); }
        public Task<AppFile> CreateAsync(CreateStorageRequest req, CancellationToken ct = default) { Check(); return inner.CreateAsync(req, ct); }
        public Task<AppFile> UploadChunkAsync(string id, int chunk, byte[] cipher, CancellationToken ct = default)
        {
            if (chunk == 1 && !_tripped) Down = _tripped = true; // dies mid-upload, once
            Check();
            return inner.UploadChunkAsync(id, chunk, cipher, ct);
        }
        public Task<byte[]> DownloadChunkAsync(string id, int chunk, CancellationToken ct = default) { Check(); return inner.DownloadChunkAsync(id, chunk, ct); }
        public Task<AppFile> RenameAsync(string id, RenameStorageRequest req, CancellationToken ct = default) { Check(); return inner.RenameAsync(id, req, ct); }
        public Task<int> MoveAsync(string[] ids, string? targetDirId, CancellationToken ct = default) { Check(); return inner.MoveAsync(ids, targetDirId, ct); }
        public Task<int> DeleteAsync(string id, CancellationToken ct = default) { Check(); return inner.DeleteAsync(id, ct); }
        public Task<StorageStatsResponse> StatsAsync(CancellationToken ct = default) { Check(); return inner.StatsAsync(ct); }
    }

    [Fact]
    public async Task A_new_file_saves_after_the_server_died_mid_upload_and_came_back()
    {
        var inner = new InMemoryStorageApi();
        var api = new OutageApi(inner);
        using var k = Keys();
        using var v = new SeyfVolume(api, k);
        var data = Data(6 * MiB, 7); // two chunks
        var h = await v.CreateAsync("\\Big.bin", isDir: false);
        await v.WriteAsync(h, 0, data);
        await Assert.ThrowsAsync<FsException>(() => v.CloseAsync(h));
        Assert.Single(inner.Rows); // the half upload is still on the server: deleting it failed too
        Assert.True(v.Peek("\\Big.bin")!.Dirty);

        api.Down = false; // the API is back; the next save (here: open and close again) must work
        var again = v.Open(v.Peek("\\Big.bin")!);
        await v.CloseAsync(again);
        var n = v.Peek("\\Big.bin")!;
        Assert.False(n.Dirty || n.Pending);
        var row = Assert.Single(inner.Rows).Value;
        Assert.NotNull(row.Finished);
        v.Invalidate(v.Root);
        Assert.Equal(data, await ReadAll(v, "\\Big.bin"));
    }

    [Fact]
    public async Task Dispose_during_concurrent_listings_does_not_throw_and_wipes_every_key()
    {
        var api = new InMemoryStorageApi();
        using var k = Keys();
        for (var i = 0; i < 30; i++) await Seed(api, k, null, $"file {i}.txt", [(byte)i]);
        for (var round = 0; round < 5; round++)
        {
            var v = new SeyfVolume(new SlowApi(api), k, new VolumeOptions { ListTtl = TimeSpan.Zero });
            var seen = new System.Collections.Concurrent.ConcurrentBag<Node>();
            using var stop = new CancellationTokenSource();
            var workers = Enumerable.Range(0, 12).Select(w => Task.Run(async () =>
            {
                while (true)
                {
                    try
                    {
                        foreach (var n in await v.ChildrenAsync(v.Root)) seen.Add(n);
                        if (w % 3 == 0) v.Invalidate(v.Root);
                    }
                    catch (ObjectDisposedException e)
                    {
                        Assert.Equal("Seyf is locked.", e.Message);
                        return;
                    }
                }
            })).ToList();
            await Task.Delay(30 + round * 7);
            v.Dispose();
            v.Dispose(); // idempotent
            await Task.WhenAll(workers);
            Assert.NotEmpty(seen);
            Assert.All(seen, n => Assert.Null(n.Key));
            Assert.Equal(0, v.CachedPlaintextBytes);
            v.Invalidate(v.Root); // still harmless after lock
        }
    }

    [Fact]
    public async Task Operations_after_lock_fail_with_the_same_locked_error()
    {
        var api = new InMemoryStorageApi();
        using var k = Keys();
        await Seed(api, k, null, "a.txt", [1, 2, 3]);
        var v = new SeyfVolume(api, k);
        var n = await v.RequireAsync(@"\a.txt");
        var h = v.Open(n);
        var created = await v.CreateAsync(@"\new.txt", isDir: false);
        await v.WriteAsync(created, 0, new byte[] { 9 });
        v.Dispose();
        Assert.Null(created.Node.Local);
        Assert.Null(created.Node.Key);
        var calls = new Func<Task>[]
        {
            () => v.ReadAsync(h, 0, new byte[3]),
            () => v.WriteAsync(h, 0, new byte[] { 1 }),
            () => v.SetSizeAsync(h, 1),
            () => v.FlushAsync(created),
            () => v.CreateAsync(@"\b.txt", isDir: false),
            () => v.RenameAsync(@"\a.txt", @"\c.txt", false),
            () => v.DeleteNodeAsync(n),
            () => v.ChildrenAsync(v.Root),
            () => v.SpaceAsync(),
            () => Task.FromResult(v.Open(n)),
        };
        foreach (var c in calls) Assert.Equal("Seyf is locked.", (await Assert.ThrowsAsync<ObjectDisposedException>(c)).Message);
        v.Abandon(created); // never throws
    }

    [Fact]
    public void Chunk_cache_zeroes_a_duplicate_or_refused_chunk_and_keeps_the_first()
    {
        using var cache = new ChunkCache(8 * MiB);
        var first = Data(1000, 7);
        var expected = (byte[])first.Clone();
        Assert.True(cache.Put("id", 0, first));
        var dup = Data(1000, 7);
        Assert.False(cache.Put("id", 0, dup));
        Assert.All(dup, b => Assert.Equal(0, b));
        var into = new byte[1000];
        Assert.True(cache.TryCopy("id", 0, 0, into, out var got));
        Assert.Equal(1000, got);
        Assert.Equal(expected, into);
        Assert.Equal(1000, cache.Bytes);

        var huge = Data(9 * MiB, 8);
        Assert.False(cache.Put("id", 1, huge));
        Assert.All(huge, b => Assert.Equal(0, b));

        cache.Dispose();
        Assert.All(first, b => Assert.Equal(0, b));
        var late = Data(10, 9);
        Assert.False(cache.Put("id", 2, late));
        Assert.All(late, b => Assert.Equal(0, b));
        Assert.Equal(0, cache.Bytes);
    }

    [Fact]
    public async Task Concurrent_reads_of_one_chunk_return_correct_data()
    {
        var api = new InMemoryStorageApi();
        using var k = Keys();
        var data = Data(5 * MiB, 10);
        await Seed(api, k, null, "x.bin", data);
        using var v = new SeyfVolume(new SlowApi(api), k);
        var n = await v.RequireAsync(@"\x.bin");
        var reads = Enumerable.Range(0, 8).Select(i => Task.Run(async () =>
        {
            var h = v.Open(n);
            var buf = new byte[1000];
            var off = 4 * MiB + i * 100;
            Assert.Equal(1000, await v.ReadAsync(h, off, buf));
            Assert.Equal(data.AsSpan(off, 1000).ToArray(), buf);
            await v.CloseAsync(h);
        }));
        await Task.WhenAll(reads);
        Assert.InRange(v.CachedPlaintextBytes, 1, 2 * 4 * MiB);
    }

    [Fact]
    public async Task Concurrent_flushes_of_one_node_upload_once_and_leave_no_temporary_file()
    {
        var api = new InMemoryStorageApi();
        using var k = Keys();
        await Seed(api, k, null, "Notes.md", Encoding.UTF8.GetBytes("old text"));
        var slow = new SlowApi(api);
        using var v = new SeyfVolume(slow, k);
        var h = v.Open(await v.RequireAsync(@"\Notes.md"));
        await v.TruncateOnOpenAsync(h);
        await v.WriteAsync(h, 0, Encoding.UTF8.GetBytes("new text"));
        var creates = api.RequestLog.Count(l => l.StartsWith("POST /storage "));
        await Task.WhenAll(Enumerable.Range(0, 6).Select(_ => Task.Run(() => v.FlushAsync(h))));
        Assert.Equal(creates + 1, api.RequestLog.Count(l => l.StartsWith("POST /storage ")));
        Assert.Single(api.Rows);
        Assert.False(h.Node.Dirty);
        await v.CloseAsync(h);

        using var v2 = new SeyfVolume(api, k);
        var names = (await v2.ChildrenAsync(v2.Root)).Select(c => c.Name).ToList();
        Assert.Equal(["Notes.md"], names);
        Assert.Equal("new text", Encoding.UTF8.GetString(await ReadAll(v2, @"\Notes.md")));

        // A new (pending) file flushed from several threads is created once too.
        var p = await v.CreateAsync(@"\fresh.txt", isDir: false);
        await v.WriteAsync(p, 0, Encoding.UTF8.GetBytes("fresh"));
        await Task.WhenAll(Enumerable.Range(0, 6).Select(_ => Task.Run(() => v.FlushAsync(p))));
        await v.CloseAsync(p);
        Assert.Equal(2, api.Rows.Count);
        Assert.Equal("fresh", Encoding.UTF8.GetString(await ReadAll(new SeyfVolume(api, k), @"\fresh.txt")));
    }

    [Fact]
    public async Task A_write_during_an_upload_keeps_the_node_dirty_until_it_is_saved()
    {
        var api = new InMemoryStorageApi();
        using var k = Keys();
        await Seed(api, k, null, "doc.txt", Encoding.UTF8.GetBytes("aaaa"));
        var slow = new SlowApi(api);
        using var v = new SeyfVolume(slow, k);
        var h = v.Open(await v.RequireAsync(@"\doc.txt"));
        await v.WriteAsync(h, 0, Encoding.UTF8.GetBytes("bbbb"));
        var once = 0;
        slow.BeforeUploadChunk = async (_, _) =>
        {
            if (Interlocked.Exchange(ref once, 1) == 0) await v.WriteAsync(h, 0, Encoding.UTF8.GetBytes("cccc"));
        };
        await v.FlushAsync(h);
        Assert.True(h.Node.Dirty);
        slow.BeforeUploadChunk = null;
        await v.CloseAsync(h);
        Assert.False(h.Node.Dirty);
        Assert.Single(api.Rows);
        Assert.Equal("cccc", Encoding.UTF8.GetString(await ReadAll(new SeyfVolume(api, k), @"\doc.txt")));
    }

    [Fact]
    public async Task Abandon_after_a_failed_upload_removes_the_pending_file_and_wipes_it()
    {
        var api = new InMemoryStorageApi { Quota = 10 };
        using var k = Keys();
        using var v = new SeyfVolume(api, k);
        var h = await v.CreateAsync(@"\too big.bin", isDir: false);
        await v.WriteAsync(h, 0, Data(100, 11));
        var n = h.Node;
        var key = n.Key!;
        Assert.Equal(NtStatus.DiskFull, (await Assert.ThrowsAsync<FsException>(() => v.CloseAsync(h))).Status);
        Assert.True(n.Pending);
        Assert.NotNull(n.Local);

        v.Abandon(h);
        v.Abandon(h); // idempotent
        Assert.False(n.Pending);
        Assert.False(n.Dirty);
        Assert.Null(n.Local);
        Assert.Null(n.Key);
        Assert.All(key, b => Assert.Equal(0, b));
        Assert.Null(await v.ResolveAsync(@"\too big.bin"));
        v.Invalidate(v.Root);
        Assert.Null(await v.ResolveAsync(@"\too big.bin"));
        Assert.Empty(api.Rows);

        // The older pattern (mark delete-on-close, close again) does the same.
        var h2 = await v.CreateAsync(@"\also big.bin", isDir: false);
        await v.WriteAsync(h2, 0, Data(100, 12));
        await Assert.ThrowsAsync<FsException>(() => v.CloseAsync(h2));
        h2.DeleteOnClose = true;
        await v.CloseAsync(h2);
        Assert.Null(h2.Node.Local);
        Assert.Null(await v.ResolveAsync(@"\also big.bin"));
    }

    [Fact]
    public async Task Items_gone_from_the_server_are_wiped_on_refresh_but_unsaved_new_files_survive()
    {
        var api = new InMemoryStorageApi();
        using var k = Keys();
        var id = await Seed(api, k, null, "gone.txt", [1, 2]);
        using var v = new SeyfVolume(api, k);
        var gone = await v.RequireAsync(@"\gone.txt");
        var key = gone.Key!;
        var pending = await v.CreateAsync(@"\local.txt", isDir: false);
        await v.WriteAsync(pending, 0, new byte[] { 5 });
        await api.DeleteAsync(id);
        v.Invalidate(v.Root);
        var kids = await v.ChildrenAsync(v.Root);
        Assert.DoesNotContain(gone, kids);
        Assert.Null(gone.Key);
        Assert.All(key, b => Assert.Equal(0, b));
        Assert.Contains(pending.Node, kids);
        Assert.NotNull(pending.Node.Key);

        // Refreshing a listing keeps the node's own key and does not swap in a copy.
        await Seed(api, k, null, "kept.txt", [3]);
        v.Invalidate(v.Root);
        var kept = await v.RequireAsync(@"\kept.txt");
        var keptKey = kept.Key;
        v.Invalidate(v.Root);
        Assert.Same(kept, await v.RequireAsync(@"\kept.txt"));
        Assert.Same(keptKey, kept.Key);
        Assert.Contains(keptKey!, b => b != 0);
    }

    [Fact]
    public async Task Concurrent_lookups_of_one_folder_share_one_request()
    {
        var api = new InMemoryStorageApi();
        using var k = Keys();
        await Seed(api, k, null, "a.txt", [1]);
        var slow = new SlowApi(api);
        using var v = new SeyfVolume(slow, k);
        var all = await Task.WhenAll(Enumerable.Range(0, 10).Select(_ => v.ChildrenAsync(v.Root)));
        Assert.Equal(1, slow.Lists);
        Assert.All(all, l => Assert.Same(all[0][0], Assert.Single(l)));
    }

    [Fact]
    public async Task Names_with_separators_or_control_characters_are_refused()
    {
        foreach (var bad in new[] { "", ".", "..", "a/b", "a\\b", "/", "a\u0001b", "tab\there", "a:b", "a*b", "a?b", "a|b", "a<b>", "\"q\"" })
            Assert.Equal(NtStatus.ObjectNameInvalid, Assert.Throws<FsException>(() => SeyfVolume.ValidateName(bad)).Status);
        // What the drive shows for such names (full-width look-alikes) is a valid name.
        SeyfVolume.ValidateName(SeyfVolume.WindowsName("a/b:c?.txt"));
        SeyfVolume.ValidateName("Müştəri — 😀.txt");

        var api = new InMemoryStorageApi();
        using var k = Keys();
        using var v = new SeyfVolume(api, k);
        Assert.Equal(NtStatus.ObjectNameInvalid, (await Assert.ThrowsAsync<FsException>(() => v.CreateAsync(@"\a/b.txt", isDir: false))).Status);
        Assert.Equal(NtStatus.ObjectNameInvalid, (await Assert.ThrowsAsync<FsException>(() => v.CreateAsync("\\x\u0007", isDir: true))).Status);
        await WriteFile(v, @"\a／b：c.txt", [1]);
        await v.RenameAsync(@"\a／b：c.txt", @"\d＼e.txt", replace: false);
        Assert.Equal(NtStatus.ObjectNameInvalid, (await Assert.ThrowsAsync<FsException>(() => v.RenameAsync(@"\d＼e.txt", @"\d/e.txt", false))).Status);
        Assert.Equal(NtStatus.ObjectNameInvalid, (await Assert.ThrowsAsync<FsException>(() => v.RenameAsync(@"\d＼e.txt", @"\", false))).Status);
        using var v2 = new SeyfVolume(api, k);
        Assert.NotNull(await v2.ResolveAsync(@"\d＼e.txt"));
    }
}
