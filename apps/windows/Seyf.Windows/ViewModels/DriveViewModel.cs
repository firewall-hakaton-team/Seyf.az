using System.Collections.ObjectModel;
using System.Globalization;
using Avalonia.Platform.Storage;
using Avalonia.Threading;
using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using Seyf.Core.Crypto;
using Seyf.Core.Volume;
using Seyf.Core.Api;
using Seyf.Windows.Services;

namespace Seyf.Windows.ViewModels;

public enum ItemKind { Folder, Document, Image, Sheet, Archive, Other, Unreadable }

public enum SortColumn { Name, Size, Type, Modified }

/// <summary>One row: a node plus the folder path it was listed in (so actions never apply to a folder opened later).</summary>
public sealed class FileItem(Node node, string folder)
{
    internal Node Node { get; } = node;
    /// <summary>"\" or "\a\b": the folder this row was listed in.</summary>
    internal string Folder { get; } = folder;
    internal string FullPath => (Folder == "\\" ? "" : Folder) + "\\" + Node.Name;
    public string Name => Node.Name;
    public bool IsDir => Node.IsDir;
    public bool IsUnreadable => !Node.Readable && !Node.IsDir;
    public ItemKind Kind => Node.IsDir ? ItemKind.Folder : !Node.Readable ? ItemKind.Unreadable : KindOf(Node.Name);
    public string SizeText => Node.IsDir ? "—" : DriveViewModel.FormatSize(Node.Size);
    public string ModifiedText => DriveViewModel.FormatTime(Node.Modified);
    public string TypeText => Node.IsDir ? "Folder" : IsUnreadable ? "Can't be opened" : TypeOf(Node.Name);
    /// <summary>What a screen reader announces for the row.</summary>
    public string A11yText => Node.IsDir ? $"{Name}, folder" : $"{Name}, {TypeText}, {SizeText}, modified {ModifiedText}";
    public override string ToString() => A11yText;

    private static ItemKind KindOf(string name) => Path.GetExtension(name).ToLowerInvariant() switch
    {
        ".doc" or ".docx" or ".pdf" or ".txt" or ".md" or ".rtf" or ".odt" or ".pptx" => ItemKind.Document,
        ".png" or ".jpg" or ".jpeg" or ".gif" or ".svg" or ".webp" or ".bmp" or ".heic" => ItemKind.Image,
        ".xls" or ".xlsx" or ".csv" or ".ods" => ItemKind.Sheet,
        ".zip" or ".7z" or ".rar" or ".tar" or ".gz" => ItemKind.Archive,
        _ => ItemKind.Other,
    };

    private static string TypeOf(string name) => Path.GetExtension(name).ToLowerInvariant() switch
    {
        ".pdf" => "PDF document",
        ".doc" or ".docx" or ".odt" or ".rtf" => "Word document",
        ".xls" or ".xlsx" or ".ods" => "Spreadsheet",
        ".csv" => "CSV table",
        ".ppt" or ".pptx" => "Presentation",
        ".txt" => "Text",
        ".md" => "Markdown",
        ".png" or ".jpg" or ".jpeg" or ".gif" or ".webp" or ".bmp" or ".heic" => "Image",
        ".svg" => "SVG image",
        ".zip" or ".7z" or ".rar" or ".tar" or ".gz" => "Archive",
        "" => "File",
        var e => e.TrimStart('.').ToUpperInvariant() + " file",
    };
}

public sealed record Crumb
{
    public string Name { get; init; } = "";
    public int Depth { get; init; }
    public bool ShowChevron => Depth > 0;
}

/// <summary>One upload or download in the Transfers card.</summary>
public sealed partial class TransferItem : ObservableObject
{
    internal readonly CancellationTokenSource Cts = new();

    public required string Name { get; init; }
    public required bool IsUpload { get; init; }
    [ObservableProperty] [NotifyPropertyChangedFor(nameof(IsActive), nameof(IsFailed), nameof(IsDone))] private string _state = "Waiting";
    [ObservableProperty] private double _progress = -1;
    [ObservableProperty] private string _detail = "";

    public bool IsActive => State is "Waiting" or "Encrypting" or "Uploading" or "Downloading";
    public bool IsFailed => State == "Failed";
    public bool IsDone => State is "Uploaded" or "Saved";

    [RelayCommand]
    private void Cancel() => Cts.Cancel();
}

/// <summary>
/// The unlocked main screen: an encrypted file browser over the session's volume (decrypt on read, encrypt on upload,
/// everything in memory), the File Explorer drive switch, storage use, transfers and account actions.
/// </summary>
public sealed partial class DriveViewModel : ViewModelBase
{
    private readonly ShellViewModel _shell;
    private readonly List<Node> _path = [];
    private readonly HashSet<string> _reserved = new(StringComparer.OrdinalIgnoreCase);
    private List<FileItem> _all = [];
    private int _loadGen;
    private bool _attached;
    private Task _uploads = Task.CompletedTask;
    /// <summary>The folder whose listing is in <see cref="_all"/>.</summary>
    private List<Node> _loadedPath = [];

