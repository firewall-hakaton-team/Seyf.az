using System.Buffers;
using System.Collections.Concurrent;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Runtime.Versioning;
using System.Security.Principal;
using Fsp;
using Seyf.Core.Crypto;
using Seyf.Core.Volume;
using FileInfo = Fsp.Interop.FileInfo;
using VolumeInfo = Fsp.Interop.VolumeInfo;

namespace Seyf.Windows.Platform;

/// <summary>
/// WinFsp adapter: maps each file-system callback to <see cref="SeyfVolume"/>. WinFsp calls these on its own dispatcher
/// threads (never Explorer's UI thread); network and crypto run there. No path, name or content is ever logged.
/// </summary>
[SupportedOSPlatform("windows")]
internal sealed class SeyfFileSystem(SeyfVolume volume, Action touch, Action<string> report) : FileSystemBase
{
    private const uint FileDirectoryFile = 0x00000001;
    private const uint AttrReadOnly = 0x1, AttrDirectory = 0x10, AttrArchive = 0x20;
    private const uint CleanupDeleteFlag = 0x01;
    private const int StatusEndOfFile = unchecked((int)0xC0000011);
    // Built on first use (WinFsp asks for them), so the save logic can be tested off Windows.
    private readonly Lazy<byte[]> _fileSdLazy = new(() => Sd(inherit: false));
    private readonly Lazy<byte[]> _dirSdLazy = new(() => Sd(inherit: true));
    private byte[] _fileSd => _fileSdLazy.Value;
    private byte[] _dirSd => _dirSdLazy.Value;
    private readonly ConcurrentDictionary<FileHandle, byte> _open = new();
    private readonly FileIds _ids = new();
    /// <summary>Files whose last save failed (for the red badge in Explorer); cleared by the next successful save.</summary>
    private readonly ConcurrentDictionary<Node, byte> _failed = new();

    public bool SaveFailed(Node n) => _failed.ContainsKey(n);
    public int FailedSaves => _failed.Count;

    private void Saved(Node n) => _failed.TryRemove(n, out _);

    private void SaveError(Node n, string reason)
    {
        _failed[n] = 0;
        report(reason);
    }

    /// <summary>Uploads every file still being written (before lock or unmount). False if any upload failed.</summary>
    public bool FlushAll(CancellationToken ct)
    {
        var ok = true;
        foreach (var h in _open.Keys)
        {
            if (!h.Node.Dirty) continue;
            try
            {
                Run(volume.FlushAsync(h, ct));
                Saved(h.Node);
            }
            catch (FsException e)
            {
                SaveError(h.Node, $"saving a file failed: {e.Reason}");
                ok = false;
            }
            catch (OperationCanceledException)
            {
                SaveError(h.Node, "saving a file took too long");
                ok = false;
            }
            catch (Exception e) when (e is not OutOfMemoryException)
            {
                SaveError(h.Node, $"saving a file failed: {e.GetType().Name}"); // content-free: never a message that could hold a name
                ok = false;
            }
        }
        // Files already closed whose save failed: their changes are only in memory, so they must be saved (or the
        // caller told) before a lock or unmount wipes them.
        foreach (var n in _failed.Keys.ToList())
        {
            if (!n.Dirty || _open.Keys.Any(h => h.Node == n)) continue;
            try
            {
                Run(volume.CloseAsync(volume.Open(n), ct)); // a close saves a dirty file and keeps it if that fails
                if (!n.Dirty) Saved(n);
                else ok = false;
            }
            catch (FsException e)
            {
                SaveError(n, $"saving a file failed: {e.Reason}");
                ok = false;
            }
            catch (OperationCanceledException)
            {
                SaveError(n, "saving a file took too long");
                ok = false;
            }
            catch (Exception e) when (e is not OutOfMemoryException)
            {
                SaveError(n, $"saving a file failed: {e.GetType().Name}");
                ok = false;
            }
        }
        return ok;
    }

    private static byte[] Sd(bool inherit)
    {
        var sid = WindowsIdentity.GetCurrent().User!.Value;
        var f = inherit ? "OICI" : "";
        var sd = new RawSecurityDescriptor($"O:{sid}G:{sid}D:P(A;{f};FA;;;SY)(A;{f};FA;;;BA)(A;{f};FA;;;{sid})");
        var b = new byte[sd.BinaryLength];
        sd.GetBinaryForm(b, 0);
        return b;
    }

