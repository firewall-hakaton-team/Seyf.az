using System.Security.Cryptography;
using System.Text;
using Seyf.Core.Api;
using Seyf.Core.Auth;
using Seyf.Core.Crypto;
using Seyf.Core.Volume;
using Xunit;

namespace Seyf.Core.Tests;

/// <summary>Runs only when SEYF_LIVE_TOKEN is set (tools/windows-e2e/run-live-api.mjs sets it); skipped otherwise.</summary>
public sealed class LiveFactAttribute : FactAttribute
{
    public LiveFactAttribute()
    {
        if (string.IsNullOrEmpty(Environment.GetEnvironmentVariable("SEYF_LIVE_TOKEN"))) Skip = "live stack not configured (run tools/windows-e2e/run-live-api.mjs)";
    }
}

/// <summary>
/// The real API and storage behind Caddy, as Leyla, after tools/windows-e2e/seed.mjs. Same volume code as the drive; only
/// WinFsp is not in the loop. Creates its own files under /Projects with a unique name and deletes them again.
/// </summary>
[Trait("Category", "Live")]
public class LiveApiTests
{
    private static string Env(string k) => Environment.GetEnvironmentVariable(k) ?? throw new InvalidOperationException(k + " not set");

    private static SeyfApi Api()
    {
        var http = SeyfApi.CreateHttpClient(new Uri(Environment.GetEnvironmentVariable("SEYF_LIVE_API") ?? "https://seyf.localhost/api"),
            TlsTrust.CreateHandler(Environment.GetEnvironmentVariable("SEYF_CA_FILE")));
        var token = Env("SEYF_LIVE_TOKEN");
        return new SeyfApi(http, _ => Task.FromResult(token));
    }

    private static async Task<(SeyfApi Api, IdentityKeys Keys)> Leyla()
    {
        var api = Api();
        var me = await api.MeAsync();
        var keys = KeyVault.FromRecoveryCode(await api.MyKeysAsync(), me.UserId, Env("SEYF_RECOVERY_CODE"));
        return (api, keys);
    }

    private static string Fixture(string name)
    {
        for (var d = new DirectoryInfo(AppContext.BaseDirectory); d is not null; d = d.Parent)
        {
            var p = Path.Combine(d.FullName, "tools", "windows-e2e", "fixtures", name);
            if (File.Exists(p)) return p;
        }
        throw new FileNotFoundException(name);
    }

    private static async Task<byte[]> ReadAll(SeyfVolume v, string path)
    {
        var n = await v.RequireAsync(path);
        var h = v.Open(n);
        try
        {
            var o = new byte[n.Size];
            for (var at = 0; at < o.Length;)
            {
                var got = await v.ReadAsync(h, at, o.AsMemory(at, Math.Min(1 << 20, o.Length - at)));
                Assert.True(got > 0);
                at += got;
            }
            return o;
        }
        finally
        {
            await v.CloseAsync(h);
        }
    }

    private static async Task Write(SeyfVolume v, string path, byte[] data)
    {
        var h = await v.CreateAsync(path, isDir: false);
        for (var at = 0; at < data.Length; at += 1 << 20) await v.WriteAsync(h, at, data.AsMemory(at, Math.Min(1 << 20, data.Length - at)));
        await v.CloseAsync(h);
    }

    [LiveFact]
    public async Task Root_lists_the_seeded_items_and_files_read_back_exactly()
    {
        var (api, keys) = await Leyla();
        using var _ = keys;
        using var v = new SeyfVolume(api, keys);
        var names = (await v.ChildrenAsync(v.Root)).Select(n => n.Name).ToHashSet();
        foreach (var n in new[] { "Projects", "Finance", "Design", "Broken", "Notes.md", "Annual report 2026.pdf" }) Assert.Contains(n, names);
        Assert.Equal(await File.ReadAllBytesAsync(Fixture("Notes.md")), await ReadAll(v, @"\Notes.md"));
        Assert.Equal(SHA256.HashData(await File.ReadAllBytesAsync(Fixture("Annual report 2026.pdf"))), SHA256.HashData(await ReadAll(v, @"\Annual report 2026.pdf")));
    }

    [LiveFact]
    public async Task Tampered_ciphertext_fails_closed()
    {
        var (api, keys) = await Leyla();
        using var _ = keys;
        using var v = new SeyfVolume(api, keys);
        var n = await v.RequireAsync(@"\Broken\Broken ciphertext.bin");
        var h = v.Open(n);
        var buf = new byte[n.Size];
        var e = await Assert.ThrowsAsync<FsException>(() => v.ReadAsync(h, 0, buf));
        Assert.Equal(NtStatus.DataError, e.Status);
        Assert.All(buf, b => Assert.Equal(0, b));
        await v.CloseAsync(h);
    }

    [LiveFact]
    public async Task Create_multi_chunk_zero_byte_unicode_rename_and_delete_round_trip()
    {
        var (api, keys) = await Leyla();
        using var _ = keys;
        var tag = Enc.RandomUuidV4()[..8];
        var big = RandomNumberGenerator.GetBytes(9 * 1024 * 1024 + 123);
        var uni = $@"\Projects\Müştəri İcmalı — {tag} 😀.txt";
        using (var v = new SeyfVolume(api, keys))
        {
            await Write(v, $@"\Projects\live-{tag}.bin", big);
            await Write(v, $@"\Projects\empty-{tag}.txt", []);
            await Write(v, uni, Encoding.UTF8.GetBytes("Salam"));
            var folder = await v.CreateAsync($@"\Projects\folder-{tag}", isDir: true);
            await v.CloseAsync(folder);
        }
        // A fresh volume sees only what the server holds.
        using (var v = new SeyfVolume(api, keys))
        {
            Assert.Equal(SHA256.HashData(big), SHA256.HashData(await ReadAll(v, $@"\Projects\live-{tag}.bin")));
            Assert.Equal(0, (await v.RequireAsync($@"\Projects\empty-{tag}.txt")).Size);
            Assert.Equal("Salam", Encoding.UTF8.GetString(await ReadAll(v, uni)));
            await v.RenameAsync($@"\Projects\live-{tag}.bin", $@"\Projects\folder-{tag}\moved-{tag}.bin", replace: false);
        }
        using (var v = new SeyfVolume(api, keys))
        {
            Assert.Null(await v.ResolveAsync($@"\Projects\live-{tag}.bin"));
            Assert.Equal(big.Length, (await v.RequireAsync($@"\Projects\folder-{tag}\moved-{tag}.bin")).Size);
            foreach (var p in new[] { $@"\Projects\folder-{tag}\moved-{tag}.bin", $@"\Projects\folder-{tag}", $@"\Projects\empty-{tag}.txt", uni })
                await v.DeleteNodeAsync(await v.RequireAsync(p));
        }
        using (var v = new SeyfVolume(api, keys))
        {
            var left = (await v.ChildrenAsync(await v.RequireAsync(@"\Projects"))).Where(n => n.Name.Contains(tag)).ToList();
            Assert.Empty(left);
        }
    }
}