    [ObservableProperty] private string _filter = "";
    [ObservableProperty] private bool _isLoading;
    [ObservableProperty] private bool _isEmpty;
    [ObservableProperty] private string _usedText = "—";
    [ObservableProperty] private string _availableText = "—";
    [ObservableProperty] private string _quotaText = "";
    [ObservableProperty] private double _usageFraction;
    [ObservableProperty] private bool _isMountBusy;
    [ObservableProperty] [NotifyPropertyChangedFor(nameof(SortedByName), nameof(SortedBySize), nameof(SortedByType), nameof(SortedByModified))] private SortColumn _sort = SortColumn.Name;
    [ObservableProperty] private bool _sortDescending;

    public ObservableCollection<FileItem> Items { get; } = [];
    public ObservableCollection<FileItem> Selected { get; } = [];
    public ObservableCollection<Crumb> Crumbs { get; } = [];
    public ObservableCollection<TransferItem> Transfers { get; } = [];

    internal DriveViewModel(ShellViewModel shell)
    {
        _shell = shell;
        Selected.CollectionChanged += (_, _) =>
        {
            OnPropertyChanged(nameof(SelectionText));
            OnPropertyChanged(nameof(HasSelection));
            OnPropertyChanged(nameof(SingleSelection));
        };
        Transfers.CollectionChanged += (_, _) => RaiseTransfers();
    }

    private Session S => _shell.Session;
    private SeyfVolume V => S.Volume ?? throw new InvalidOperationException("Seyf is locked.");

    public string Email => S.Me?.Email ?? "";
    public string DisplayName => S.Me?.DisplayName ?? "";
    public string Initials => InitialsOf(DisplayName, Email);
    public bool IsDemo => _shell.IsDemo;
    public bool IsMounted => S.IsMounted;
    public string DriveLetter => S.MountedAs ?? S.Config.Drive;
    public string? MountUnavailable => S.Platform.MountUnavailableReason;
    public bool CanMount => MountUnavailable is null;
    public bool CanToggleMount => CanMount && !IsMountBusy;
    public string MountTitle => IsMounted ? $"On as {DriveLetter}" : CanMount ? "Off" : "Not available";
    public string MountDetail => IsMounted
        ? "Open, edit and save from any app. Files are encrypted before they leave this PC."
        : MountUnavailable ?? $"Turn on to use My files as drive {DriveLetter} in every app.";
    /// <summary>Stays in the sidebar (a toast goes away): why the drive couldn't be shown, or files that failed to save.</summary>
    public string? DriveProblem => _mountError is not null && !IsMounted ? _mountError
        : S.FailedSaves switch
        {
            0 => null,
            1 => "1 file couldn't be saved. Its changes are kept on this PC only, until it is saved again.",
            var n => $"{n} files couldn't be saved. Their changes are kept on this PC only, until they are saved again.",
        };
    public bool HasDriveProblem => DriveProblem is not null;
    private string? _mountError;
    private int _lastFailed;
    private DispatcherTimer? _problemTimer;
    public string CurrentPath => _path.Count == 0 ? "\\" : "\\" + string.Join('\\', _path.Select(n => n.Name));
    public string FolderName => _path.Count == 0 ? "My files" : _path[^1].Name;
    public bool CanGoUp => _path.Count > 0;
    public bool HasSelection => Selected.Count > 0;
    public bool SingleSelection => Selected.Count == 1;
    public bool IsFiltering => Filter.Trim().Length > 0;
    public string EmptyTitle => IsFiltering ? "No matches" : "This folder is empty";
    public string EmptyText => IsFiltering
        ? $"Nothing in this folder matches “{Filter.Trim()}”."
        : "Drop files here, or upload them. They are encrypted on this PC first.";
    public string ItemsText => $"{_all.Count(i => !i.IsDir)}";
    public string FoldersText => _all.Count(i => i.IsDir) switch { 0 => "No folders", 1 => "1 folder", var n => $"{n} folders" };
    public string SelectionText => Selected.Count switch
    {
        0 => $"{Items.Count} item{(Items.Count == 1 ? "" : "s")}",
        var n => $"{n} selected",
    };
    public bool SortedByName => Sort == SortColumn.Name;
    public bool SortedBySize => Sort == SortColumn.Size;
    public bool SortedByType => Sort == SortColumn.Type;
    public bool SortedByModified => Sort == SortColumn.Modified;
    public bool HasTransfers => Transfers.Count > 0;
    public string TransfersText => Transfers.Count(t => t.IsActive) switch
    {
        0 => "All done",
        1 => "1 in progress",
        var n => $"{n} in progress",
    };

    private Node Current => _path.Count == 0 ? V.Root : _path[^1];

    internal void Attach()
    {
        RaiseAll();
        _problemTimer?.Start();
        if (_attached) return;
        _attached = true;
        // Failed saves clear when a save works again, with no event to say so: look once a second while attached.
        _problemTimer ??= new DispatcherTimer(TimeSpan.FromSeconds(1), DispatcherPriority.Background, (_, _) =>
        {
            if (S.FailedSaves == _lastFailed) return;
            _lastFailed = S.FailedSaves;
            OnPropertyChanged(nameof(DriveProblem));
            OnPropertyChanged(nameof(HasDriveProblem));
        });
        _problemTimer.Start();
        _ = Load();
        _ = LoadUsage();
        if (S.Config.MountOnUnlock && CanMount && !S.IsMounted) _ = ToggleMount();
    }

