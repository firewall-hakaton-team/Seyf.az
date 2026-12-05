using System.Net.Http;
using System.Security.Authentication;
using Avalonia.Platform.Storage;
using Avalonia.Threading;
using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using Seyf.Core.Api;
using Seyf.Core.Auth;
using Seyf.Core.Crypto;
using Seyf.Core.Volume;
using Seyf.Windows.Services;

namespace Seyf.Windows.ViewModels;

public abstract class ViewModelBase : ObservableObject;

/// <summary>A modal question shown over the window. Completes with the input text ("" without input), or null on cancel.</summary>
public sealed partial class DialogViewModel : ViewModelBase
{
    private readonly TaskCompletionSource<string?> _done = new();

    public required string Title { get; init; }
    public string? Message { get; init; }
    public bool HasInput { get; init; }
    public string ConfirmText { get; init; } = "OK";
    public string CancelText { get; init; } = "Cancel";
    public bool IsDanger { get; init; }
    /// <summary>Icon resource key for the head chip (App.axaml "I.*").</summary>
    public string Icon { get; init; } = "I.Shield";
    [ObservableProperty] private string _input = "";

    public Task<string?> Result => _done.Task;

    [RelayCommand]
    private void Confirm()
    {
        if (HasInput && string.IsNullOrWhiteSpace(Input)) return;
        _done.TrySetResult(HasInput ? Input.Trim() : "");
    }

    [RelayCommand]
    private void Cancel() => _done.TrySetResult(null);

    internal void Dismiss() => _done.TrySetResult(null);
}

/// <summary>
/// The window: one page at a time (sign in, set up, locked, drive), plus dialogs and short notices.
/// The page follows <see cref="Session.State"/>; every action goes through <see cref="RunAsync"/> so errors are shown, not thrown.
/// </summary>
public sealed partial class ShellViewModel : ViewModelBase
{
    internal Session Session { get; }
    private SignInViewModel? _signIn;
    private SetupViewModel? _setup;
    private LockedViewModel? _locked;
    private DriveViewModel? _drive;
    private CancellationTokenSource? _noticeTimer;

    [ObservableProperty] private ViewModelBase? _page;
    [ObservableProperty] private DialogViewModel? _dialog;
    [ObservableProperty] private string? _notice;
    [ObservableProperty] private bool _noticeIsError;
    [ObservableProperty] private SettingsViewModel? _settings;

    /// <summary>Set by the window: file pickers.</summary>
    public IStorageProvider? Storage { get; set; }
    public bool IsDemo => Session.Backend.IsDemo;
    public string Title => IsDemo ? "Seyf — demo (offline)" : "Seyf";

    internal ShellViewModel(Session session)
    {
        Session = session;
        session.Changed += () => Dispatcher.UIThread.Post(Route);
        session.DriveError += r => Dispatcher.UIThread.Post(() => Notify("Drive: " + r, error: true));
        Route();
    }

    private SessionState? _routed;

    internal void Route()
    {
        var state = Session.State; // read once: a lock on another thread must not split this decision
        if (state != _routed)
        {
            // A question asked on the previous screen (delete, rename, lock anyway) must not outlive it: answering it
            // later would act on rows and a volume that are gone.
            Dialog?.Dismiss();
            _routed = state;
        }
        Page = state switch
        {
            SessionState.SignedOut => _signIn ??= new SignInViewModel(this),
            SessionState.NeedsKeys => _setup ??= new SetupViewModel(this),
            SessionState.Locked => _locked ??= new LockedViewModel(this),
            _ => _drive ??= new DriveViewModel(this),
        };
        if (state != SessionState.Unlocked && _drive is not null)
        {
            _drive.Detach();
            _drive = null;
        }
        if (state != SessionState.NeedsKeys && _setup is not null)
        {
            _setup.Wipe();
            _setup = null;
        }
        if (state == SessionState.SignedOut) _locked = null;
        if (Page is DriveViewModel d) d.Attach();
        if (Page is LockedViewModel l) l.Refresh();
        OnPropertyChanged(nameof(IsUnlocked));
    }

    public bool IsUnlocked => Session.State == SessionState.Unlocked;

    /// <summary>Windows locked or the PC sat idle on the setup screen: drop keys that were decrypted but not yet confirmed.</summary>
    internal void WipePendingKeys() => _setup?.Wipe();

