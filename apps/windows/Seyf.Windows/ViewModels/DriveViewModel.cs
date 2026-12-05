using System.Collections.ObjectModel;
using System.Globalization;
using Avalonia.Platform.Storage;
using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using Seyf.Core.Crypto;
using Seyf.Core.Volume;
using Seyf.Windows.Services;

namespace Seyf.Windows.ViewModels;

public enum ItemKind { Folder, Document, Image, Sheet, Archive, Other, Unreadable }

public sealed class FileItem(Node node)
{
    internal Node Node { get; } = node;
    public string Name => Node.Name;
    public bool IsDir => Node.IsDir;
    public bool IsUnreadable => !Node.Readable && !Node.IsDir;
    public ItemKind Kind => Node.IsDir ? ItemKind.Folder : !Node.Readable ? ItemKind.Unreadable : KindOf(Node.Name);
    public string SizeText => Node.IsDir ? "" : DriveViewModel.FormatSize(Node.Size);
    public string ModifiedText => DriveViewModel.FormatTime(Node.Modified);
    public string TypeText => Node.IsDir ? "Folder" : IsUnreadable ? "Can't be opened" : TypeOf(Node.Name);

    private static ItemKind KindOf(string name) => Path.GetExtension(name).ToLowerInvariant() switch
    {
        ".doc" or ".docx" or ".pdf" or ".txt" or ".md" or ".rtf" or ".odt" or ".pptx" => ItemKind.Document,
        ".png" or ".jpg" or ".jpeg" or ".gif" or ".svg" or ".webp" or ".bmp" => ItemKind.Image,
        ".xls" or ".xlsx" or ".csv" or ".ods" => ItemKind.Sheet,
        ".zip" or ".7z" or ".rar" or ".tar" or ".gz" => ItemKind.Archive,
        _ => ItemKind.Other,
    };

    private static string TypeOf(string name)
    {
        var ext = Path.GetExtension(name).TrimStart('.').ToUpperInvariant();
        return ext.Length == 0 ? "File" : ext + " file";
    }
}

public sealed record Crumb
{
    public string Name { get; init; } = "";
    public int Depth { get; init; }
    public bool ShowChevron => Depth > 0;
}

/// <summary>
/// The unlocked main screen: an encrypted file browser over the session's volume (decrypt on read, encrypt on upload,
/// everything in memory), the File Explorer drive switch, storage use and account actions.
/// </summary>
public sealed partial class DriveViewModel : ViewModelBase
{
    private readonly ShellViewModel _shell;
    private readonly List<Node> _path = [];
    private List<FileItem> _all = [];

    [ObservableProperty] private string _filter = "";
    [ObservableProperty] private bool _isLoading;
    [ObservableProperty] private bool _isEmpty;
    [ObservableProperty] private string? _busyText;
    [ObservableProperty] private double _busyProgress = -1;
    [ObservableProperty] private string _usageText = "";
    [ObservableProperty] private double _usageFraction;
    [ObservableProperty] private bool _isSettingsOpen;
    [ObservableProperty] private SettingsViewModel? _settings;
    [ObservableProperty] private bool _isMountBusy;

    public ObservableCollection<FileItem> Items { get; } = [];
    public ObservableCollection<FileItem> Selected { get; } = [];
    public ObservableCollection<Crumb> Crumbs { get; } = [];

