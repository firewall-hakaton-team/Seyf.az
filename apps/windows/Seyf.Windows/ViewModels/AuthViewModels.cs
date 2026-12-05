using Avalonia.Platform.Storage;
using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using Seyf.Core.Crypto;
using Seyf.Windows.Services;

namespace Seyf.Windows.ViewModels;

/// <summary>Step 1: sign in through the system browser (the app never sees the password).</summary>
public sealed partial class SignInViewModel(ShellViewModel shell) : ViewModelBase
{
    private CancellationTokenSource? _cts;
    private Uri? _lastUrl;

    [ObservableProperty] private bool _isWaiting;
    [ObservableProperty] private string? _error;

    public string ServerName => shell.Session.Backend.ServerName;
    public bool IsDemo => shell.IsDemo;

    [RelayCommand]
    private async Task SignIn()
    {
        Error = null;
        IsWaiting = true;
        _cts = new CancellationTokenSource();
        try
        {
            await shell.Session.SignInAsync(u =>
            {
                _lastUrl = u;
                if (!shell.Session.Platform.Open(u.AbsoluteUri))
                    Avalonia.Threading.Dispatcher.UIThread.Post(() => Error = "Couldn't open your browser. Set a default browser in Windows, then click Open the page again.");
            }, _cts.Token);
        }
        catch (OperationCanceledException)
        {
        }
        catch (Exception e)
        {
            Error = ShellViewModel.Describe(e);
        }
        finally
        {
            IsWaiting = false;
        }
    }

    [RelayCommand]
    private void Cancel() => _cts?.Cancel();

    [RelayCommand]
    private void OpenAgain()
    {
        if (_lastUrl is not null) shell.Session.Platform.Open(_lastUrl.AbsoluteUri);
    }

    [RelayCommand]
    private void OpenWebApp() => shell.OpenWebApp();

    [RelayCommand]
    private void OpenSettings() => shell.OpenSettings();
}

/// <summary>Step 2 (first run on this PC): bring the keys over with the recovery code or a .seyfkey file, then compare the fingerprint.</summary>
public sealed partial class SetupViewModel(ShellViewModel shell) : ViewModelBase
{
    private IdentityKeys? _pending;

    [ObservableProperty] [NotifyPropertyChangedFor(nameof(IsCodeTab), nameof(IsFileTab))] private int _tab; // 0 = recovery code, 1 = key file
    [ObservableProperty] private string _recoveryCode = "";
    [ObservableProperty] private string? _keyFileName;
    [ObservableProperty] private string _passphrase = "";
    [ObservableProperty] private bool _isBusy;
    [ObservableProperty] private string? _error;
    [ObservableProperty] private bool _isConfirming;
    [ObservableProperty] private string _fingerprint = "";
    private string? _keyFileJson;

    public string Email => shell.Session.Me?.Email ?? "";
    public bool IsDemo => shell.IsDemo;
    public bool IsCodeTab => Tab == 0;
    public bool IsFileTab => Tab == 1;
    public string? DemoRecoveryCode => shell.Session.Backend.Hints?.RecoveryCode;
    public string? DemoPassphrase => shell.Session.Backend.Hints?.KeyFilePassphrase;

    [RelayCommand]
    private void ShowTab(string tab)
    {
        Tab = tab == "file" ? 1 : 0;
        Error = null;
    }

    [RelayCommand]
    private void UseDemoCode() => RecoveryCode = DemoRecoveryCode ?? "";

    [RelayCommand]
    private void UseDemoKeyFile()
    {
        if (shell.Session.Backend.Hints is not { } h) return;
        _keyFileJson = h.KeyFileJson;
        KeyFileName = "leyla-demo.seyfkey";
        Passphrase = h.KeyFilePassphrase;
    }

    [RelayCommand]
    private async Task ChooseKeyFile()
    {
        if (shell.Storage is null) return;
        var files = await shell.Storage.OpenFilePickerAsync(new FilePickerOpenOptions
        {
            Title = "Choose your Seyf key file",
            AllowMultiple = false,
            FileTypeFilter = [new FilePickerFileType("Seyf key file") { Patterns = ["*.seyfkey"] }],
        });
        if (files.Count == 0) return;
        try
        {
            await using var s = await files[0].OpenReadAsync();
            if (s.Length > 64 * 1024)
            {
                Error = "That file is too large to be a Seyf key file.";
                return;
            }
            using var r = new StreamReader(s);
            _keyFileJson = await r.ReadToEndAsync();
            KeyFileName = files[0].Name;
            Error = null;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            Error = "That file couldn't be read: " + e.Message;
        }
    }