    private static T Run<T>(Task<T> t) => t.GetAwaiter().GetResult();
    private static void Run(Task t) => t.GetAwaiter().GetResult();

    public override int ExceptionHandler(Exception ex)
    {
        if (ex is FsException fs)
        {
            if (fs.Status is NtStatus.DataError or NtStatus.NetworkUnreachable or NtStatus.DiskFull or NtStatus.IoDeviceError) report(fs.Reason);
            return fs.Status;
        }
        if (ex is ObjectDisposedException) return NtStatus.AccessDenied; // locked mid-call: the drive is going away
        report("internal error (" + ex.GetType().Name + ")");
        return NtStatus.IoDeviceError;
    }

    public override int Init(object host0)
    {
        var host = (FileSystemHost)host0;
        host.SectorSize = 4096;
        host.SectorsPerAllocationUnit = 1;
        host.MaxComponentLength = 255;
        host.FileInfoTimeout = 1000;
        host.CaseSensitiveSearch = false;
        host.CasePreservedNames = true;
        host.UnicodeOnDisk = true;
        host.PersistentAcls = true;
        host.ReparsePoints = false;
        host.NamedStreams = false;
        host.ExtendedAttributes = false;
        host.VolumeCreationTime = (ulong)DateTime.UtcNow.ToFileTimeUtc();
        host.VolumeSerialNumber = 0x5E1F0001;
        host.FileSystemName = "Seyf";
        return NtStatus.Success;
    }

    public override int GetVolumeInfo(out VolumeInfo info)
    {
        info = default;
        var (total, free) = Run(volume.SpaceAsync());
        info.TotalSize = (ulong)total;
        info.FreeSize = (ulong)free;
        info.SetVolumeLabel("Seyf");
        return NtStatus.Success;
    }

    public override int GetSecurityByName(string fileName, out uint fileAttributes, ref byte[] securityDescriptor)
    {
        var n = Run(volume.ResolveAsync(fileName));
        if (n is null)
        {
            fileAttributes = 0;
            return NtStatus.ObjectNameNotFound;
        }
        fileAttributes = Attributes(n);
        if (securityDescriptor is not null) securityDescriptor = n.IsDir ? _dirSd : _fileSd;
        return NtStatus.Success;
    }

    public override int Create(string fileName, uint createOptions, uint grantedAccess, uint fileAttributes, byte[] securityDescriptor, ulong allocationSize,
        out object fileNode, out object fileDesc, out FileInfo fileInfo, out string normalizedName)
    {
        touch();
        var h = Run(volume.CreateAsync(fileName, (createOptions & FileDirectoryFile) != 0));
        fileNode = h.Node;
        fileDesc = h;
        _open[h] = 0;
        fileInfo = Info(h.Node);
        normalizedName = Normalized(fileName, h.Node);
        return NtStatus.Success;
    }

    public override int Open(string fileName, uint createOptions, uint grantedAccess, out object fileNode, out object fileDesc, out FileInfo fileInfo, out string normalizedName)
    {
        var n = Run(volume.ResolveAsync(fileName));
        if (n is null)
        {
            fileNode = fileDesc = null!;
            fileInfo = default;
            normalizedName = null!;
            return NtStatus.ObjectNameNotFound;
        }
        var h = volume.Open(n);
        _open[h] = 0;
        fileNode = n;
        fileDesc = h;
        fileInfo = Info(n);
        normalizedName = Normalized(fileName, n);
        return NtStatus.Success;
    }

    public override int Overwrite(object fileNode, object fileDesc, uint fileAttributes, bool replaceFileAttributes, ulong allocationSize, out FileInfo fileInfo)
    {
        touch();
        var h = (FileHandle)fileDesc;
        Run(volume.TruncateOnOpenAsync(h));
        fileInfo = Info(h.Node);
        return NtStatus.Success;
    }

    public override void Cleanup(object fileNode, object fileDesc, string fileName, uint flags)
    {
        touch();
        var h = (FileHandle)fileDesc;
        try
        {
            if ((flags & CleanupDeleteFlag) != 0)
            {
                h.DeleteOnClose = true;
                Run(volume.CloseAsync(h));
            }
            else if (h.Node.Dirty)
            {
                // Save on the application's close. Cleanup cannot return an error, so a failed upload is reported in the tray
                // and the plaintext stays only in memory until the next flush or close retries it.
                Run(volume.FlushAsync(h));
                Saved(h.Node);
            }
        }
        catch (FsException e)
        {
            SaveError(h.Node, $"saving a file failed: {e.Reason}");
        }
    }

