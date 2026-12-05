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
        if (session.Backend is DemoBackend demo) await demo.SeedAsync();
        if (!await _shell!.RunAsync(async () => await session.ResumeAsync(CancellationToken.None))) return;
        if (Options.UnlockOnStart && session.State == SessionState.Locked) await _shell.RunAsync(() => session.UnlockAsync(CancellationToken.None));
    }

    /// <summary>Closing the window keeps Seyf running in the tray while the drive is on (like any sync client); otherwise it quits.</summary>
    private async void OnClosing(object? sender, WindowClosingEventArgs e)
    {
        if (_exiting) return;
        var s = _shell!.Session;
        if (s.IsMounted && Options.TrayAvailable)
        {
            e.Cancel = true;
            _window!.Hide();
            return;
        }
        e.Cancel = true;
        await ExitAsync();
    }

    internal async Task ExitAsync()
    {
        if (_exiting) return;
        _exiting = true;
        await _shell!.Session.LockAsync(force: true);
        _window?.Close();
        (ApplicationLifetime as IClassicDesktopStyleApplicationLifetime)?.Shutdown();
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
        lockItem.Click += async (_, _) => await s.LockAsync(force: false);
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
            tray.ToolTipText = s.IsMounted ? $"Seyf: on {s.MountedAs}" : s.State == SessionState.Unlocked ? "Seyf: unlocked" : "Seyf: locked";
            drive.IsEnabled = s.IsMounted;
            lockItem.IsEnabled = s.State == SessionState.Unlocked;
        });
        TrayIcon.SetIcons(this, [tray]);
    }

    private void StartIdleLock(Session s)
    {
        var timer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(30) };
        timer.Tick += async (_, _) =>
        {
            if (s.State != SessionState.Unlocked || s.Idle < TimeSpan.FromMinutes(s.Config.IdleLockMinutes)) return;
            if (await s.LockAsync(force: false)) _shell!.Notify("Seyf locked after inactivity.");
        };
        timer.Start();
    }

    [SupportedOSPlatform("windows")]
    private void WatchWindowsLock(Session s)
    {
        SystemEvents.SessionSwitch += (_, e) =>
        {
            if (e.Reason is SessionSwitchReason.SessionLock or SessionSwitchReason.SessionLogoff or SessionSwitchReason.ConsoleDisconnect or SessionSwitchReason.RemoteDisconnect)
                Dispatcher.UIThread.Post(async () => await s.LockAsync(force: false));
        };
    }

    /// <summary>The shield, drawn once into a bitmap: the window and tray icon need no image files.</summary>
    internal static WindowIcon AppIcon()
    {
        var size = new PixelSize(64, 64);
        using var rtb = new RenderTargetBitmap(size);
        using (var ctx = rtb.CreateDrawingContext())
        {
            var shield = Geometry.Parse("M12,2.5 L19.5,5.5 V11 C19.5,15.8 16.3,19.8 12,21.5 C7.7,19.8 4.5,15.8 4.5,11 V5.5 Z");
            var tick = Geometry.Parse("M8.8,11.8 L11,14 L15.4,9.6");
            using (ctx.PushTransform(Matrix.CreateScale(64 / 24.0, 64 / 24.0)))
            {
                ctx.DrawGeometry(new SolidColorBrush(Color.Parse("#0F766E")), null, shield);
                ctx.DrawGeometry(null, new Pen(Brushes.White, 2, lineCap: PenLineCap.Round, lineJoin: PenLineJoin.Round), tick);
            }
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
    public Action<App>? OnReady { get; init; }
}