    private int _wipes;

    [RelayCommand]
    private async Task Continue()
    {
        Error = null;
        if (Tab == 0 && string.IsNullOrWhiteSpace(RecoveryCode))
        {
            Error = "Enter your recovery code.";
            return;
        }
        if (Tab == 1 && (_keyFileJson is null || Passphrase.Length == 0))
        {
            Error = "Choose your key file and enter its passphrase.";
            return;
        }
        IsBusy = true;
        var wipes = _wipes;
        try
        {
            var keys = Tab == 0
                ? await shell.Session.KeysFromRecoveryCodeAsync(RecoveryCode, CancellationToken.None)
                : await shell.Session.KeysFromFileAsync(_keyFileJson!, Passphrase, CancellationToken.None);
            if (wipes != _wipes || shell.Session.State != SessionState.NeedsKeys)
            {
                keys.Dispose(); // signed out, Windows locked or setup left while the keys were being decrypted
                return;
            }
            _pending?.Dispose();
            _pending = keys;
            Fingerprint = Session.Fingerprint(keys);
            IsConfirming = true;
        }
        catch (Exception e)
        {
            Error = ShellViewModel.Describe(e);
        }
        finally
        {
            IsBusy = false;
            Passphrase = "";
        }
    }

    [RelayCommand]
    private async Task ConfirmMatch()
    {
        if (_pending is null) return;
        var keys = _pending;
        _pending = null;
        RecoveryCode = "";
        IsConfirming = false;
        if (await shell.RunAsync(() =>
        {
            try
            {
                shell.Session.AcceptKeys(keys);
            }
            catch
            {
                keys.Dispose();
                throw;
            }
            return Task.CompletedTask;
        }))
            shell.Notify("This PC is set up. Your files are unlocked.");
    }

    /// <summary>Drops keys that were decrypted but not confirmed (leaving setup, Windows lock, idle).</summary>
    internal void Wipe()
    {
        _wipes++;
        _pending?.Dispose();
        _pending = null;
        _keyFileJson = null;
        Passphrase = "";
        RecoveryCode = "";
        IsConfirming = false;
    }

    [RelayCommand]
    private void RejectMatch()
    {
        _pending?.Dispose();
        _pending = null;
        RecoveryCode = "";
        IsConfirming = false;
        Error = "Keys not saved. If the fingerprints differ, someone may be interfering: stop and ask your administrator.";
    }

    [RelayCommand]
    private void OpenWebApp() => shell.OpenWebApp();

    [RelayCommand]
    private Task SignOut()
    {
        Wipe();
        return shell.RunAsync(() => shell.Session.SignOutAsync(CancellationToken.None));
    }

    [RelayCommand]
    private void OpenSettings() => shell.OpenSettings();
}

/// <summary>Keys are stored on this PC but not in memory: one button to unlock.</summary>
public sealed partial class LockedViewModel(ShellViewModel shell) : ViewModelBase
{
    [ObservableProperty] private bool _isBusy;
    [ObservableProperty] private string? _error;

    public string Email => shell.Session.Me?.Email ?? "";
    public string DisplayName => shell.Session.Me?.DisplayName ?? "";
    public string Initials => DriveViewModel.InitialsOf(DisplayName, Email);

    internal void Refresh()
    {
        OnPropertyChanged(nameof(Email));
        OnPropertyChanged(nameof(DisplayName));
        OnPropertyChanged(nameof(Initials));
    }

    [RelayCommand]
    private async Task Unlock()
    {
        Error = null;
        IsBusy = true;
        try
        {
            if (!await shell.RunAsync(() => shell.Session.UnlockAsync(CancellationToken.None)) && shell.NoticeIsError)
                (Error, shell.Notice) = (shell.Notice, null);
        }
        catch (Exception e)
        {
            Error = ShellViewModel.Describe(e);
        }
        finally
        {
            IsBusy = false;
        }
    }

    [RelayCommand]
    private void OpenSettings() => shell.OpenSettings();

    [RelayCommand]
    private async Task SignOut()
    {
        var ok = await shell.AskAsync("Sign out of Seyf?", "This removes your keys from this PC. To use Seyf here again you'll need your recovery code or a key file.", confirm: "Sign out", danger: true);
        if (ok is not null) await shell.RunAsync(() => shell.Session.SignOutAsync(CancellationToken.None));
    }
}