    public override void Close(object fileNode, object fileDesc)
    {
        var h = (FileHandle)fileDesc;
        _open.TryRemove(h, out _);
        try
        {
            Run(volume.CloseAsync(h));
            if (!h.Node.Dirty) Saved(h.Node);
        }
        catch (FsException e)
        {
            SaveError(h.Node, $"saving a file failed: {e.Reason}");
        }
    }

    public override int Read(object fileNode, object fileDesc, IntPtr buffer, ulong offset, uint length, out uint bytesTransferred)
    {
        touch();
        var h = (FileHandle)fileDesc;
        if ((long)offset >= h.Node.Size)
        {
            bytesTransferred = 0;
            return StatusEndOfFile;
        }
        var tmp = ArrayPool<byte>.Shared.Rent((int)length);
        try
        {
            var got = Run(volume.ReadAsync(h, (long)offset, tmp.AsMemory(0, (int)length)));
            Marshal.Copy(tmp, 0, buffer, got);
            bytesTransferred = (uint)got;
            return NtStatus.Success;
        }
        finally
        {
            Sodium.Zero(tmp.AsSpan(0, (int)length));
            ArrayPool<byte>.Shared.Return(tmp);
        }
    }

    public override int Write(object fileNode, object fileDesc, IntPtr buffer, ulong offset, uint length, bool writeToEndOfFile, bool constrainedIo,
        out uint bytesTransferred, out FileInfo fileInfo)
    {
        touch();
        var h = (FileHandle)fileDesc;
        var size = (ulong)h.Node.Size;
        if (constrainedIo)
        {
            if (offset >= size)
            {
                bytesTransferred = 0;
                fileInfo = Info(h.Node);
                return NtStatus.Success;
            }
            length = (uint)Math.Min(length, size - offset);
        }
        if (writeToEndOfFile) offset = size;
        var tmp = ArrayPool<byte>.Shared.Rent((int)length);
        try
        {
            Marshal.Copy(buffer, tmp, 0, (int)length);
            Run(volume.WriteAsync(h, (long)offset, tmp.AsMemory(0, (int)length)));
        }
        finally
        {
            Sodium.Zero(tmp.AsSpan(0, (int)length));
            ArrayPool<byte>.Shared.Return(tmp);
        }
        bytesTransferred = length;
        fileInfo = Info(h.Node);
        return NtStatus.Success;
    }

    public override int Flush(object fileNode, object fileDesc, out FileInfo fileInfo)
    {
        if (fileDesc is not FileHandle h)
        {
            fileInfo = default;
            return NtStatus.Success; // volume flush: nothing is buffered outside open handles
        }
        try
        {
            Run(volume.FlushAsync(h));
            Saved(h.Node);
        }
        catch (FsException)
        {
            _failed[h.Node] = 0; // the caller gets the error status; reported there
            throw;
        }
        fileInfo = Info(h.Node);
        return NtStatus.Success;
    }

    public override int GetFileInfo(object fileNode, object fileDesc, out FileInfo fileInfo)
    {
        fileInfo = Info((Node)fileNode);
        return NtStatus.Success;
    }

    public override int SetBasicInfo(object fileNode, object fileDesc, uint fileAttributes, ulong creationTime, ulong lastAccessTime, ulong lastWriteTime,
        ulong changeTime, out FileInfo fileInfo)
    {
        var n = (Node)fileNode;
        // Times are kept for this session; the server stores fileModifiedAt at upload (set from this value on save).
        // 0 means "unchanged"; values outside DateTime's range (e.g. -1, "stop updating") are ignored too.
        if (Time(lastWriteTime) is { } w) n.Modified = w;
        if (Time(creationTime) is { } c) n.Created = c;
        fileInfo = Info(n);
        return NtStatus.Success;
    }

