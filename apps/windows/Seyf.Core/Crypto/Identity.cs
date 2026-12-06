using System.Text;
using System.Text.Json;

namespace Seyf.Core.Crypto;

/// <summary>The user's identity keys. Secret halves are wiped by <see cref="Dispose"/> (lock, sign-out, unmount).</summary>
public sealed class IdentityKeys(string userId, byte[] edPk, byte[] edSk, byte[] xPk, byte[] xSk) : IDisposable
{
    public string UserId { get; } = userId;
    public byte[] EdPk { get; } = edPk;
    public byte[] EdSk { get; } = edSk;
    public byte[] XPk { get; } = xPk;
    public byte[] XSk { get; } = xSk;
    public bool Disposed { get; private set; }

    public void Dispose()
    {
        if (Disposed) return;
        Sodium.Zero(EdSk);
        Sodium.Zero(XSk);
        Disposed = true;
    }
}

public sealed record KeyRecord(string UserId, byte[] EdPk, byte[] XPk, ulong CreatedAt);

/// <summary>crypto-spec §1 (key record, fingerprint) and §2 (recovery code, backup), as in packages/crypto/src/index.ts.</summary>
public static class Identity
{
    private const string LabelKeyRecord = "seyf/v1/keyrecord\n";
    private const string LabelFp = "seyf/v1/fp";
    private const string LabelRecoveryWrap = "seyf/v1/recovery-wrap";
    private const string LabelKeyBackup = "seyf/v1/keybackup|";
    private const int KeyRecordLen = 18 + 16 + 32 + 32 + 8;
    private const int BackupLen = 24 + 64 + 16;

    /// <summary>Verifies KR under the ed_pk inside it and requires its user id to be <paramref name="expectedUserId"/>.</summary>
    public static KeyRecord VerifyKeyRecord(byte[] keyRecord, byte[] krSig, string expectedUserId)
    {
        var expected = Enc.UuidToBytes(expectedUserId);
        var label = Enc.Utf8(LabelKeyRecord);
        if (keyRecord.Length != KeyRecordLen) throw new CryptographicFailure("key record has the wrong length");
        if (!keyRecord.AsSpan(0, label.Length).SequenceEqual(label)) throw new CryptographicFailure("key record label mismatch");
        var o = label.Length;
        var uid = keyRecord[o..(o += 16)];
        var edPk = keyRecord[o..(o += 32)];
        var xPk = keyRecord[o..(o += 32)];
        ulong created = 0;
        for (var i = 0; i < 8; i++) created = (created << 8) | keyRecord[o + i];
        if (!Sodium.SignVerifyDetached(krSig, keyRecord, edPk)) throw new CryptographicFailure("key record signature does not verify");
        if (!uid.AsSpan().SequenceEqual(expected)) throw new CryptographicFailure("key record belongs to a different user");
        return new KeyRecord(Enc.BytesToUuid(uid), edPk, xPk, created);
    }

    public static byte[] Fingerprint(string userId, byte[] edPk, byte[] xPk) =>
        Sodium.GenericHash(32, Enc.Concat(Enc.Utf8(LabelFp), Enc.UuidToBytes(userId), edPk, xPk), default);

    /// <summary>First 20 bytes, Crockford, groups of five: the string shown on the web Contacts page.</summary>
    public static string FormatFingerprint(byte[] fp) => Enc.Group(Enc.CrockfordEncode(fp.AsSpan(0, 20)), 5, " ");

    /// <summary>Case-insensitive; ignores spaces and dashes; I/L→1, O→0.</summary>
    public static byte[] ParseRecoveryCode(string display)
    {
        var norm = new StringBuilder();
        foreach (var ch in display.ToUpperInvariant())
        {
            if (char.IsWhiteSpace(ch) || ch == '-') continue;
            norm.Append(ch switch { 'I' or 'L' => '1', 'O' => '0', _ => ch });
        }
        return Enc.CrockfordDecode(norm.ToString(), 16) ?? throw new CryptographicFailure("recovery code has the wrong length or characters");
    }

    /// <summary>Decrypts the 104-byte backup and requires both re-derived public keys to equal the verified record. Never makes keys.</summary>
    public static IdentityKeys UnwrapBackup(byte[] backup, byte[] code, KeyRecord record)
    {
        if (code.Length != 16) throw new CryptographicFailure("recovery code must be 16 bytes");
        if (backup.Length != BackupLen) throw new CryptographicFailure("wrong code or damaged backup");
        var wk = Sodium.GenericHash(32, Enc.Utf8(LabelRecoveryWrap), code);
        byte[] pt;
        try
        {
            pt = Sodium.AeadDecrypt(backup.AsSpan(24), BackupAad(record.UserId, record.XPk, record.EdPk), backup.AsSpan(0, 24), wk);
        }
        catch (CryptographicFailure)
        {
            throw new CryptographicFailure("wrong code or damaged backup");
        }
        finally
        {
            Sodium.Zero(wk);
        }
        return FromSecrets(pt, record.UserId, record.XPk, record.EdPk);
    }