    internal void Detach()
    {
        _problemTimer?.Stop();
        _loadGen++;
        foreach (var t in Transfers) t.Cts.Cancel();
        Items.Clear();
        Selected.Clear();
        _all.Clear();
        _path.Clear();
    }

    private void RaiseAll()
    {
        foreach (var p in new[] { nameof(IsMounted), nameof(DriveLetter), nameof(MountTitle), nameof(MountDetail), nameof(DriveProblem), nameof(HasDriveProblem), nameof(CanMount), nameof(CanToggleMount), nameof(MountUnavailable), nameof(Email), nameof(DisplayName), nameof(Initials) })
            OnPropertyChanged(p);
    }

    private void RaiseTransfers()
    {
        OnPropertyChanged(nameof(HasTransfers));
        OnPropertyChanged(nameof(TransfersText));
    }

    partial void OnIsMountBusyChanged(bool value) => OnPropertyChanged(nameof(CanToggleMount));

    partial void OnFilterChanged(string value)
    {
        ApplyFilter();
        OnPropertyChanged(nameof(IsFiltering));
    }

    partial void OnSortChanged(SortColumn value) => ApplyFilter();
    partial void OnSortDescendingChanged(bool value) => ApplyFilter();

    private void ApplyFilter()
    {
        var f = Filter.Trim();
        IEnumerable<FileItem> q = _all.Where(i => f.Length == 0 || i.Name.Contains(f, StringComparison.CurrentCultureIgnoreCase));
        var cmp = StringComparer.CurrentCultureIgnoreCase;
        IOrderedEnumerable<FileItem> sorted = q.OrderByDescending(i => i.IsDir); // folders first, like Explorer and the web app
        sorted = (Sort, SortDescending) switch
        {
            (SortColumn.Size, false) => sorted.ThenBy(i => i.Node.Size),
            (SortColumn.Size, true) => sorted.ThenByDescending(i => i.Node.Size),
            (SortColumn.Type, false) => sorted.ThenBy(i => i.TypeText, cmp),
            (SortColumn.Type, true) => sorted.ThenByDescending(i => i.TypeText, cmp),
            (SortColumn.Modified, false) => sorted.ThenBy(i => i.Node.Modified),
            (SortColumn.Modified, true) => sorted.ThenByDescending(i => i.Node.Modified),
            (_, false) => sorted.ThenBy(i => i.Name, cmp),
            (_, true) => sorted.ThenByDescending(i => i.Name, cmp),
        };
        var keep = Selected.Select(i => i.Node.Id).ToHashSet();
        Items.Clear();
        foreach (var i in sorted.ThenBy(i => i.Name, cmp)) Items.Add(i);
        // Selection follows the rows by id across reloads and re-sorts.
        Selected.Clear();
        foreach (var i in Items.Where(i => keep.Contains(i.Node.Id))) Selected.Add(i);
        IsEmpty = Items.Count == 0 && !IsLoading;
        foreach (var p in new[] { nameof(SelectionText), nameof(EmptyTitle), nameof(EmptyText), nameof(ItemsText), nameof(FoldersText) }) OnPropertyChanged(p);
    }

    private async Task Load()
    {
        if (S.Volume is null) return;
        var gen = ++_loadGen;
        IsLoading = true;
        S.Touch();
        var folder = CurrentPath;
        List<FileItem>? fresh = null;
        await _shell.RunAsync(async () =>
        {
            var dir = Current;
            var v = V;
            var kids = await Task.Run(() => v.ChildrenAsync(dir));
            fresh = kids.Select(n => new FileItem(n, folder)).ToList();
        });
        if (gen != _loadGen) return; // a newer navigation won; drop this result
        IsLoading = false;
        if (fresh is null && !_path.SequenceEqual(_loadedPath))
        {
            _path.Clear(); // the new folder didn't open: stay in the one on screen
            _path.AddRange(_loadedPath);
        }
        if (fresh is not null)
        {
            _all = fresh;
            _loadedPath = [.. _path];
        }
        Crumbs.Clear();
        Crumbs.Add(new Crumb { Name = "My files", Depth = 0 });
        for (var i = 0; i < _path.Count; i++) Crumbs.Add(new Crumb { Name = _path[i].Name, Depth = i + 1 });
        OnPropertyChanged(nameof(CanGoUp));
        OnPropertyChanged(nameof(CurrentPath));
        OnPropertyChanged(nameof(FolderName));
        ApplyFilter();
    }

    private async Task LoadUsage()
    {
        var st = await S.StatsAsync(CancellationToken.None);
        if (st is null) return;
        UsedText = FormatSize(st.UsedSpace);
        AvailableText = st.Quota > 0 ? FormatSize(Math.Max(0, st.Quota - st.UsedSpace)) : "No limit";
        QuotaText = st.Quota > 0 ? $"of {FormatSize(st.Quota)}" : "";
        UsageFraction = st.Quota > 0 ? Math.Clamp((double)st.UsedSpace / st.Quota, 0, 1) : 0;
    }

