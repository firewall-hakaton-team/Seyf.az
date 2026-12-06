using System.Runtime.Versioning;
using Avalonia;
using Avalonia.Controls;
using Avalonia.Controls.ApplicationLifetimes;
using Avalonia.Markup.Xaml;
using Avalonia.Media;
using Avalonia.Media.Imaging;
using Avalonia.Threading;
using Microsoft.Win32;
using Seyf.Windows.Services;
using Seyf.Windows.ViewModels;
using Seyf.Windows.Views;

namespace Seyf.Windows;

public partial class App : Application
{
    /// <summary>Plus Jakarta Sans, bundled (the web app's typeface).</summary>
    internal const string FontFamilyName = "avares://Seyf/Assets/Fonts#Plus Jakarta Sans";
    internal static StartOptions Options { get; set; } = new();
    private ShellViewModel? _shell;
    private MainWindow? _window;
    private bool _exiting;

    public override void Initialize() => AvaloniaXamlLoader.Load(this);

    public override void OnFrameworkInitializationCompleted()
    {
        if (ApplicationLifetime is IClassicDesktopStyleApplicationLifetime desktop)
        {
            desktop.ShutdownMode = ShutdownMode.OnExplicitShutdown;
            var session = Options.Session ?? throw new InvalidOperationException("no session");
            _shell = new ShellViewModel(session);
            _window = new MainWindow { DataContext = _shell, Icon = AppIcon() };
            _window.Closing += OnClosing;
            desktop.MainWindow = _window;
            _window.Show();
            SetUpTray(desktop);
            StartIdleLock(session);
            if (OperatingSystem.IsWindows()) WatchWindowsLock(session);
            Options.OnReady?.Invoke(this);
            _ = StartAsync(session);
        }
        base.OnFrameworkInitializationCompleted();
    }

    /// <summary>Resume a stored sign-in silently; with --mount (or keys stored and MountOnUnlock) go straight to unlocked.</summary>
    private async Task StartAsync(Session session)
    {
        if (Options.StartupNotice is { } n) _shell!.Notify(n, error: true);
        if (session.Backend is DemoBackend demo) await demo.SeedAsync();
        if (!await _shell!.RunAsync(async () => await session.ResumeAsync(CancellationToken.None))) return;
        if (Options.UnlockOnStart && session.State == SessionState.Locked) await _shell.RunAsync(() => session.UnlockAsync(CancellationToken.None));
    }

    /// <summary>
    /// Closing the window keeps Seyf running in the tray while the drive is on (like any sync client); otherwise it quits.
    /// Windows shutting down is never blocked: Seyf locks (saving what it can) and lets it go.
    /// </summary>
    private async void OnClosing(object? sender, WindowClosingEventArgs e)
    {
        if (_exiting) return;
        var s = _shell!.Session;
        if (e.CloseReason is WindowCloseReason.OSShutdown or WindowCloseReason.ApplicationShutdown)
        {
            _exiting = true;
            // Transfers end on worker threads and the drive flush has its own 20 s deadline, so this blocking wait completes
            // (cancel, wait up to 10 s, flush up to 20 s, wipe) unless Windows ends the process first.
            s.LockAsync(force: true).Wait(TimeSpan.FromSeconds(35));
            return;
        }
        e.Cancel = true;
        if (s.IsMounted && Options.TrayAvailable)
        {
            _window!.Hide();
            return;
        }
        await ExitAsync();
    }

    /// <summary>Quit: lock (unmount, wipe) and shut down. Asks first if that would drop running transfers or unsaved edits.</summary>
    internal async Task ExitAsync()
    {
        if (_exiting) return;
        var s = _shell!.Session;
        try
        {
            if (!await s.LockAsync(force: false))
            {
                ShowWindow();
                var running = s.ActiveTransfers;
                var ok = await _shell.AskAsync("Quit Seyf?",
                    running > 0
                        ? $"{(running == 1 ? "A transfer is" : $"{running} transfers are")} still running. Quitting cancels {(running == 1 ? "it" : "them")}."
                        : "A file on the drive hasn't been saved yet (the server can't be reached). Quitting now loses those changes.",
                    confirm: "Quit anyway", danger: true, icon: "I.Logout");
                if (ok is null) return;
            }
            _exiting = true;
            await s.LockAsync(force: true);
        }
        catch (Exception)
        {
            _exiting = true; // never leave a windowless process behind
        }
        finally
        {
            if (_exiting)
            {
                _window?.Close();
                (ApplicationLifetime as IClassicDesktopStyleApplicationLifetime)?.Shutdown();
            }
        }
    }

    internal void ShowWindow()
    {
        if (_window is null) return;
        _window.Show();
        if (_window.WindowState == WindowState.Minimized) _window.WindowState = WindowState.Normal;
        _window.Activate();
    }

