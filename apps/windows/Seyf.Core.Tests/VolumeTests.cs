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
        Assert.Equal(NtStatus.AccessDenied, (await Assert.ThrowsAsync<FsException>(() => v.ResolveAsync(@"\a.bin"))).Status);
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
}