    private string PathOf(string name) => (CurrentPath == "\\" ? "" : CurrentPath) + "\\" + name;

    /* ---------------- navigation ---------------- */

    [RelayCommand]
    private async Task Refresh()
    {
        if (S.Volume is null) return;
        V.Invalidate(Current);
        await Load();
        await LoadUsage();
    }

    [RelayCommand]
    private Task GoUp()
    {
        if (_path.Count == 0) return Task.CompletedTask;
        _path.RemoveAt(_path.Count - 1);
        Filter = "";
        Selected.Clear();
        return Load();
    }

    [RelayCommand]
    private Task GoTo(Crumb c)
    {
        while (_path.Count > c.Depth) _path.RemoveAt(_path.Count - 1);
        Filter = "";
        Selected.Clear();
        return Load();
    }

    [RelayCommand]
    private void SortBy(string column)
    {
        var c = Enum.Parse<SortColumn>(column);
        if (Sort == c) SortDescending = !SortDescending;
        else (Sort, SortDescending) = (c, c is SortColumn.Modified or SortColumn.Size);
    }

    [RelayCommand]
    private void ClearSelection() => Selected.Clear();

    [RelayCommand]
    private void ClearFilter() => Filter = "";

    [RelayCommand]
    private async Task Open(FileItem? item)
    {
        item ??= Selected.Count == 1 ? Selected[0] : null;
        if (item is null) return;
        S.Touch();
        if (item.IsDir)
        {
            if (item.Folder != CurrentPath) return; // stale row from a folder we already left
            _path.Add(item.Node);
            Filter = "";
            Selected.Clear();
            await Load();
            return;
        }
        if (item.IsUnreadable)
        {
            _shell.Notify("This item was not shared with your current keys, so it can't be opened.", error: true);
            return;
        }
        if (S.IsMounted)
        {
            if (!S.Platform.Open(DriveLetter + item.FullPath)) _shell.Notify("No app on this PC opens this kind of file. Download a copy instead.", error: true);
            return;
        }
        var choice = await _shell.AskAsync($"Open “{item.Name}”",
            CanMount
                ? $"To open files in their apps, turn on File Explorer ({S.Config.Drive}) in the sidebar. Or save a decrypted copy somewhere you choose."
                : "Save a decrypted copy somewhere you choose, then open it from there.",
            confirm: "Download a copy", icon: "I.Download");
        if (choice is not null) await DownloadItems([item]);
    }

    /* ---------------- changes ---------------- */

    [RelayCommand]
    private async Task NewFolder()
    {
        var name = await _shell.AskAsync("New folder", "Folder name", input: true, initial: UniqueName("New folder"), confirm: "Create folder", icon: "I.FolderPlus");
        if (name is null) return;
        var path = PathOf(name);
        if (await _shell.RunAsync(async () =>
            {
                SeyfVolume.ValidateName(name); // before the name becomes a path: "a\b" must not reach into folder a
                var v = V;
                await Task.Run(async () => await v.CloseAsync(await v.CreateAsync(path, isDir: true)));
            }))
        {
            _shell.Notify($"Created “{name}”.");
            await Load();
        }
    }

    [RelayCommand]
    private async Task Upload()
    {
        if (_shell.Storage is null) return;
        var files = await _shell.Storage.OpenFilePickerAsync(new FilePickerOpenOptions { Title = "Upload to Seyf", AllowMultiple = true });
        var paths = files.Select(f => f.TryGetLocalPath()).OfType<string>().ToList();
        if (paths.Count > 0) _ = UploadPaths(paths); // queued: the button is free again for the next batch
    }

    /// <summary>Upload local files (picker or drag-and-drop) into the open folder, one after another, each in the Transfers card.</summary>
    public Task UploadPaths(IReadOnlyList<string> paths)
    {
        var files = paths.Where(File.Exists).ToList();
        if (files.Count < paths.Count) _shell.Notify("Folders can't be uploaded here yet: drop them on the File Explorer drive, or upload their files.");
        if (files.Count == 0) return Task.CompletedTask;
        var folder = CurrentPath;
        var jobs = new List<(TransferItem Item, string Local, string Target)>();
        foreach (var p in files)
        {
            var name = UniqueName(Path.GetFileName(p));
            var target = (folder == "\\" ? "" : folder) + "\\" + name;
            _reserved.Add(target);
            var t = new TransferItem { Name = name, IsUpload = true };
            Transfers.Insert(0, t);
            jobs.Add((t, p, target));
        }
        return _uploads = RunQueued(_uploads, jobs, folder);
    }

    private async Task RunQueued(Task before, List<(TransferItem Item, string Local, string Target)> jobs, string folder)
    {
        await before;
        var done = 0;
        foreach (var (t, local, target) in jobs)
        {
            try
            {
                if (await RunTransfer(t, lease => UploadOne(lease, t, local, target))) done++;
            }
            finally
            {
                _reserved.Remove(target); // listed by now, or never created
            }
        }
        if (done > 0) _shell.Notify(done == 1 ? $"Uploaded “{jobs.First(j => j.Item.IsDone).Item.Name}”." : $"Uploaded {done} files.");
        if (CurrentPath == folder) await Load();
        await LoadUsage();
    }