    /// <summary>x_sk ‖ ed_seed → keys; both public keys must match <paramref name="xPk"/>/<paramref name="edPk"/>. Wipes <paramref name="pt"/>.</summary>
    internal static IdentityKeys FromSecrets(byte[] pt, string userId, byte[] xPk, byte[] edPk)
    {
        try
        {
            if (pt.Length != 64) throw new CryptographicFailure("wrong code or damaged backup");
            var xSk = pt[..32];
            var (edPub, edSec) = Sodium.SignSeedKeypair(pt.AsSpan(32, 32));
            var xPub = Sodium.ScalarMultBase(xSk);
            if (!Enc.FixedEquals(xPub, xPk) || !Enc.FixedEquals(edPub, edPk))
            {
                Sodium.Zero(xSk);
                Sodium.Zero(edSec);
                throw new CryptographicFailure("recovered keys do not match the key record");
            }
            return new IdentityKeys(userId, edPub, edSec, xPub, xSk);
        }
        finally
        {
            Sodium.Zero(pt);
        }
    }

    private static byte[] BackupAad(string userId, byte[] xPk, byte[] edPk) => Enc.Utf8($"{LabelKeyBackup}{userId}|{Enc.Hex(xPk)}|{Enc.Hex(edPk)}");
}

/// <summary>
/// Import of a ".seyfkey" file from the web app (apps/web/src/lib/keyexport.ts, docs/windows-client-plan.md §4).
/// A transport format, not part of seyf-v1. The caller must still compare the keys with the server's verified key record.
/// </summary>
public static class KeyExport
{
    public const string Suite = "seyf-key-export-v1";
    public const ulong MinOps = 3;
    public const ulong MaxOps = 10;
    public const ulong MinMem = 256UL * 1024 * 1024;
    public const ulong MaxMem = 1024UL * 1024 * 1024;
    private const string Label = "seyf/v1/key-export|";

    public static IdentityKeys Import(string json, string passphrase)
    {
        JsonElement f;
        try { f = JsonDocument.Parse(json).RootElement; }
        catch (JsonException) { throw new CryptographicFailure("not a Seyf key file"); }
        string S(string k) => f.TryGetProperty(k, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString()! : throw new CryptographicFailure("not a Seyf key file");
        if (!f.TryGetProperty("v", out var ver) || ver.ValueKind != JsonValueKind.Number || ver.GetInt32() != 1 || S("suite") != Suite) throw new CryptographicFailure("not a Seyf key file");
        var kdf = f.GetProperty("kdf");
        if (kdf.GetProperty("alg").GetString() != "argon2id13") throw new CryptographicFailure("unsupported key derivation");
        var ops = kdf.GetProperty("opslimit").GetUInt64();
        var mem = kdf.GetProperty("memlimit").GetUInt64();
        if (ops < MinOps || ops > MaxOps || mem < MinMem || mem > MaxMem) throw new CryptographicFailure("key file parameters are out of range");
        var userId = S("userId");
        if (!Enc.IsUuid(userId)) throw new CryptographicFailure("not a Seyf key file");
        byte[] edPk, xPk, salt, nonce, ct;
        try
        {
            edPk = Enc.FromB64(S("edPk"));
            xPk = Enc.FromB64(S("xPk"));
            salt = Enc.FromB64(S("salt"));
            nonce = Enc.FromB64(S("nonce"));
            ct = Enc.FromB64(S("ct"));
        }
        catch (FormatException)
        {
            throw new CryptographicFailure("not a Seyf key file");
        }
        if (edPk.Length != 32 || xPk.Length != 32 || salt.Length != 16 || nonce.Length != 24 || ct.Length != 80) throw new CryptographicFailure("not a Seyf key file");
        var pw = Enc.Utf8(passphrase.Normalize(NormalizationForm.FormC));
        var key = Sodium.PwhashArgon2id(32, pw, salt, ops, (nuint)mem);
        Sodium.Zero(pw);
        byte[] pt;
        try
        {
            pt = Sodium.AeadDecrypt(ct, Enc.Utf8($"{Label}{userId}|{Enc.Hex(xPk)}|{Enc.Hex(edPk)}"), nonce, key);
        }
        catch (CryptographicFailure)
        {
            throw new CryptographicFailure("wrong passphrase or damaged file");
        }
        finally
        {
            Sodium.Zero(key);
        }
        return Identity.FromSecrets(pt, userId, xPk, edPk);
    }
}
