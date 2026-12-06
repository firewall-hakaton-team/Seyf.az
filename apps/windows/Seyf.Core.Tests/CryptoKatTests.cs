using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Seyf.Core.Crypto;
using Xunit;

namespace Seyf.Core.Tests;

/// <summary>Byte-for-byte compatibility with packages/crypto, using vectors from tools/windows-e2e/gen-kats.mjs.</summary>
public class CryptoKatTests
{
    private static readonly JsonElement K = JsonDocument.Parse(File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "kats.json"))).RootElement;
    private static string S(JsonElement e, string k) => e.GetProperty(k).GetString()!;
    private static byte[] B(JsonElement e, string k) => Convert.FromBase64String(S(e, k));
    private static readonly JsonElement Id = K.GetProperty("identity");
    private static readonly JsonElement File_ = K.GetProperty("file");
    private static string FileId => S(File_, "fileId");
    private static byte[] FileKey => B(File_, "fileKey");

    private static byte[] Pattern(long offset, int len)
    {
        var b = new byte[len];
        for (var i = 0; i < len; i++) b[i] = (byte)(((offset + i) * 31 + 7) & 0xff);
        return b;
    }

    private static string Sha(byte[] b) => Convert.ToHexString(SHA256.HashData(b)).ToLowerInvariant();

    private static KeyRecord Record() => Identity.VerifyKeyRecord(B(Id, "keyRecord"), B(Id, "krSig"), S(Id, "userId"));

    [Fact]
    public void Key_record_verifies_and_rejects_the_wrong_user_or_a_flipped_byte()
    {
        var r = Record();
        Assert.Equal(B(Id, "edPk"), r.EdPk);
        Assert.Equal(B(Id, "xPk"), r.XPk);
        Assert.Throws<CryptographicFailure>(() => Identity.VerifyKeyRecord(B(Id, "keyRecord"), B(Id, "krSig"), "7a2d3c4b-5e6f-4a70-9b81-ac3d4e5f6071"));
        var kr = B(Id, "keyRecord");
        kr[40] ^= 1;
        Assert.Throws<CryptographicFailure>(() => Identity.VerifyKeyRecord(kr, B(Id, "krSig"), S(Id, "userId")));
    }

    [Fact]
    public void Fingerprint_matches_the_web_app()
    {
        var fp = Identity.Fingerprint(S(Id, "userId"), B(Id, "edPk"), B(Id, "xPk"));
        Assert.Equal(S(Id, "fingerprintHex"), Enc.Hex(fp));
        Assert.Equal(S(Id, "fingerprintText"), Identity.FormatFingerprint(fp));
    }

    [Fact]
    public void Recovery_code_unwraps_the_backup_to_the_exact_keys()
    {
        var code = Identity.ParseRecoveryCode(S(Id, "recoveryCode").ToLowerInvariant().Replace("-", " "));
        using var keys = Identity.UnwrapBackup(B(Id, "backup"), code, Record());
        Assert.Equal(B(Id, "xSk"), keys.XSk);
        Assert.Equal(B(Id, "edSk"), keys.EdSk);
        code[0] ^= 1;
        Assert.Throws<CryptographicFailure>(() => Identity.UnwrapBackup(B(Id, "backup"), code, Record()));
        Assert.Throws<CryptographicFailure>(() => Identity.ParseRecoveryCode("ABCD-EFGH"));
    }

    [Fact]
    public void Key_export_file_from_the_web_app_imports()
    {
        var ke = K.GetProperty("keyExport");
        var json = ke.GetProperty("file").GetRawText();
        using var keys = KeyExport.Import(json, S(ke, "passphrase"));
        Assert.Equal(B(Id, "xSk"), keys.XSk);
        Assert.Equal(B(Id, "edSk"), keys.EdSk);
        Assert.Throws<CryptographicFailure>(() => KeyExport.Import(json, "wrong passphrase!!"));
        var weak = json.Replace("268435456", "65536");
        Assert.Throws<CryptographicFailure>(() => KeyExport.Import(weak, S(ke, "passphrase")));
    }

    [Fact]
    public void Search_key_matches()
    {
        Assert.Equal(S(Id, "searchKey"), Enc.Hex(DriveCrypto.SearchKey(B(Id, "xSk"))));
    }

    [Fact]
    public void Sealed_file_key_opens_and_is_bound_to_the_file_id()
    {
        var key = DriveCrypto.OpenFileKey(S(File_, "encryptedKey"), FileId, B(Id, "xPk"), B(Id, "xSk"));
        Assert.Equal(FileKey, key);
        Assert.Throws<CryptographicFailure>(() => DriveCrypto.OpenFileKey(S(File_, "encryptedKey"), "7a2d3c4b-5e6f-4a70-9b81-ac3d4e5f6071", B(Id, "xPk"), B(Id, "xSk")));
        // round trip: what the desktop seals, the reference format opens
        var sealedKey = DriveCrypto.SealFileKey(FileKey, FileId, B(Id, "xPk"));
        Assert.Equal(FileKey, DriveCrypto.OpenFileKey(sealedKey, FileId, B(Id, "xPk"), B(Id, "xSk")));
    }

    [Fact]
    public void Names_decrypt_reencrypt_and_hash_like_the_reference()
    {
        var search = DriveCrypto.SearchKey(B(Id, "xSk"));
        foreach (var n in K.GetProperty("names").EnumerateArray())
        {
            var name = S(n, "name");
            var enc = S(n, "encryptedName");
            Assert.Equal(name, DriveCrypto.DecryptName(enc, FileKey, FileId));
            var nonce = Convert.FromBase64String(enc)[..24];
            Assert.Equal(enc, DriveCrypto.EncryptName(name, FileKey, FileId, nonce));
            Assert.Equal(S(n, "nameHash"), DriveCrypto.NameHash(name, search));
            Assert.Equal(n.GetProperty("searchTokens").EnumerateArray().Select(t => t.GetString()).ToArray(), DriveCrypto.SearchTokens(name, search));
            Assert.Throws<CryptographicFailure>(() => DriveCrypto.DecryptName(enc, B(File_, "otherKey"), FileId));
        }
    }

    [Fact]
    public void Small_and_empty_chunks_match_and_fail_closed()
    {
        var small = K.GetProperty("chunks").GetProperty("small");
        var ct = B(small, "ct");
        Assert.Equal(S(small, "plain"), Encoding.UTF8.GetString(DriveCrypto.DecryptChunk(ct, FileKey, FileId, 0, 1)));
        Assert.Equal(ct, DriveCrypto.EncryptChunk(Encoding.UTF8.GetBytes(S(small, "plain")), FileKey, FileId, 0, 1, ct[..24]));
        // wrong key, wrong index/total, flipped byte anywhere: no plaintext
        Assert.Throws<CryptographicFailure>(() => DriveCrypto.DecryptChunk(ct, B(File_, "otherKey"), FileId, 0, 1));
        Assert.Throws<CryptographicFailure>(() => DriveCrypto.DecryptChunk(ct, FileKey, FileId, 0, 2));
        foreach (var at in new[] { 0, 23, 24, ct.Length - 1 })
        {
            var bad = (byte[])ct.Clone();
            bad[at] ^= 0x01;
            Assert.Throws<CryptographicFailure>(() => DriveCrypto.DecryptChunk(bad, FileKey, FileId, 0, 1));
        }
        Assert.Throws<CryptographicFailure>(() => DriveCrypto.DecryptChunk(ct[..39], FileKey, FileId, 0, 1));

        var empty = B(K.GetProperty("chunks").GetProperty("empty"), "ct");
        Assert.Equal(40, empty.Length);
        Assert.Empty(DriveCrypto.DecryptChunk(empty, FileKey, FileId, 0, 1));
        Assert.Equal(empty, DriveCrypto.EncryptChunk([], FileKey, FileId, 0, 1, empty[..24]));
    }

    [Fact]
    public void Full_4MiB_chunk_is_byte_identical()
    {
        var full = K.GetProperty("chunks").GetProperty("full");
        var plain = Pattern(0, full.GetProperty("plainLen").GetInt32());
        var ct = DriveCrypto.EncryptChunk(plain, FileKey, FileId, 0, 1, B(full, "nonce"));
        Assert.Equal(S(full, "sha256"), Sha(ct));
        Assert.Equal(DriveCrypto.ChunkSize + DriveCrypto.ChunkOverhead, ct.Length);
        Assert.Equal(plain, DriveCrypto.DecryptChunk(ct, FileKey, FileId, 0, 1));
    }

    [Fact]
    public void Multi_chunk_file_is_byte_identical_and_chunks_cannot_be_reordered()
    {
        var multi = K.GetProperty("chunks").GetProperty("multi");
        var size = multi.GetProperty("size").GetInt64();
        var total = multi.GetProperty("total").GetInt32();
        Assert.Equal(total, DriveCrypto.ChunkCount(size));
        var cts = new List<byte[]>();
        foreach (var c in multi.GetProperty("chunks").EnumerateArray())
        {
            var i = c.GetProperty("index").GetInt32();
            var plain = Pattern((long)i * DriveCrypto.ChunkSize, c.GetProperty("plainLen").GetInt32());
            var ct = DriveCrypto.EncryptChunk(plain, FileKey, FileId, i, total, B(c, "nonce"));
            Assert.Equal(S(c, "sha256"), Sha(ct));
            if (c.TryGetProperty("ct", out _)) Assert.Equal(B(c, "ct"), ct);
            cts.Add(ct);
        }
        Assert.Throws<CryptographicFailure>(() => DriveCrypto.DecryptChunk(cts[1], FileKey, FileId, 0, total));
        Assert.Throws<CryptographicFailure>(() => DriveCrypto.DecryptChunk(cts[2], FileKey, FileId, 2, total + 1));
    }

    [Fact]
    public void Chunk_count_matches()
    {
        Assert.Equal(1, DriveCrypto.ChunkCount(0));
        Assert.Equal(1, DriveCrypto.ChunkCount(DriveCrypto.ChunkSize));
        Assert.Equal(2, DriveCrypto.ChunkCount(DriveCrypto.ChunkSize + 1));
    }
}