    private void SetUpTray(IClassicDesktopStyleApplicationLifetime desktop)
    {
        if (!Options.TrayAvailable) return;
        var s = _shell!.Session;
        var open = new NativeMenuItem("Open Seyf");
        open.Click += (_, _) => ShowWindow();
        var drive = new NativeMenuItem("Open drive in File Explorer");
        drive.Click += (_, _) =>
        {
            if (s.IsMounted) s.Platform.Open(s.MountedAs + "\\");
        };
        var lockItem = new NativeMenuItem("Lock");
        lockItem.Click += async (_, _) =>
        {
            if (!await s.LockAsync(force: false))
            {
                ShowWindow();
                _shell!.Notify("Seyf can't lock while a transfer runs or a file is being saved. Use the lock button to lock anyway.", error: true);
            }
        };
        var exit = new NativeMenuItem("Quit Seyf");
        exit.Click += async (_, _) => await ExitAsync();
        var tray = new TrayIcon
        {
            Icon = AppIcon(),
            ToolTipText = "Seyf",
            Menu = [open, drive, lockItem, new NativeMenuItemSeparator(), exit],
        };
        tray.Clicked += (_, _) => ShowWindow();
        s.Changed += () => Dispatcher.UIThread.Post(() =>
        {
            // Windows puts the app name in front of the tooltip in the icon's accessible name, so it isn't repeated here.
            tray.ToolTipText = s.IsMounted ? $"Drive {s.MountedAs} is on" : s.State == SessionState.Unlocked ? "Unlocked" : "Locked";
            drive.IsEnabled = s.IsMounted;
            lockItem.IsEnabled = s.State == SessionState.Unlocked;
        });
        TrayIcon.SetIcons(this, [tray]);
    }

    /// <summary>
    /// Idle lock. Transfers count as activity. If a file on the drive can't be saved, Seyf keeps trying and says so; after
    /// a further 15 minutes it locks anyway, so keys never stay in memory indefinitely.
    /// </summary>
    private void StartIdleLock(Session s)
    {
        var timer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(30) };
        var busy = false;
        timer.Tick += async (_, _) =>
        {
            if (busy) return; // the previous lock is still saving drive files
            busy = true;
            try
            {
                var limit = TimeSpan.FromMinutes(s.Config.IdleLockMinutes);
                if (s.State == SessionState.NeedsKeys && s.Idle >= limit)
                {
                    _shell!.WipePendingKeys();
                    return;
                }
                if (s.State != SessionState.Unlocked || s.Idle < limit) return;
                if (s.ActiveTransfers > 0)
                {
                    s.Touch();
                    return;
                }
                var force = s.Idle >= limit + TimeSpan.FromMinutes(15);
                if (await s.LockAsync(force)) _shell!.Notify("Seyf locked after inactivity.");
                else _shell!.Notify("Seyf couldn't lock: a file on the drive hasn't been saved yet. Check your connection.", error: true);
            }
            catch (Exception)
            {
                // the next tick tries again
            }
            finally
            {
                busy = false;
            }
        };
        timer.Start();
    }

    /// <summary>Windows locked or the user switched away: lock now, whatever is running (keys must not outlive the session).</summary>
    [SupportedOSPlatform("windows")]
    private void WatchWindowsLock(Session s)
    {
        SystemEvents.SessionSwitch += (_, e) =>
        {
            if (e.Reason is SessionSwitchReason.SessionLock or SessionSwitchReason.SessionLogoff or SessionSwitchReason.ConsoleDisconnect or SessionSwitchReason.RemoteDisconnect)
                Dispatcher.UIThread.Post(async () =>
                {
                    _shell!.WipePendingKeys();
                    try
                    {
                        await s.LockAsync(force: true);
                    }
                    catch (Exception)
                    {
                        // nothing left to do; the volume is disposed in a finally
                    }
                });
        };
    }

    /// <summary>The brand mark (lime rounded square, block S), drawn once into a bitmap: no image files needed.</summary>
    internal static WindowIcon AppIcon()
    {
        var size = new PixelSize(64, 64);
        using var rtb = new RenderTargetBitmap(size);
        using (var ctx = rtb.CreateDrawingContext())
        using (ctx.PushTransform(Matrix.CreateScale(64 / 16.0, 64 / 16.0)))
        {
            ctx.DrawRectangle(new SolidColorBrush(Color.Parse("#DAF43F")), null, new RoundedRect(new Rect(0, 0, 16, 16), 3));
            ctx.DrawGeometry(new SolidColorBrush(Color.Parse("#0D1002")), null, Geometry.Parse("M4,3 H12 V5 H6 V7 H12 V13 H4 V11 H10 V9 H4 Z"));
        }
        var ms = new MemoryStream();
        rtb.Save(ms);
        ms.Position = 0;
        return new WindowIcon(ms);
    }
}

/// <summary>How Program.cs starts the app.</summary>
internal sealed class StartOptions
{
    public Session? Session { get; init; }
    public bool UnlockOnStart { get; init; }
    public bool TrayAvailable { get; init; }
    /// <summary>Shown once after start (a settings problem that was worked around).</summary>
    public string? StartupNotice { get; init; }
    public Action<App>? OnReady { get; init; }
}