    /// <summary>Runs one transfer under a session lease (lock cancels and waits for it) and records its outcome.</summary>
    private async Task<bool> RunTransfer(TransferItem t, Func<Session.Transfer, Task> work)
    {
        if (t.Cts.IsCancellationRequested)
        {
            t.State = "Cancelled";
            RaiseTransfers();
            return false;
        }
        try
        {
            // The lease lives on the worker: a forced lock waiting for it never depends on the UI thread.
            await Task.Run(async () =>
            {
                using var lease = S.BeginTransfer(t.Cts.Token);
                await work(lease);
            });
            t.State = t.IsUpload ? "Uploaded" : "Saved";
            t.Progress = 1;
            return true;
        }
        catch (OperationCanceledException e) when (e.InnerException is not TimeoutException)
        {
            t.State = "Cancelled";
            t.Detail = S.Volume is null ? "Seyf was locked." : "";
            return false;
        }
        catch (Exception e)
        {
            t.State = "Failed";
            t.Detail = ShellViewModel.Describe(e);
            return false;
        }
        finally
        {
            RaiseTransfers();
        }
    }

    private void Report(TransferItem t, string state, double progress, string detail) =>
        Dispatcher.UIThread.Post(() =>
        {
            if (!t.IsActive) return;
            (t.State, t.Progress, t.Detail) = (state, progress, detail);
            RaiseTransfers();
        });

    private async Task UploadOne(Session.Transfer lease, TransferItem t, string local, string target)
    {
        var v = lease.Volume;
        var ct = lease.Token;
        var len = new FileInfo(local).Length;
        if (len > 1024L * 1024 * 1024) throw new FsException(NtStatus.FileTooLarge, "too large");
        var h = await v.CreateAsync(target, isDir: false);
        var buf = new byte[1024 * 1024];
        try
        {
            await using (var fs = new FileStream(local, FileMode.Open, FileAccess.Read, FileShare.Read, 1, FileOptions.SequentialScan))
            {
                long at = 0;
                int n;
                while ((n = await fs.ReadAsync(buf, ct)) > 0)
                {
                    ct.ThrowIfCancellationRequested();
                    await v.WriteAsync(h, at, buf.AsMemory(0, n));
                    at += n;
                    S.Touch(); // a long transfer is activity: the idle lock waits for it
                    Report(t, "Encrypting", len == 0 ? 1 : (double)at / len, $"{FormatSize(at)} of {FormatSize(len)}");
                }
            }
            ct.ThrowIfCancellationRequested();
            Report(t, "Uploading", -1, FormatSize(len));
            await v.CloseAsync(h, ct); // encrypt + upload
        }
        catch
        {
            v.Abandon(h); // drop the half-written pending file and its plaintext
            throw;
        }
        finally
        {
            Sodium.Zero(buf);
        }
    }

    [RelayCommand]
    private async Task Download(FileItem? one)
    {
        var items = one is not null ? [one] : Selected.Where(i => !i.IsDir).ToList();
        if (items.Count == 0)
        {
            _shell.Notify("Select one or more files to download.");
            return;
        }
        await DownloadItems(items);
    }