    public void Notify(string text, bool error = false)
    {
        Notice = text;
        NoticeIsError = error;
        _noticeTimer?.Cancel();
        var cts = _noticeTimer = new CancellationTokenSource();
        _ = Task.Delay(error ? 8000 : 4000, cts.Token).ContinueWith(t =>
        {
            if (!t.IsCanceled) Dispatcher.UIThread.Post(() => Notice = null);
        }, TaskScheduler.Default);
    }

    [RelayCommand]
    private void DismissNotice() => Notice = null;

    public async Task<string?> AskAsync(string title, string? message = null, bool input = false, string initial = "", string confirm = "OK", bool danger = false, string? icon = null)
    {
        Dialog?.Dismiss(); // one question at a time: the older one counts as cancelled
        var d = new DialogViewModel
        {
            Title = title, Message = message, HasInput = input, Input = initial, ConfirmText = confirm, IsDanger = danger,
            Icon = icon ?? (danger ? "I.Trash" : input ? "I.Pencil" : "I.Shield"),
        };
        Dialog = d;
        try
        {
            return await d.Result;
        }
        finally
        {
            if (ReferenceEquals(Dialog, d)) Dialog = null;
        }
    }

    [RelayCommand]
    internal void OpenSettings() => Settings = new SettingsViewModel(this, () => Settings = null);

    /// <summary>Runs an action; any failure becomes a short, content-free notice. Returns false on failure.</summary>
    public async Task<bool> RunAsync(Func<Task> action)
    {
        try
        {
            await action();
            return true;
        }
        catch (OperationCanceledException e) when (e.InnerException is not TimeoutException)
        {
            return false; // the user (or a lock) cancelled
        }
        catch (Exception e) when (IsExpiredSignIn(e))
        {
            await Session.SignInExpiredAsync();
            Notify("Your sign-in expired. Sign in again: your keys are still on this PC.", error: true);
            return false;
        }
        catch (Exception e)
        {
            Notify(Describe(e), error: true);
            return false;
        }
    }

    private bool IsExpiredSignIn(Exception e) =>
        Session.Me is not null && !Session.Backend.IsDemo
        && e is UnauthorizedAccessException or SeyfApiException { Status: 401 } or FsException { InnerException: SeyfApiException { Status: 401 } };

    public void OpenWebApp()
    {
        if (!Session.Platform.Open(Session.Config.WebApp)) Notify("Couldn't open a browser. Go to " + Session.Config.WebApp, error: true);
    }

    internal static string Describe(Exception e) => e switch
    {
        KeyPinMismatchException => "Your account's keys changed on the server, so Seyf stopped. If you reset your keys, sign out here and set up this PC again.",
        CryptographicFailure c => "That did not unlock your keys: " + c.Message + ".",
        FsException f => FsMessage(f),
        SeyfApiException { Status: 0 } => "The Seyf server can't be reached. Check your connection.",
        SeyfApiException { Status: 401 or 403 } => "Your sign-in expired. Sign in again.",
        SeyfApiException { Status: 409 } => "Something with that name already exists here.",
        SeyfApiException { Status: 413 or 422 } => "Not enough storage space.",
        SeyfApiException a => $"The server refused that ({a.Status}).",
        HttpRequestException { InnerException: AuthenticationException } => "The server's certificate isn't trusted. In Settings, choose its CA certificate file.",
        OperationCanceledException { InnerException: TimeoutException } => "The Seyf server took too long to answer. Try again.",
        HttpRequestException => "The Seyf server can't be reached. Check your connection.",
        UnauthorizedAccessException u => "Sign-in needed: " + u.Message + ".",
        InvalidOperationException i => i.Message,
        IOException io => "File error: " + io.Message,
        _ => "Something went wrong (" + e.GetType().Name + ").",
    };

    private static string FsMessage(FsException f) => f.Status switch
    {
        NtStatus.DataError => "This file is damaged or was tampered with, so Seyf refused to open it.",
        NtStatus.AccessDenied => "This item can't be opened with your keys.",
        NtStatus.ObjectNameCollision => "Something with that name already exists here.",
        NtStatus.ObjectNameInvalid => "That name isn't allowed. Names can't contain \\ / : * ? \" < > | or be empty.",
        NtStatus.FileTooLarge => "Files over 1 GiB can't be uploaded from this app yet. Use the web app.",
        NtStatus.DiskFull => "Not enough storage space.",
        NtStatus.NetworkUnreachable => "The Seyf server can't be reached. Check your connection.",
        _ => "That didn't work (" + f.Reason + ").",
    };
}