    internal DriveViewModel(ShellViewModel shell)
    {
        _shell = shell;
        Selected.CollectionChanged += (_, _) => OnPropertyChanged(nameof(SelectionText));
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
    public string MountTitle => IsMounted ? $"On in File Explorer as {DriveLetter}" : "Not in File Explorer";
    public string MountDetail => IsMounted
        ? "Open, edit and save files from any app. They're encrypted before they leave this PC."
        : MountUnavailable ?? $"Turn on to use your files as drive {DriveLetter} in File Explorer and every app.";
    public string CurrentPath => _path.Count == 0 ? "\\" : "\\" + string.Join('\\', _path.Select(n => n.Name));
    public bool CanGoUp => _path.Count > 0;
    public string SelectionText => Selected.Count switch
    {
        0 => $"{_all.Count} item{(_all.Count == 1 ? "" : "s")}",
        1 => "1 selected",
        var n => $"{n} selected",
    };

    private Node Current => _path.Count == 0 ? V.Root : _path[^1];

    private bool _attached;

    internal void Attach()
    {
        RaiseAll();
        if (_attached) return;
        _attached = true;
        _ = Load();
        _ = LoadUsage();
        if (S.Config.MountOnUnlock && CanMount && !S.IsMounted) _ = ToggleMount();
    }

    internal void Detach()
    {
        Items.Clear();
        Selected.Clear();
        _all.Clear();
        _path.Clear();
        IsSettingsOpen = false;
    }

    private void RaiseAll()
    {
        foreach (var p in new[] { nameof(IsMounted), nameof(DriveLetter), nameof(MountTitle), nameof(MountDetail), nameof(CanMount), nameof(MountUnavailable), nameof(Email), nameof(DisplayName), nameof(Initials) })
            OnPropertyChanged(p);
    }

    partial void OnFilterChanged(string value) => ApplyFilter();

    private void ApplyFilter()
    {
        var f = Filter.Trim();
        Items.Clear();
        foreach (var i in _all.Where(i => f.Length == 0 || i.Name.Contains(f, StringComparison.CurrentCultureIgnoreCase))) Items.Add(i);
        IsEmpty = Items.Count == 0 && !IsLoading;
        OnPropertyChanged(nameof(SelectionText));
    }

    private async Task Load()
    {
        if (S.Volume is null) return;
        IsLoading = true;
        S.Touch();
        await _shell.RunAsync(async () =>
        {
            var dir = Current;
            var kids = await Task.Run(() => V.ChildrenAsync(dir));
            _all = kids.OrderByDescending(n => n.IsDir).ThenBy(n => n.Name, StringComparer.CurrentCultureIgnoreCase).Select(n => new FileItem(n)).ToList();
        });
        IsLoading = false;
        Crumbs.Clear();
        Crumbs.Add(new Crumb { Name = "My files", Depth = 0 });
        for (var i = 0; i < _path.Count; i++) Crumbs.Add(new Crumb { Name = _path[i].Name, Depth = i + 1 });
        OnPropertyChanged(nameof(CanGoUp));
        OnPropertyChanged(nameof(CurrentPath));
        ApplyFilter();
    }

    private async Task LoadUsage()
    {
        var st = await S.StatsAsync(CancellationToken.None);
        if (st is null) return;
        UsageText = st.Quota > 0 ? $"{FormatSize(st.UsedSpace)} of {FormatSize(st.Quota)} used" : $"{FormatSize(st.UsedSpace)} used";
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
        if (_path.Count > 0) _path.RemoveAt(_path.Count - 1);
        Filter = "";
        return Load();
    }

    [RelayCommand]
    private Task GoTo(Crumb c)
    {
        while (_path.Count > c.Depth) _path.RemoveAt(_path.Count - 1);
        Filter = "";
        return Load();
    }

    [RelayCommand]
    private async Task Open(FileItem? item)
    {
        if (item is null) return;
        S.Touch();
        if (item.IsDir)
        {
            _path.Add(item.Node);
            Filter = "";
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
            S.Platform.Open(DriveLetter + PathOf(item.Name));
            return;
        }
        var choice = await _shell.AskAsync($"Open “{item.Name}”",
            CanMount
                ? $"To open files in their apps, turn on File Explorer ({S.Config.Drive}). Or save a decrypted copy somewhere you choose."
                : "Save a decrypted copy somewhere you choose, then open it from there.",
            confirm: "Download a copy");
        if (choice is not null) await DownloadItems([item]);
    }

    /* ---------------- changes ---------------- */

    [RelayCommand]
    private async Task NewFolder()
    {
        var name = await _shell.AskAsync("New folder", null, input: true, initial: UniqueName("New folder"), confirm: "Create");
        if (name is null) return;
        if (await _shell.RunAsync(async () => await Task.Run(async () => await V.CloseAsync(await V.CreateAsync(PathOf(name), isDir: true)))))
            await Load();
    }

    [RelayCommand]
    private async Task Upload()
    {
        if (_shell.Storage is null) return;
        var files = await _shell.Storage.OpenFilePickerAsync(new FilePickerOpenOptions { Title = "Upload to Seyf", AllowMultiple = true });
        var paths = files.Select(f => f.TryGetLocalPath()).OfType<string>().ToList();
        if (paths.Count > 0) await UploadPaths(paths);
    }

    /// <summary>Upload local files (picker or drag-and-drop) into the open folder. Each is encrypted in memory and uploaded on close.</summary>
    public async Task UploadPaths(IReadOnlyList<string> paths)
    {
        var files = paths.Where(File.Exists).ToList();
        if (files.Count < paths.Count) _shell.Notify("Folders can't be uploaded here yet: drop them on the File Explorer drive, or upload their files.");
        var done = 0;
        foreach (var p in files)
        {
            var name = UniqueName(Path.GetFileName(p));
            BusyText = files.Count == 1 ? $"Encrypting and uploading “{name}”…" : $"Encrypting and uploading {done + 1} of {files.Count}: “{name}”…";
            BusyProgress = -1;
            var ok = await _shell.RunAsync(() => Task.Run(() => UploadOne(p, PathOf(name))));
            if (!ok) break;
            done++;
            _all.Add(new FileItem(new Node { Id = "", ParentId = null, Name = name, IsDir = false })); // reserve the name until reload
        }
        BusyText = null;
        if (done > 0) _shell.Notify(done == 1 ? "Uploaded 1 file." : $"Uploaded {done} files.");
        await Load();
        await LoadUsage();
    }

    private async Task UploadOne(string local, string target)
    {
        var len = new FileInfo(local).Length;
        if (len > 1024L * 1024 * 1024) throw new FsException(NtStatus.FileTooLarge, "too large");
        var h = await V.CreateAsync(target, isDir: false);
        var buf = new byte[1024 * 1024];
        try
        {
            await using var fs = new FileStream(local, FileMode.Open, FileAccess.Read, FileShare.Read, 1, FileOptions.SequentialScan);
            long at = 0;
            int n;
            while ((n = await fs.ReadAsync(buf)) > 0)
            {
                await V.WriteAsync(h, at, buf.AsMemory(0, n));
                at += n;
            }
            await V.CloseAsync(h); // encrypt + upload
        }
        catch
        {
            h.DeleteOnClose = true;
            try { await V.CloseAsync(h); } catch (FsException) { }
            throw;
        }
        finally
        {
            Sodium.Zero(buf);
        }
    }

    [RelayCommand]
    private async Task Download()
    {
        var items = Selected.Where(i => !i.IsDir).ToList();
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
            targets.AddRange(items.Select(i => (i, Path.Combine(d, i.Name))));
        }
        var done = 0;
        foreach (var (item, path) in targets)
        {
            BusyText = $"Downloading and decrypting “{item.Name}”…";
            BusyProgress = 0;
            var ok = await _shell.RunAsync(() => Task.Run(() => DownloadOne(item.Node, path, p => Avalonia.Threading.Dispatcher.UIThread.Post(() => BusyProgress = p))));
            if (!ok) break;
            done++;
        }
        BusyText = null;
        if (done > 0) _shell.Notify(done == 1 ? $"Saved “{targets[0].Item.Name}”." : $"Saved {done} files.");
    }

