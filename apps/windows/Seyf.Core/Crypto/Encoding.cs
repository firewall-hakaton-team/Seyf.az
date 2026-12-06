using System.Text;
using System.Text.RegularExpressions;

namespace Seyf.Core.Crypto;

/// <summary>Byte encodings with the exact rules of packages/crypto (strict base64, lowercase UUIDs, Crockford base32).</summary>
public static partial class Enc
{
    public static readonly UTF8Encoding Utf8Strict = new(encoderShouldEmitUTF8Identifier: false, throwOnInvalidBytes: true);

    [GeneratedRegex("^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$")]
    private static partial Regex B64Re();

    [GeneratedRegex("^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")]
    private static partial Regex UuidRe();

    public static string ToB64(ReadOnlySpan<byte> b) => Convert.ToBase64String(b);

    /// <summary>Strict: standard alphabet, padding, canonical trailing bits.</summary>
    public static byte[] FromB64(string s)
    {
        if (s is null || !B64Re().IsMatch(s)) throw new FormatException("malformed base64");
        var b = Convert.FromBase64String(s);
        if (Convert.ToBase64String(b) != s) throw new FormatException("non-canonical base64");
        return b;
    }

    public static bool IsUuid(string? s) => s is not null && UuidRe().IsMatch(s);

    /// <summary>Lowercase canonical 8-4-4-4-12 only, like the contracts.</summary>
    public static byte[] UuidToBytes(string uuid)
    {
        if (!IsUuid(uuid)) throw new FormatException("malformed UUID");
        return Convert.FromHexString(uuid.Replace("-", ""));
    }

    public static string BytesToUuid(ReadOnlySpan<byte> b)
    {
        if (b.Length != 16) throw new ArgumentException("UUID must be 16 bytes");
        var h = Hex(b);
        return $"{h[..8]}-{h[8..12]}-{h[12..16]}-{h[16..20]}-{h[20..]}";
    }

    public static string RandomUuidV4()
    {
        var b = Sodium.RandomBytes(16);
        b[6] = (byte)((b[6] & 0x0f) | 0x40);
        b[8] = (byte)((b[8] & 0x3f) | 0x80);
        return BytesToUuid(b);
    }

    public static string Hex(ReadOnlySpan<byte> b) => Convert.ToHexString(b).ToLowerInvariant();

    public static byte[] U32Be(uint n) => [(byte)(n >> 24), (byte)(n >> 16), (byte)(n >> 8), (byte)n];

    public static byte[] Utf8(string s) => Utf8Strict.GetBytes(s);

    public static byte[] Concat(params byte[][] parts)
    {
        var o = new byte[parts.Sum(p => p.Length)];
        var at = 0;
        foreach (var p in parts)
        {
            p.CopyTo(o, at);
            at += p.Length;
        }
        return o;
    }

    private const string Crockford = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

    public static string CrockfordEncode(ReadOnlySpan<byte> b)
    {
        var sb = new StringBuilder();
        int acc = 0, bits = 0;
        foreach (var x in b)
        {
            acc = (acc << 8) | x;
            bits += 8;
            while (bits >= 5)
            {
                bits -= 5;
                sb.Append(Crockford[(acc >> bits) & 31]);
            }
            acc &= (1 << bits) - 1;
        }
        if (bits > 0) sb.Append(Crockford[(acc << (5 - bits)) & 31]);
        return sb.ToString();
    }

    public static byte[]? CrockfordDecode(string s, int byteLen)
    {
        if (s.Length != (byteLen * 8 + 4) / 5) return null;
        var o = new byte[byteLen];
        int acc = 0, bits = 0, at = 0;
        foreach (var ch in s)
        {
            var v = Crockford.IndexOf(ch);
            if (v < 0) return null;
            acc = (acc << 5) | v;
            bits += 5;
            if (bits >= 8)
            {
                bits -= 8;
                if (at < byteLen) o[at++] = (byte)((acc >> bits) & 0xff);
                acc &= (1 << bits) - 1;
            }
        }
        if (at != byteLen || acc != 0) return null;
        return o;
    }

    public static string Group(string s, int size, string sep) =>
        string.Join(sep, Enumerable.Range(0, (s.Length + size - 1) / size).Select(i => s.Substring(i * size, Math.Min(size, s.Length - i * size))));

    public static bool FixedEquals(ReadOnlySpan<byte> a, ReadOnlySpan<byte> b) =>
        System.Security.Cryptography.CryptographicOperations.FixedTimeEquals(a, b);
}
