using System.Globalization;
using System.Text;

namespace Seyf.Core.Crypto;

/// <summary>
/// seyf-drive-v1, ported line for line from packages/crypto/src/drive.ts. Same labels, KDF ids and contexts, sizes and
/// associated data; pinned by known-answer tests generated from the TypeScript reference.
/// </summary>
public static class DriveCrypto
{
    public const int ChunkSize = 4 * 1024 * 1024;
    public const int NonceLen = 24;
    public const int TagLen = 16;
    public const int ChunkOverhead = NonceLen + TagLen;
    public const int NameMax = 1024;
    public const string Cipher = "seyf-drive-v1";
    public const string DirMime = "dir";

    private const byte DriveVersion = 0x02;
    private const int KeyPlainLen = 1 + 16 + 32;
    private const int KeySealedLen = KeyPlainLen + 48;

    private const string LabelSearch = "seyf/v1/drive-search";
    private const string LabelName = "seyf/v1/drive-name|";
    private const string LabelNameHash = "seyf/v1/drive-name-hash|";
    private const string LabelToken = "seyf/v1/drive-token|";
    private const string LabelChunk = "seyf/v1/drive-chunk";

    private static readonly (ulong Id, string Ctx) KdfSearch = (1, "seyfdrsk");
    private static readonly (ulong Id, string Ctx) KdfName = (2, "seyfdrnm");
    private static readonly (ulong Id, string Ctx) KdfChunk = (3, "seyfdrch");

    public static byte[] SearchKey(ReadOnlySpan<byte> xSk)
    {
        if (xSk.Length != 32) throw new ArgumentException("xSk must be 32 bytes");
        var input = Enc.Concat(Enc.Utf8(LabelSearch), xSk.ToArray());
        var root = Sodium.GenericHash(32, input, default);
        try
        {
            return Sodium.KdfDerive(32, KdfSearch.Id, KdfSearch.Ctx, root);
        }
        finally
        {
            Sodium.Zero(input);
            Sodium.Zero(root);
        }
    }

    public static byte[] GenerateFileKey() => Sodium.RandomBytes(32);

    public static string SealFileKey(byte[] fileKey, string fileId, byte[] ownXPk)
    {
        RequireKey(fileKey, "file key");
        var pt = Enc.Concat([DriveVersion], Enc.UuidToBytes(fileId), fileKey);
        try
        {
            var sealedKey = Sodium.BoxSeal(pt, ownXPk);
            if (sealedKey.Length != KeySealedLen) throw new InvalidOperationException("sealed drive key length");
            return Enc.ToB64(sealedKey);
        }
        finally
        {
            Sodium.Zero(pt);
        }
    }

    /// <summary>Opens the 97-byte sealed key and checks it is bound to this file id.</summary>
    public static byte[] OpenFileKey(string encryptedKey, string fileId, byte[] xPk, byte[] xSk)
    {
        var fid = Enc.UuidToBytes(fileId);
        byte[] sealedKey;
        try { sealedKey = Enc.FromB64(encryptedKey); }
        catch (FormatException) { throw new CryptographicFailure("drive key is not valid base64"); }
        if (sealedKey.Length != KeySealedLen) throw new CryptographicFailure("drive key has the wrong length");
        var pt = Sodium.BoxSealOpen(sealedKey, xPk, xSk);
        try
        {
            if (pt.Length != KeyPlainLen || pt[0] != DriveVersion || !Enc.FixedEquals(pt.AsSpan(1, 16), fid))
                throw new CryptographicFailure("drive key is not bound to this file");
            return pt[17..KeyPlainLen];
        }
        finally
        {
            Sodium.Zero(pt);
        }
    }

    public static string EncryptName(string name, byte[] fileKey, string fileId) => EncryptName(name, fileKey, fileId, Sodium.RandomBytes(NonceLen));

    internal static string EncryptName(string name, byte[] fileKey, string fileId, byte[] nonce)
    {
        var pt = NameBytes(name);
        RequireKey(fileKey, "file key");
        Enc.UuidToBytes(fileId);
        var kn = Sodium.KdfDerive(32, KdfName.Id, KdfName.Ctx, fileKey);
        try
        {
            var ct = Sodium.AeadEncrypt(pt, Enc.Utf8(LabelName + fileId), nonce, kn);
            return Enc.ToB64(Enc.Concat(nonce, ct));
        }
        finally
        {
            Sodium.Zero(kn);
            Sodium.Zero(pt);
        }
    }

