using System.Runtime.InteropServices;

namespace Seyf.Core.Crypto;

/// <summary>
/// Direct P/Invoke binding to native libsodium: exactly the primitives packages/crypto uses, nothing substituted.
/// Every wrapper checks lengths before calling into native code.
/// </summary>
public static class Sodium
{
    private const string Lib = "libsodium";

    public const int AeadKeyBytes = 32;
    public const int AeadNonceBytes = 24;
    public const int AeadTagBytes = 16;
    public const int SealBytes = 48;
    public const int BoxPublicKeyBytes = 32;
    public const int BoxSecretKeyBytes = 32;
    public const int SignPublicKeyBytes = 32;
    public const int SignSecretKeyBytes = 64;
    public const int SignSeedBytes = 32;
    public const int SignatureBytes = 64;
    public const int PwhashAlgArgon2id13 = 2;

    private static readonly object InitLock = new();
    private static bool _ready;

    public static void Init()
    {
        if (_ready) return;
        lock (InitLock)
        {
            if (_ready) return;
            if (sodium_init() < 0) throw new InvalidOperationException("libsodium failed to initialise");
            _ready = true;
        }
    }

    public static byte[] RandomBytes(int n)
    {
        Init();
        var b = new byte[n];
        randombytes_buf(b, (nuint)n);
        return b;
    }

    /// <summary>Overwrites the buffer with zeros in a way the compiler cannot elide.</summary>
    public static void Zero(byte[]? b)
    {
        if (b is null || b.Length == 0) return;
        Init();
        sodium_memzero(b, (nuint)b.Length);
    }

    public static void Zero(Span<byte> b)
    {
        if (b.IsEmpty) return;
        Init();
        unsafe
        {
            fixed (byte* p = b) sodium_memzero_ptr(p, (nuint)b.Length);
        }
    }

    public static byte[] AeadEncrypt(ReadOnlySpan<byte> plain, ReadOnlySpan<byte> ad, ReadOnlySpan<byte> nonce, ReadOnlySpan<byte> key)
    {
        Init();
        Require(nonce, AeadNonceBytes, "nonce");
        Require(key, AeadKeyBytes, "key");
        var ct = new byte[plain.Length + AeadTagBytes];
        unsafe
        {
            fixed (byte* c = ct)
            fixed (byte* m = plain)
            fixed (byte* a = ad)
            fixed (byte* n = nonce)
            fixed (byte* k = key)
            {
                if (crypto_aead_xchacha20poly1305_ietf_encrypt(c, out _, m, (ulong)plain.Length, a, (ulong)ad.Length, null, n, k) != 0)
                    throw new CryptographicFailure("encryption failed");
            }
        }
        return ct;
    }

    /// <summary>Decrypts and authenticates; throws <see cref="CryptographicFailure"/> on any forgery. Never returns unauthenticated bytes.</summary>
    public static byte[] AeadDecrypt(ReadOnlySpan<byte> cipher, ReadOnlySpan<byte> ad, ReadOnlySpan<byte> nonce, ReadOnlySpan<byte> key)
    {
        Init();
        Require(nonce, AeadNonceBytes, "nonce");
        Require(key, AeadKeyBytes, "key");
        if (cipher.Length < AeadTagBytes) throw new CryptographicFailure("ciphertext too short");
        var pt = new byte[cipher.Length - AeadTagBytes];
        unsafe
        {
            fixed (byte* m = pt)
            fixed (byte* c = cipher)
            fixed (byte* a = ad)
            fixed (byte* n = nonce)
            fixed (byte* k = key)
            {
                if (crypto_aead_xchacha20poly1305_ietf_decrypt(m, out _, null, c, (ulong)cipher.Length, a, (ulong)ad.Length, n, k) != 0)
                {
                    Zero(pt);
                    throw new CryptographicFailure("ciphertext does not authenticate");
                }
            }
        }
        return pt;
    }