    /// <summary>Decrypts chunk by chunk into the chosen file. On any failure (tampering included) the partial file is deleted.</summary>
    private async Task DownloadOne(Node node, string path, Action<double> progress)
    {
        var h = V.Open(node);
        var buf = new byte[1024 * 1024];
        var ok = false;
        try
        {
            await using (var fs = new FileStream(path, FileMode.Create, FileAccess.Write, FileShare.None))
            {
                long at = 0;
                while (at < node.Size)
                {
                    var n = await V.ReadAsync(h, at, buf.AsMemory(0, (int)Math.Min(buf.Length, node.Size - at)));
                    if (n <= 0) break;
                    await fs.WriteAsync(buf.AsMemory(0, n));
                    at += n;
                    progress(node.Size == 0 ? 1 : (double)at / node.Size);
                }
            }
            ok = true;
        }
        finally
        {
            Sodium.Zero(buf);
            await V.CloseAsync(h);
            if (!ok) try { File.Delete(path); } catch (IOException) { }
        }
    }

    [RelayCommand]
    private async Task Rename()
    {
        if (Selected.Count != 1)
        {
            _shell.Notify("Select one item to rename.");
            return;
        }
        var item = Selected[0];
        var name = await _shell.AskAsync("Rename", null, input: true, initial: item.Name, confirm: "Rename");
        if (name is null || name == item.Name) return;
        if (await _shell.RunAsync(() => Task.Run(() => V.RenameAsync(PathOf(item.Name), PathOf(name), replace: false))))
            await Load();
    }

    [RelayCommand]
    private async Task Delete()
    {
        var items = Selected.ToList();
        if (items.Count == 0) return;
        var what = items.Count == 1 ? $"“{items[0].Name}”" : $"{items.Count} items";
        var withFolders = items.Any(i => i.IsDir) ? " Folders are deleted with everything in them." : "";
        var ok = await _shell.AskAsync($"Delete {what}?", "This can't be undone." + withFolders, confirm: "Delete", danger: true);
        if (ok is null) return;
        foreach (var i in items)
            if (!await _shell.RunAsync(() => Task.Run(() => V.DeleteNodeAsync(i.Node)))) break;
        await Load();
        await LoadUsage();
    }