    public static string DecryptName(string encryptedName, byte[] fileKey, string fileId)
    {
        RequireKey(fileKey, "file key");
        Enc.UuidToBytes(fileId);
        byte[] blob;
        try { blob = Enc.FromB64(encryptedName); }
        catch (FormatException) { throw new CryptographicFailure("name is not valid base64"); }
        if (blob.Length < NonceLen + TagLen + 1 || blob.Length > NonceLen + TagLen + NameMax) throw new CryptographicFailure("name ciphertext has the wrong length");
        var kn = Sodium.KdfDerive(32, KdfName.Id, KdfName.Ctx, fileKey);
        byte[] pt;
        try
        {
            pt = Sodium.AeadDecrypt(blob.AsSpan(NonceLen), Enc.Utf8(LabelName + fileId), blob.AsSpan(0, NonceLen), kn);
        }
        finally
        {
            Sodium.Zero(kn);
        }
        try
        {
            return Enc.Utf8Strict.GetString(pt);
        }
        catch (DecoderFallbackException)
        {
            throw new CryptographicFailure("name is not valid UTF-8");
        }
        finally
        {
            Sodium.Zero(pt);
        }
    }

    public static string NameHash(string name, byte[] searchKey)
    {
        RequireKey(searchKey, "search key");
        NameBytes(name);
        return Enc.Hex(Sodium.GenericHash(32, Enc.Utf8(LabelNameHash + name), searchKey));
    }

    public static string[] SearchTokens(string name, byte[] searchKey)
    {
        RequireKey(searchKey, "search key");
        NameBytes(name);
        return TagTokens(name, searchKey).Select(t => $"{t.Tag}:{t.Weight}").ToArray();
    }

    public static int ChunkCount(long size)
    {
        if (size < 0) throw new ArgumentOutOfRangeException(nameof(size));
        return (int)Math.Max(1, (size + ChunkSize - 1) / ChunkSize);
    }

    public static byte[] EncryptChunk(ReadOnlySpan<byte> plain, byte[] fileKey, string fileId, int index, int total) =>
        EncryptChunk(plain, fileKey, fileId, index, total, Sodium.RandomBytes(NonceLen));

    internal static byte[] EncryptChunk(ReadOnlySpan<byte> plain, byte[] fileKey, string fileId, int index, int total, byte[] nonce)
    {
        if (plain.Length > ChunkSize) throw new ArgumentException($"chunk must be at most {ChunkSize} bytes");
        RequireKey(fileKey, "file key");
        var fid = Enc.UuidToBytes(fileId);
        RequirePosition(index, total);
        var kc = Sodium.KdfDerive(32, KdfChunk.Id, KdfChunk.Ctx, fileKey);
        try
        {
            var ct = Sodium.AeadEncrypt(plain, ChunkAd(fid, index, total), nonce, kc);
            var o = new byte[NonceLen + ct.Length];
            nonce.CopyTo(o, 0);
            ct.CopyTo(o, NonceLen);
            return o;
        }
        finally
        {
            Sodium.Zero(kc);
        }
    }

    /// <summary>Fails closed: throws unless the chunk authenticates for this file, index and total.</summary>
    public static byte[] DecryptChunk(ReadOnlySpan<byte> cipher, byte[] fileKey, string fileId, int index, int total)
    {
        RequireKey(fileKey, "file key");
        var fid = Enc.UuidToBytes(fileId);
        RequirePosition(index, total);
        if (cipher.Length < ChunkOverhead || cipher.Length > ChunkSize + ChunkOverhead) throw new CryptographicFailure("chunk ciphertext has the wrong length");
        var kc = Sodium.KdfDerive(32, KdfChunk.Id, KdfChunk.Ctx, fileKey);
        try
        {
            return Sodium.AeadDecrypt(cipher[NonceLen..], ChunkAd(fid, index, total), cipher[..NonceLen], kc);
        }
        catch (CryptographicFailure)
        {
            throw new CryptographicFailure($"chunk {index} does not authenticate");
        }
        finally
        {
            Sodium.Zero(kc);
        }
    }