    /// <summary>BLAKE2b (crypto_generichash) with an optional key of 16..64 bytes.</summary>
    public static byte[] GenericHash(int outLen, ReadOnlySpan<byte> input, ReadOnlySpan<byte> key)
    {
        Init();
        if (outLen < 16 || outLen > 64) throw new ArgumentOutOfRangeException(nameof(outLen));
        if (!key.IsEmpty && (key.Length < 16 || key.Length > 64)) throw new ArgumentException("generichash key must be 16..64 bytes");
        var o = new byte[outLen];
        unsafe
        {
            fixed (byte* op = o)
            fixed (byte* ip = input)
            fixed (byte* kp = key)
            {
                if (crypto_generichash(op, (nuint)outLen, ip, (ulong)input.Length, key.IsEmpty ? null : kp, (nuint)key.Length) != 0)
                    throw new CryptographicFailure("generichash failed");
            }
        }
        return o;
    }

    /// <summary>crypto_kdf_derive_from_key: BLAKE2b with subkey id and 8-byte context, as libsodium defines it.</summary>
    public static byte[] KdfDerive(int len, ulong subkeyId, string context, ReadOnlySpan<byte> masterKey)
    {
        Init();
        Require(masterKey, 32, "master key");
        var ctx = System.Text.Encoding.ASCII.GetBytes(context);
        if (ctx.Length != 8) throw new ArgumentException("kdf context must be 8 bytes");
        var o = new byte[len];
        unsafe
        {
            fixed (byte* op = o)
            fixed (byte* cp = ctx)
            fixed (byte* kp = masterKey)
            {
                if (crypto_kdf_derive_from_key(op, (nuint)len, subkeyId, cp, kp) != 0) throw new CryptographicFailure("kdf failed");
            }
        }
        return o;
    }

    public static byte[] BoxSeal(ReadOnlySpan<byte> message, ReadOnlySpan<byte> publicKey)
    {
        Init();
        Require(publicKey, BoxPublicKeyBytes, "public key");
        var o = new byte[message.Length + SealBytes];
        unsafe
        {
            fixed (byte* op = o)
            fixed (byte* mp = message)
            fixed (byte* pk = publicKey)
            {
                if (crypto_box_seal(op, mp, (ulong)message.Length, pk) != 0) throw new CryptographicFailure("seal failed");
            }
        }
        return o;
    }

    public static byte[] BoxSealOpen(ReadOnlySpan<byte> sealedBox, ReadOnlySpan<byte> publicKey, ReadOnlySpan<byte> secretKey)
    {
        Init();
        Require(publicKey, BoxPublicKeyBytes, "public key");
        Require(secretKey, BoxSecretKeyBytes, "secret key");
        if (sealedBox.Length < SealBytes) throw new CryptographicFailure("sealed box too short");
        var o = new byte[sealedBox.Length - SealBytes];
        unsafe
        {
            fixed (byte* op = o)
            fixed (byte* cp = sealedBox)
            fixed (byte* pk = publicKey)
            fixed (byte* sk = secretKey)
            {
                if (crypto_box_seal_open(op, cp, (ulong)sealedBox.Length, pk, sk) != 0)
                {
                    Zero(o);
                    throw new CryptographicFailure("sealed box does not open");
                }
            }
        }
        return o;
    }

    public static (byte[] pk, byte[] sk) SignSeedKeypair(ReadOnlySpan<byte> seed)
    {
        Init();
        Require(seed, SignSeedBytes, "seed");
        var pk = new byte[SignPublicKeyBytes];
        var sk = new byte[SignSecretKeyBytes];
        unsafe
        {
            fixed (byte* p = pk)
            fixed (byte* s = sk)
            fixed (byte* sd = seed)
            {
                if (crypto_sign_seed_keypair(p, s, sd) != 0) throw new CryptographicFailure("seed keypair failed");
            }
        }
        return (pk, sk);
    }