    /* ---------------- drive, lock, account ---------------- */

    [RelayCommand]
    private async Task ToggleMount()
    {
        if (!CanMount)
        {
            _shell.Notify(MountUnavailable!);
            return;
        }
        IsMountBusy = true;
        if (S.IsMounted)
        {
            if (!await S.UnmountAsync(force: false)) _shell.Notify("A file is still being saved. Check your connection and try again.", error: true);
        }
        else if (await _shell.RunAsync(S.MountAsync))
        {
            _shell.Notify($"Your files are in File Explorer as {S.MountedAs}");
        }
        IsMountBusy = false;
        RaiseAll();
    }

    [RelayCommand]
    private void OpenInExplorer()
    {
        if (S.IsMounted) S.Platform.Open(DriveLetter + PathOf("").TrimEnd('\\') + "\\");
    }

    [RelayCommand]
    private async Task Lock()
    {
        if (!await S.LockAsync(force: false)) _shell.Notify("A file is still being saved. Check your connection and try again.", error: true);
    }

    [RelayCommand]
    private void OpenWebApp() => _shell.OpenWebApp();

    [RelayCommand]
    private async Task SignOut()
    {
        var ok = await _shell.AskAsync("Sign out of Seyf?", "This locks Seyf, removes the drive and removes your keys from this PC. To use Seyf here again you'll need your recovery code or a key file.", confirm: "Sign out", danger: true);
        if (ok is not null) await _shell.RunAsync(() => S.SignOutAsync(CancellationToken.None));
    }

    [RelayCommand]
    private void OpenSettings()
    {
        Settings = new SettingsViewModel(_shell, () => IsSettingsOpen = false);
        IsSettingsOpen = true;
    }

    internal void OnConfigChanged() => RaiseAll();

    /* ---------------- helpers ---------------- */

    private string UniqueName(string name)
    {
        bool Taken(string n) => _all.Any(i => string.Equals(i.Name, n, StringComparison.OrdinalIgnoreCase));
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
        if (local.Date == today) return "Today " + local.ToString("HH:mm", CultureInfo.CurrentCulture);
        if (local.Date == today.AddDays(-1)) return "Yesterday " + local.ToString("HH:mm", CultureInfo.CurrentCulture);
        return local.ToString(local.Year == today.Year ? "d MMM, HH:mm" : "d MMM yyyy", CultureInfo.CurrentCulture);
    }
}

/// <summary>Settings sheet: drive letter, auto-lock, mount on unlock, server and certificate.</summary>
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

    public IReadOnlyList<string> DriveLetters { get; }
    public bool IsDemo => _shell.IsDemo;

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
            FileTypeFilter = [new FilePickerFileType("Certificate") { Patterns = ["*.crt", "*.pem", "*.cer"] }],
        });
        if (f.Count > 0) CaFile = f[0].TryGetLocalPath();
    }

    [RelayCommand]
    private void ClearCa() => CaFile = null;

    [RelayCommand]
    private void Save()
    {
        var old = _shell.Session.Config;
        var minutes = (int)Math.Clamp(IdleLockMinutes ?? 15, 1, 1440);
        if (!Uri.TryCreate(ApiBase, UriKind.Absolute, out var api) || api.Scheme != "https" || !Uri.TryCreate(Issuer, UriKind.Absolute, out var iss) || iss.Scheme != "https")
        {
            _shell.Notify("Server addresses must be https:// URLs.", error: true);
            return;
        }
        var c = old with { Drive = Drive, IdleLockMinutes = minutes, MountOnUnlock = MountOnUnlock, ApiBase = ApiBase.Trim(), Issuer = Issuer.Trim(), CaFile = string.IsNullOrWhiteSpace(CaFile) ? null : CaFile };
        if (!IsDemo) c.Save();
        _shell.Session.UpdateConfig(c);
        var restart = c.ApiBase != old.ApiBase || c.Issuer != old.Issuer || c.CaFile != old.CaFile;
        var letter = c.Drive != old.Drive && _shell.Session.IsMounted;
        _shell.Notify(restart ? "Saved. Restart Seyf to use the new server settings." : letter ? "Saved. Turn the drive off and on to use the new letter." : "Settings saved.");
        _close();
    }

    [RelayCommand]
    private void Close() => _close();
}