    private static byte[] ChunkAd(byte[] fid, int index, int total) => Enc.Concat(Enc.Utf8(LabelChunk), fid, Enc.U32Be((uint)index), Enc.U32Be((uint)total));

    private static void RequireKey(byte[]? k, string what)
    {
        if (k is null || k.Length != 32) throw new ArgumentException($"{what} must be 32 bytes");
    }

    private static void RequirePosition(int index, int total)
    {
        if (total < 1) throw new ArgumentException("total must be a positive 32-bit integer");
        if (index < 0 || index >= total) throw new ArgumentException("index must be below total");
    }

    private static byte[] NameBytes(string name)
    {
        if (string.IsNullOrEmpty(name)) throw new ArgumentException("name must be a non-empty string");
        byte[] b;
        try { b = Enc.Utf8(name); }
        catch (EncoderFallbackException) { throw new ArgumentException("name is not well-formed Unicode"); }
        if (b.Length > NameMax) throw new ArgumentException($"name must be at most {NameMax} bytes");
        return b;
    }

    /* ---------------- search tokens (drive.ts tokenize/tagTokens) ---------------- */

    private static bool IsWordChar(Rune r)
    {
        // \p{Alphabetic}\p{Nd}\p{Nl}\p{No}. Letters stand in for Alphabetic; the rare Other_Alphabetic marks are not matched
        // (documented in docs/windows-client.md: search tokens may differ for some Indic scripts; search only, never names).
        switch (Rune.GetUnicodeCategory(r))
        {
            case UnicodeCategory.UppercaseLetter:
            case UnicodeCategory.LowercaseLetter:
            case UnicodeCategory.TitlecaseLetter:
            case UnicodeCategory.ModifierLetter:
            case UnicodeCategory.OtherLetter:
            case UnicodeCategory.DecimalDigitNumber:
            case UnicodeCategory.LetterNumber:
            case UnicodeCategory.OtherNumber:
                return true;
            default:
                return false;
        }
    }

    internal static List<(string Word, int Weight)> Tokenize(string input)
    {
        var counts = new Dictionary<string, int>(StringComparer.Ordinal);
        var order = new List<string>();
        void Take(List<Rune> w)
        {
            if (w.Count < 2) return;
            var s = string.Concat(w.Select(r => r.ToString())).ToLowerInvariant();
            if (counts.TryGetValue(s, out var n)) counts[s] = n + 1;
            else
            {
                counts[s] = 1;
                order.Add(s);
            }
        }
        var folded = input.ToLowerInvariant().Normalize(NormalizationForm.FormD).Replace("̇", "").Normalize(NormalizationForm.FormC);
        var word = new List<Rune>();
        foreach (var r in folded.EnumerateRunes())
        {
            if (IsWordChar(r)) word.Add(r);
            else
            {
                Take(word);
                word = [];
            }
        }
        Take(word);
        var list = order.Select(w => (Word: w, Weight: counts[w])).ToList();
        list.Sort((a, b) => b.Weight != a.Weight ? b.Weight - a.Weight : CompareCodePoints(b.Word, a.Word));
        return list;
    }

    private static int CompareCodePoints(string a, string b)
    {
        var x = a.EnumerateRunes().ToArray();
        var y = b.EnumerateRunes().ToArray();
        var n = Math.Min(x.Length, y.Length);
        for (var i = 0; i < n; i++)
        {
            var d = x[i].Value - y[i].Value;
            if (d != 0) return d;
        }
        return x.Length - y.Length;
    }

    private static List<(string Tag, int Weight)> TagTokens(string input, byte[] key)
    {
        var byTag = new Dictionary<string, int>(StringComparer.Ordinal);
        var order = new List<string>();
        foreach (var (word, weight) in Tokenize(input))
        {
            var tag = Enc.Hex(Sodium.GenericHash(16, Enc.Utf8(LabelToken + word), key));
            if (byTag.TryAdd(tag, weight)) order.Add(tag);
        }
        var list = order.Select(t => (Tag: t, Weight: byTag[t])).ToList();
        list.Sort((a, b) => b.Weight != a.Weight ? b.Weight - a.Weight : string.CompareOrdinal(a.Tag, b.Tag));
        return list;
    }
}