    public static bool SignVerifyDetached(ReadOnlySpan<byte> sig, ReadOnlySpan<byte> message, ReadOnlySpan<byte> publicKey)
    {
        Init();
        if (sig.Length != SignatureBytes || publicKey.Length != SignPublicKeyBytes) return false;
        unsafe
        {
            fixed (byte* s = sig)
            fixed (byte* m = message)
            fixed (byte* p = publicKey)
            {
                return crypto_sign_verify_detached(s, m, (ulong)message.Length, p) == 0;
            }
        }
    }

    public static byte[] ScalarMultBase(ReadOnlySpan<byte> secretKey)
    {
        Init();
        Require(secretKey, 32, "secret key");
        var o = new byte[32];
        unsafe
        {
            fixed (byte* op = o)
            fixed (byte* sp = secretKey)
            {
                if (crypto_scalarmult_base(op, sp) != 0) throw new CryptographicFailure("scalarmult failed");
            }
        }
        return o;
    }

    public static byte[] PwhashArgon2id(int outLen, ReadOnlySpan<byte> password, ReadOnlySpan<byte> salt, ulong opslimit, nuint memlimit)
    {
        Init();
        Require(salt, 16, "salt");
        var o = new byte[outLen];
        unsafe
        {
            fixed (byte* op = o)
            fixed (byte* pp = password)
            fixed (byte* sp = salt)
            {
                if (crypto_pwhash(op, (ulong)outLen, pp, (ulong)password.Length, sp, opslimit, memlimit, PwhashAlgArgon2id13) != 0)
                    throw new CryptographicFailure("argon2id failed (out of memory?)");
            }
        }
        return o;
    }

    private static void Require(ReadOnlySpan<byte> b, int len, string what)
    {
        if (b.Length != len) throw new ArgumentException($"{what} must be {len} bytes");
    }

    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] private static extern int sodium_init();
    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] private static extern void randombytes_buf(byte[] buf, nuint size);
    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] private static extern void sodium_memzero(byte[] pnt, nuint len);
    [DllImport(Lib, EntryPoint = "sodium_memzero", CallingConvention = CallingConvention.Cdecl)] private static extern unsafe void sodium_memzero_ptr(byte* pnt, nuint len);
    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)]
    private static extern unsafe int crypto_aead_xchacha20poly1305_ietf_encrypt(byte* c, out ulong clen, byte* m, ulong mlen, byte* ad, ulong adlen, byte* nsec, byte* npub, byte* k);
    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)]
    private static extern unsafe int crypto_aead_xchacha20poly1305_ietf_decrypt(byte* m, out ulong mlen, byte* nsec, byte* c, ulong clen, byte* ad, ulong adlen, byte* npub, byte* k);
    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] private static extern unsafe int crypto_generichash(byte* o, nuint outlen, byte* i, ulong inlen, byte* key, nuint keylen);
    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] private static extern unsafe int crypto_kdf_derive_from_key(byte* subkey, nuint subkeyLen, ulong subkeyId, byte* ctx, byte* key);
    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] private static extern unsafe int crypto_box_seal(byte* c, byte* m, ulong mlen, byte* pk);
    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] private static extern unsafe int crypto_box_seal_open(byte* m, byte* c, ulong clen, byte* pk, byte* sk);
    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] private static extern unsafe int crypto_sign_seed_keypair(byte* pk, byte* sk, byte* seed);
    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] private static extern unsafe int crypto_sign_verify_detached(byte* sig, byte* m, ulong mlen, byte* pk);
    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] private static extern unsafe int crypto_scalarmult_base(byte* q, byte* n);
    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] private static extern unsafe int crypto_pwhash(byte* o, ulong outlen, byte* passwd, ulong passwdlen, byte* salt, ulong opslimit, nuint memlimit, int alg);
}

/// <summary>Authentication or key failure. The message never contains key or plaintext material.</summary>
public sealed class CryptographicFailure(string message) : Exception(message);