    public override int SetFileSize(object fileNode, object fileDesc, ulong newSize, bool setAllocationSize, out FileInfo fileInfo)
    {
        touch();
        var h = (FileHandle)fileDesc;
        // Allocation size is a hint; only shrink below the allocation if the file is actually larger.
        if (!setAllocationSize || (long)newSize < h.Node.Size) Run(volume.SetSizeAsync(h, (long)newSize));
        fileInfo = Info(h.Node);
        return NtStatus.Success;
    }

    public override int CanDelete(object fileNode, object fileDesc, string fileName)
    {
        return Run(volume.CanDeleteAsync((Node)fileNode));
    }

    public override int Rename(object fileNode, object fileDesc, string fileName, string newFileName, bool replaceIfExists)
    {
        touch();
        Run(volume.RenameAsync(fileName, newFileName, replaceIfExists));
        return NtStatus.Success;
    }

    public override int GetSecurity(object fileNode, object fileDesc, ref byte[] securityDescriptor)
    {
        securityDescriptor = ((Node)fileNode).IsDir ? _dirSd : _fileSd;
        return NtStatus.Success;
    }

    public override int SetSecurity(object fileNode, object fileDesc, AccessControlSections sections, byte[] securityDescriptor) => NtStatus.Success;

    public override bool ReadDirectoryEntry(object fileNode, object fileDesc, string pattern, string marker, ref object context, out string fileName, out FileInfo fileInfo)
    {
        var dir = (Node)fileNode;
        if (context is not IEnumerator<(string Name, Node Node)> e)
        {
            touch();
            var list = new List<(string, Node)>();
            if (!dir.IsRoot)
            {
                list.Add((".", dir));
                list.Add(("..", dir));
            }
            list.AddRange(Run(volume.ChildrenAsync(dir)).OrderBy(n => n.Name, StringComparer.OrdinalIgnoreCase).Select(n => (n.Name, n)));
            IEnumerable<(string Name, Node)> seq = list;
            if (marker is not null)
            {
                // Resume after the marker; if it vanished meanwhile, continue with the names that sort after it.
                var at = list.FindIndex(x => string.Equals(x.Item1, marker, StringComparison.OrdinalIgnoreCase));
                seq = at >= 0
                    ? list.Skip(at + 1)
                    : list.Where(x => x.Item1 is not ("." or "..") && string.Compare(x.Item1, marker, StringComparison.OrdinalIgnoreCase) > 0);
            }
            e = seq.GetEnumerator();
            context = e;
        }
        if (e.MoveNext())
        {
            fileName = e.Current.Name;
            fileInfo = Info(e.Current.Node);
            return true;
        }
        fileName = null!;
        fileInfo = default;
        return false;
    }

    public override int GetDirInfoByName(object fileNode, object fileDesc, string fileName, out string normalizedName, out FileInfo fileInfo)
    {
        var n = Run(volume.ChildrenAsync((Node)fileNode)).FirstOrDefault(c => string.Equals(c.Name, fileName, StringComparison.OrdinalIgnoreCase));
        if (n is null)
        {
            normalizedName = null!;
            fileInfo = default;
            return NtStatus.ObjectNameNotFound;
        }
        normalizedName = n.Name;
        fileInfo = Info(n);
        return NtStatus.Success;
    }

    private static DateTimeOffset? Time(ulong ft) =>
        ft is 0 or > 0x24C85A5ED1C03FFF /* DateTime.MaxValue as FILETIME */ ? null : DateTimeOffset.FromFileTime((long)ft);

    private static string Normalized(string requested, Node n)
    {
        var i = requested.LastIndexOf('\\');
        return n.IsRoot ? "\\" : requested[..(i + 1)] + n.Name;
    }

    private static uint Attributes(Node n) =>
        n.IsDir ? AttrDirectory : AttrArchive | (n.Readable && n.Finished ? 0 : AttrReadOnly);

    private FileInfo Info(Node n)
    {
        var size = (ulong)Math.Max(0, n.Size);
        var modified = FsInfo.FileTime(n.Modified);
        return new FileInfo
        {
            FileAttributes = Attributes(n),
            FileSize = size,
            AllocationSize = (size + 4095) / 4096 * 4096,
            CreationTime = FsInfo.FileTime(n.Created == default ? n.Modified : n.Created),
            LastAccessTime = modified,
            LastWriteTime = modified,
            ChangeTime = modified,
            IndexNumber = _ids.Of(n),
            HardLinks = 0,
        };
    }
}
