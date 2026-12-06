using Seyf.Core.Api;
using Seyf.Core.Crypto;

namespace Seyf.Core.Auth;

/// <summary>Protects bytes at rest for the current Windows user (DPAPI CurrentUser on Windows).</summary>
public interface IProtector
{
    byte[] Protect(byte[] plain);
    byte[] Unprotect(byte[] blob);
}

public sealed class KeyPinMismatchException() : Exception("The server's key record does not match the key pinned on this PC.");

/// <summary>
/// Key bootstrap and storage (docs/windows-client-plan.md §4). Keys come only from the user's recovery code or a
/// passphrase-wrapped export, are checked against the server's signed key record, and are stored protected:
///   blob = Protect(0x01 ‖ user_id(16) ‖ x_sk(32) ‖ ed_seed(32) ‖ pinned_fingerprint(32))
/// Never generates keys, never resets the account.
/// </summary>
public sealed class KeyVault(string path, IProtector protector)
{
    private const byte Version = 1;
    private const int PlainLen = 1 + 16 + 32 + 32 + 32;

    public bool HasKeys => File.Exists(path);

    /// <summary>Recovery code: verify the record, unwrap the 104-byte backup, require both public keys to match.</summary>
    public static IdentityKeys FromRecoveryCode(MyKeysResponse server, string userId, string recoveryCode)
    {
        var record = Identity.VerifyKeyRecord(Enc.FromB64(server.KeyRecord), Enc.FromB64(server.KrSig), userId);
        var code = Identity.ParseRecoveryCode(recoveryCode);
        try
        {
            return Identity.UnwrapBackup(Enc.FromB64(server.Backup), code, record);
        }
        finally
        {
            Sodium.Zero(code);
        }
    }

    /// <summary>.seyfkey: decrypt, then require the keys to belong to this user and to equal the server's signed record.</summary>
    public static IdentityKeys FromKeyFile(MyKeysResponse server, string userId, string json, string passphrase)
    {
        var record = Identity.VerifyKeyRecord(Enc.FromB64(server.KeyRecord), Enc.FromB64(server.KrSig), userId);
        var keys = KeyExport.Import(json, passphrase);
        if (keys.UserId != userId || !Enc.FixedEquals(keys.XPk, record.XPk) || !Enc.FixedEquals(keys.EdPk, record.EdPk))
        {
            keys.Dispose();
            throw new CryptographicFailure("this key file belongs to a different account or to keys that were replaced");
        }
        return keys;
    }

    /// <summary>The fingerprint the user compares with the web app before the first save.</summary>
    public static string FingerprintText(IdentityKeys k) => Identity.FormatFingerprint(Identity.Fingerprint(k.UserId, k.EdPk, k.XPk));

    public void Save(IdentityKeys k)
    {
        var plain = new byte[PlainLen];
        try
        {
            plain[0] = Version;
            Enc.UuidToBytes(k.UserId).CopyTo(plain, 1);
            k.XSk.CopyTo(plain, 17);
            k.EdSk.AsSpan(0, 32).CopyTo(plain.AsSpan(49));
            Identity.Fingerprint(k.UserId, k.EdPk, k.XPk).CopyTo(plain, 81);
            var blob = protector.Protect(plain);
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            var tmp = path + ".new";
            File.WriteAllBytes(tmp, blob);
            File.Move(tmp, path, overwrite: true);
        }
        finally
        {
            Sodium.Zero(plain);
        }
    }

    /// <summary>Unlock: the server's record must verify and match the pinned fingerprint; a changed key stops here.</summary>
    public IdentityKeys Load(MyKeysResponse server, string userId)
    {
        var plain = protector.Unprotect(File.ReadAllBytes(path));
        try
        {
            if (plain.Length != PlainLen || plain[0] != Version) throw new CryptographicFailure("stored keys are damaged");
            if (Enc.BytesToUuid(plain.AsSpan(1, 16)) != userId) throw new CryptographicFailure("stored keys belong to a different account");
            var record = Identity.VerifyKeyRecord(Enc.FromB64(server.KeyRecord), Enc.FromB64(server.KrSig), userId);
            if (!Enc.FixedEquals(Identity.Fingerprint(userId, record.EdPk, record.XPk), plain.AsSpan(81, 32))) throw new KeyPinMismatchException();
            return Identity.FromSecrets(plain[17..81], userId, record.XPk, record.EdPk);
        }
        finally
        {
            Sodium.Zero(plain);
        }
    }

    public void Forget()
    {
        if (!File.Exists(path)) return;
        // Overwrite before delete; the blob is DPAPI ciphertext anyway.
        var len = new FileInfo(path).Length;
        File.WriteAllBytes(path, new byte[len]);
        File.Delete(path);
    }
}