    private async Task DownloadItems(IReadOnlyList<FileItem> items)
    {
        if (_shell.Storage is null) return;
        var targets = new List<(FileItem Item, string Path)>();
        if (items.Count == 1)
        {
            var f = await _shell.Storage.SaveFilePickerAsync(new FilePickerSaveOptions { Title = "Save a decrypted copy", SuggestedFileName = items[0].Name, ShowOverwritePrompt = true });
            if (f?.TryGetLocalPath() is not { } p) return;
            targets.Add((items[0], p));
        }
        else
        {
            var dirs = await _shell.Storage.OpenFolderPickerAsync(new FolderPickerOpenOptions { Title = "Save decrypted copies to" });
            if (dirs.Count == 0 || dirs[0].TryGetLocalPath() is not { } d) return;
            var taken = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var i in items) targets.Add((i, FreeLocalName(d, i.Name, taken))); // never overwrite the user's own files
        }
        var jobs = targets.Select(x => (x.Item, x.Path, T: new TransferItem { Name = x.Item.Name, IsUpload = false })).ToList();
        foreach (var j in jobs) Transfers.Insert(0, j.T);
        var done = 0;
        foreach (var (item, path, t) in jobs)
            if (await RunTransfer(t, lease => DownloadOne(lease, t, item.Node, path))) done++;
        if (done > 0) _shell.Notify(done == 1 ? $"Saved “{jobs.First(j => j.T.IsDone).Item.Name}”." : $"Saved {done} files.");
    }

    private static string FreeLocalName(string dir, string name, HashSet<string> taken)
    {
        var stem = Path.GetFileNameWithoutExtension(name);
        var ext = Path.GetExtension(name);
        var candidate = name;
        for (var i = 2; File.Exists(Path.Combine(dir, candidate)) || !taken.Add(candidate); i++) candidate = $"{stem} ({i}){ext}";
        return Path.Combine(dir, candidate);
    }

    /// <summary>
    /// Decrypts chunk by chunk into a hidden temporary file next to the target, then renames it. On any failure (tampering, lock,
    /// cancel) the partial file is deleted first, so no half-decrypted copy stays on disk and an existing file is untouched.
    /// </summary>
    private async Task DownloadOne(Session.Transfer lease, TransferItem t, Node node, string path)
    {
        var v = lease.Volume;
        var ct = lease.Token;
        // A fresh hidden name, never an existing file of the user's (CreateNew).
        var partial = Path.Combine(Path.GetDirectoryName(path)!, $".{Guid.NewGuid():N}.seyf-partial");
        var size = node.Size;
        var h = v.Open(node);
        var buf = new byte[1024 * 1024];
        var ok = false;
        try
        {
            await using (var fs = new FileStream(partial, FileMode.CreateNew, FileAccess.Write, FileShare.None, 1))
            {
                long at = 0;
                while (at < size)
                {
                    ct.ThrowIfCancellationRequested();
                    var n = await v.ReadAsync(h, at, buf.AsMemory(0, (int)Math.Min(buf.Length, size - at)));
                    if (n <= 0) break;
                    await fs.WriteAsync(buf.AsMemory(0, n), ct);
                    at += n;
                    S.Touch();
                    Report(t, "Downloading", size == 0 ? 1 : (double)at / size, $"{FormatSize(at)} of {FormatSize(size)}");
                }
                if (at != size) throw new FsException(NtStatus.DataError, "the file ended early"); // never save a truncated copy as complete
            }
            File.Move(partial, path, overwrite: true);
            ok = true;
        }
        finally
        {
            Sodium.Zero(buf);
            if (!ok)
            {
                try { File.Delete(partial); }
                catch (Exception) { /* nothing more we can do; it is the user's chosen folder */ }
            }
            try { await v.CloseAsync(h); }
            catch (Exception) when (!ok) { /* the failure that got us here is the one to report */ }
        }
    }

    [RelayCommand]
    private void ClearFinished()
    {
        foreach (var t in Transfers.Where(t => !t.IsActive).ToList()) Transfers.Remove(t);
    }

    [RelayCommand]
    private async Task Rename(FileItem? one)
    {
        var item = one ?? (Selected.Count == 1 ? Selected[0] : null);
        if (item is null)
        {
            _shell.Notify("Select one item to rename.");
            return;
        }
        var name = await _shell.AskAsync(item.IsDir ? "Rename folder" : "Rename file", "New name", input: true, initial: item.Name, confirm: "Rename", icon: "I.Pencil");
        if (name is null || name == item.Name) return;
        var from = item.FullPath;
        var to = (item.Folder == "\\" ? "" : item.Folder) + "\\" + name;
        if (await _shell.RunAsync(async () =>
            {
                SeyfVolume.ValidateName(name);
                var v = V;
                await Task.Run(() => v.RenameAsync(from, to, replace: false));
            }))
        {
            _shell.Notify($"Renamed to “{name}”.");
            await Load();
        }
    }

    [RelayCommand]
    private async Task Delete(FileItem? one)
    {
        var items = one is not null ? [one] : Selected.ToList();
        if (items.Count == 0) return;
        var what = items.Count == 1 ? $"“{items[0].Name}”" : $"{items.Count} items";
        var withFolders = items.Any(i => i.IsDir) ? " Folders are deleted with everything in them." : "";
        var ok = await _shell.AskAsync($"Delete {what}?", "The encrypted data is removed from the server. This cannot be undone." + withFolders, confirm: "Delete", danger: true);
        if (ok is null) return;
        var done = 0;
        foreach (var i in items)
        {
            if (!await _shell.RunAsync(async () =>
                {
                    var v = V;
                    await Task.Run(() => v.DeleteNodeAsync(i.Node));
                })) break;
            done++;
        }
        if (done > 0) _shell.Notify(done == 1 ? $"Deleted “{items[0].Name}”." : $"Deleted {done} items.");
        await Load();
        await LoadUsage();
    }

    /* ---------------- drive, lock, account ---------------- */

    [RelayCommand]
    private async Task ToggleMount()
    {
        try
        {
            if (!CanMount)
            {
                _shell.Notify(MountUnavailable!);
                return;
            }
            IsMountBusy = true;
            if (S.IsMounted)
            {
                if (await _shell.RunAsync(async () =>
                    {
                        if (!await S.UnmountAsync(force: false)) throw new InvalidOperationException("A file on the drive is still being saved. Check your connection and try again.");
                    }))
                    _shell.Notify($"{DriveLetter} removed from File Explorer.");
            }
            else if (await _shell.RunAsync(async () =>
                     {
                         try
                         {
                             await S.MountAsync();
                             _mountError = null;
                         }
                         catch (Exception e) when (e is not OperationCanceledException)
                         {
                             _mountError = "Couldn't show the drive: " + ShellViewModel.Describe(e);
                             throw;
                         }
                     }))
            {
                _shell.Notify($"Your files are in File Explorer as {S.MountedAs}");
            }
        }
        finally
        {
            IsMountBusy = false;
            RaiseAll(); // the switch must always show the real state, also when nothing changed
        }
    }

    [RelayCommand]
    private void OpenInExplorer()
    {
        if (S.IsMounted && !S.Platform.Open(DriveLetter + PathOf("").TrimEnd('\\') + "\\"))
            _shell.Notify("File Explorer couldn't be opened.", error: true);
    }

    [RelayCommand]
    private async Task Lock()
    {
        if (await S.LockAsync(force: false)) return;
        var active = S.ActiveTransfers;
        var ok = await _shell.AskAsync("Lock Seyf now?",
            active > 0
                ? $"{(active == 1 ? "A transfer is" : $"{active} transfers are")} still running. Locking cancels {(active == 1 ? "it" : "them")}."
                : "A file on the drive hasn't been saved yet (the server can't be reached). Locking now loses those changes.",
            confirm: "Lock anyway", danger: true, icon: "I.Lock");
        if (ok is not null) await S.LockAsync(force: true);
    }

    [RelayCommand]
    private void OpenWebApp() => _shell.OpenWebApp();

    [RelayCommand]
    private async Task SignOut()
    {
        var running = S.ActiveTransfers > 0 ? " Running transfers are cancelled." : "";
        var ok = await _shell.AskAsync("Sign out of Seyf?", "This locks Seyf, removes the drive and removes your keys from this PC. To use Seyf here again you'll need your recovery code or a key file." + running, confirm: "Sign out", danger: true, icon: "I.Logout");
        if (ok is not null) await _shell.RunAsync(() => S.SignOutAsync(CancellationToken.None));
    }

    [RelayCommand]
    private void OpenSettings() => _shell.OpenSettings();

    internal void OnConfigChanged() => RaiseAll();

    /* ---------------- helpers ---------------- */

    private string UniqueName(string name)
    {
        bool Taken(string n) => _reserved.Contains(PathOf(n)) || _all.Any(i => string.Equals(i.Name, n, StringComparison.OrdinalIgnoreCase));
        if (!Taken(name)) return name;
        var stem = Path.GetFileNameWithoutExtension(name);
        var ext = Path.GetExtension(name);
        for (var i = 2; ; i++)
        {
            var n = $"{stem} ({i}){ext}";
            if (!Taken(n)) return n;
        }
    }

    internal static string InitialsOf(string name, string email)
    {
        var parts = (name.Length > 0 ? name : email).Split([' ', '.', '@'], StringSplitOptions.RemoveEmptyEntries);
        return string.Concat(parts.Take(2).Select(p => char.ToUpperInvariant(p[0])));
    }

    public static string FormatSize(long b) => b switch
    {
        < 1024 => $"{b} B",
        < 1024 * 1024 => $"{b / 1024.0:0.#} KB",
        < 1024L * 1024 * 1024 => $"{b / (1024.0 * 1024):0.#} MB",
        _ => $"{b / (1024.0 * 1024 * 1024):0.##} GB",
    };

    public static string FormatTime(DateTimeOffset t)
    {
        if (t == default) return "";
        var local = t.ToLocalTime();
        var today = DateTime.Today;
        if (local.Date == today) return "Today, " + local.ToString("HH:mm", CultureInfo.CurrentCulture);
        if (local.Date == today.AddDays(-1)) return "Yesterday, " + local.ToString("HH:mm", CultureInfo.CurrentCulture);
        return local.ToString(local.Year == today.Year ? "d MMM, HH:mm" : "d MMM yyyy", CultureInfo.CurrentCulture);
    }
}

