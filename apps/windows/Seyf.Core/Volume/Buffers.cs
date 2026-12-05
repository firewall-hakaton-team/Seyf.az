using Seyf.Core.Crypto;

namespace Seyf.Core.Volume;

/// <summary>
/// The plaintext of one file being written, in memory only, as 4 MiB blocks aligned to the drive chunks (so block i is chunk i).
/// Every block is zeroed when the buffer shrinks or is disposed.
/// </summary>
public sealed class PlainBuffer : IDisposable
{
    private readonly List<byte[]> _blocks = [];
    public long Length { get; private set; }

    public void Write(long offset, ReadOnlySpan<byte> data)
    {
        if (offset < 0) throw new ArgumentOutOfRangeException(nameof(offset));
        var end = offset + data.Length;
        if (end > Length) SetLength(end);
        var done = 0;
        while (done < data.Length)
        {
            var pos = offset + done;
            var block = _blocks[(int)(pos / DriveCrypto.ChunkSize)];
            var at = (int)(pos % DriveCrypto.ChunkSize);
            var n = Math.Min(block.Length - at, data.Length - done);
            data.Slice(done, n).CopyTo(block.AsSpan(at));
            done += n;
        }
    }

    public int Read(long offset, Span<byte> into)
    {
        if (offset >= Length) return 0;
        var n = (int)Math.Min(into.Length, Length - offset);
        var done = 0;
        while (done < n)
        {
            var pos = offset + done;
            var block = _blocks[(int)(pos / DriveCrypto.ChunkSize)];
            var at = (int)(pos % DriveCrypto.ChunkSize);
            var k = Math.Min(block.Length - at, n - done);
            block.AsSpan(at, k).CopyTo(into[done..]);
            done += k;
        }
        return n;
    }

    public void SetLength(long length)
    {
        if (length < 0) throw new ArgumentOutOfRangeException(nameof(length));
        var need = (int)((length + DriveCrypto.ChunkSize - 1) / DriveCrypto.ChunkSize);
        while (_blocks.Count > need)
        {
            Sodium.Zero(_blocks[^1]);
            _blocks.RemoveAt(_blocks.Count - 1);
        }
        while (_blocks.Count < need) _blocks.Add(new byte[DriveCrypto.ChunkSize]);
        // Bytes past the new end inside the last block must read as zero if the file grows again.
        if (length < Length && need > 0)
        {
            var tail = (int)(length % DriveCrypto.ChunkSize);
            if (tail != 0) Sodium.Zero(_blocks[need - 1].AsSpan(tail));
        }
        Length = length;
    }

    /// <summary>The plaintext of drive chunk <paramref name="index"/> (empty for a zero-byte file).</summary>
    public ReadOnlySpan<byte> Chunk(int index)
    {
        if (Length == 0) return [];
        var start = (long)index * DriveCrypto.ChunkSize;
        var len = (int)Math.Min(DriveCrypto.ChunkSize, Length - start);
        return _blocks[index].AsSpan(0, len);
    }

    public void Dispose()
    {
        foreach (var b in _blocks) Sodium.Zero(b);
        _blocks.Clear();
        Length = 0;
    }
}

/// <summary>Bounded LRU of decrypted chunks. Evicted, invalidated or cleared plaintext is zeroed.</summary>
public sealed class ChunkCache(long maxBytes) : IDisposable
{
    private readonly object _lock = new();
    private readonly LinkedList<(string Id, int Index, byte[] Plain)> _lru = new();
    private readonly Dictionary<(string, int), LinkedListNode<(string Id, int Index, byte[] Plain)>> _map = [];
    private long _bytes;

    public long Bytes { get { lock (_lock) return _bytes; } }

    /// <summary>Copies part of a cached chunk into <paramref name="into"/> under the lock, so an eviction cannot zero it mid-copy.</summary>
    public bool TryCopy(string id, int index, int offset, Span<byte> into, out int copied)
    {
        lock (_lock)
        {
            if (_map.TryGetValue((id, index), out var n))
            {
                _lru.Remove(n);
                _lru.AddFirst(n);
                var plain = n.Value.Plain;
                copied = Math.Max(0, Math.Min(into.Length, plain.Length - offset));
                if (copied > 0) plain.AsSpan(offset, copied).CopyTo(into);
                return true;
            }
        }
        copied = 0;
        return false;
    }

    public void Put(string id, int index, byte[] plain)
    {
        lock (_lock)
        {
            if (_map.ContainsKey((id, index)) || plain.Length > maxBytes) return;
            _map[(id, index)] = _lru.AddFirst((id, index, plain));
            _bytes += plain.Length;
            while (_bytes > maxBytes && _lru.Last is { } last) Evict(last);
        }
    }

    public void Invalidate(string id)
    {
        lock (_lock)
        {
            foreach (var n in _map.Values.Where(n => n.Value.Id == id).ToList()) Evict(n);
        }
    }

    private void Evict(LinkedListNode<(string Id, int Index, byte[] Plain)> n)
    {
        _lru.Remove(n);
        _map.Remove((n.Value.Id, n.Value.Index));
        _bytes -= n.Value.Plain.Length;
        Sodium.Zero(n.Value.Plain);
    }

    public void Dispose()
    {
        lock (_lock)
        {
            while (_lru.Last is { } last) Evict(last);
        }
    }
}