/// <summary>Settings sheet: drive letter, auto-lock, mount on unlock, server and certificate. Reachable from every screen.</summary>
public sealed partial class SettingsViewModel : ViewModelBase
{
    private readonly ShellViewModel _shell;
    private readonly Action _close;

    [ObservableProperty] private string _drive;
    [ObservableProperty] private decimal? _idleLockMinutes;
    [ObservableProperty] private bool _mountOnUnlock;
    [ObservableProperty] private string _apiBase;
    [ObservableProperty] private string _issuer;
    [ObservableProperty] private string? _caFile;
    [ObservableProperty] private string? _error;

    public IReadOnlyList<string> DriveLetters { get; }
    public bool IsDemo => _shell.IsDemo;

    /// <summary>Demo only: make uploads slow or fail on purpose (to see the syncing and failed badges). Applies at once.</summary>
    private DemoOptions? Demo => (_shell.Session.Backend as DemoBackend)?.Options;
    public bool DemoSlowUploads
    {
        get => Demo?.UploadDelay > TimeSpan.Zero;
        set
        {
            if (Demo is not { } d) return;
            d.UploadDelay = value ? (d.UploadDelay > TimeSpan.Zero ? d.UploadDelay : DemoOptions.SlowDefault) : TimeSpan.Zero;
            OnPropertyChanged();
            OnPropertyChanged(nameof(DemoSlowText));
        }
    }
    public string DemoSlowText => $"Slow uploads ({(Demo?.UploadDelay > TimeSpan.Zero ? Demo.UploadDelay : DemoOptions.SlowDefault).TotalSeconds:0.#} s per 4 MB)";
    public bool DemoFailUploads
    {
        get => Demo?.FailUploads == true;
        set
        {
            if (Demo is not { } d) return;
            d.FailUploads = value;
            OnPropertyChanged();
        }
    }

    /// <summary>File Explorer status badges: a one-time setup with admin (Explorer only reads overlay handlers per PC).</summary>
    public bool BadgesAvailable => OperatingSystem.IsWindows();
    [ObservableProperty] private bool _badgesInstalled = OperatingSystem.IsWindows() && Platform.BadgeInstall.IsInstalled();
    [ObservableProperty] private bool _badgesBusy;
    [ObservableProperty] private string? _badgesNote;

    [RelayCommand]
    private Task SetUpBadges() => RunBadges("--install-badges");

    [RelayCommand]
    private Task RemoveBadges() => RunBadges("--uninstall-badges");

    private async Task RunBadges(string arg)
    {
        if (!OperatingSystem.IsWindows() || BadgesBusy) return;
        BadgesBusy = true;
        try
        {
            // A separate Seyf.exe asks Windows for admin permission (UAC) for this one step; this window stays as it is.
            var install = arg == "--install-badges";
            var (_, message) = await Task.Run(() => OperatingSystem.IsWindows() ? Platform.BadgeInstall.Elevate(install) : (0, ""));
            BadgesInstalled = Platform.BadgeInstall.IsInstalled();
            BadgesNote = message;
        }
        catch (Exception e) when (e is System.ComponentModel.Win32Exception or InvalidOperationException)
        {
            BadgesNote = "Seyf couldn't start the setup: " + e.Message;
        }
        finally
        {
            BadgesBusy = false;
        }
    }
    public string Version => "Seyf for Windows " + (typeof(SettingsViewModel).Assembly.GetName().Version?.ToString(3) ?? "");

    internal SettingsViewModel(ShellViewModel shell, Action close)
    {
        _shell = shell;
        _close = close;
        var c = shell.Session.Config;
        _drive = c.Drive;
        _idleLockMinutes = c.IdleLockMinutes;
        _mountOnUnlock = c.MountOnUnlock;
        _apiBase = c.ApiBase;
        _issuer = c.Issuer;
        _caFile = c.CaFile;
        DriveLetters = shell.Session.Platform.FreeDriveLetters().Append(c.Drive).Distinct().Order().ToList();
    }

    [RelayCommand]
    private async Task ChooseCa()
    {
        if (_shell.Storage is null) return;
        var f = await _shell.Storage.OpenFilePickerAsync(new FilePickerOpenOptions
        {
            Title = "Choose the server's CA certificate (PEM)",
            FileTypeFilter = [new FilePickerFileType("Certificate (PEM)") { Patterns = ["*.crt", "*.pem", "*.cer"] }],
        });
        if (f.Count > 0) CaFile = f[0].TryGetLocalPath();
    }

    [RelayCommand]
    private void ClearCa() => CaFile = null;

    [RelayCommand]
    private void Save()
    {
        Error = null;
        var old = _shell.Session.Config;
        var minutes = (int)Math.Clamp(IdleLockMinutes ?? 15, 1, 1440);
        if (!Uri.TryCreate(ApiBase.Trim(), UriKind.Absolute, out var api) || api.Scheme != "https" || !Uri.TryCreate(Issuer.Trim(), UriKind.Absolute, out var iss) || iss.Scheme != "https")
        {
            Error = "Server addresses must be https:// URLs.";
            return;
        }
        var ca = string.IsNullOrWhiteSpace(CaFile) ? null : CaFile;
        if (ca is not null)
        {
            try
            {
                TlsTrust.CreateHandler(ca).Dispose(); // the same loader the app uses at start: fail here, not at the next start
            }
            catch (Exception e) when (e is not OutOfMemoryException)
            {
                Error = "That certificate file can't be used. Choose a PEM file (it starts with -----BEGIN CERTIFICATE-----).";
                return;
            }
        }
        var c = old with { Drive = Drive, IdleLockMinutes = minutes, MountOnUnlock = MountOnUnlock, ApiBase = ApiBase.Trim(), Issuer = Issuer.Trim(), CaFile = ca };
        if (!IsDemo)
        {
            try
            {
                c.Save();
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException)
            {
                Error = "Settings couldn't be saved: " + e.Message;
                return;
            }
        }
        _shell.Session.UpdateConfig(c);
        var restart = c.ApiBase != old.ApiBase || c.Issuer != old.Issuer || c.CaFile != old.CaFile;
        var letter = c.Drive != old.Drive && _shell.Session.IsMounted;
        _shell.Notify(restart ? "Saved. Restart Seyf to use the new server settings." : letter ? "Saved. Turn the drive off and on to use the new letter." : "Settings saved.");
        _close();
    }

    [RelayCommand]
    private void Close() => _close();
}
