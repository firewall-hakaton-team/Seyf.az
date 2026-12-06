using System.Runtime.Versioning;
using Avalonia;
using Avalonia.Media;
using Seyf.Core.Crypto;
using Seyf.Windows.Platform;
using Seyf.Windows.Services;

namespace Seyf.Windows;

internal static class Program
{
    /// <summary>Signals the running instance to save, unmount, wipe and quit ("Seyf.exe --exit").</summary>
    public const string ExitEventName = @"Local\Seyf.Windows.Exit";
    /// <summary>Signals the running instance to show its window (a second start without arguments).</summary>
    public const string ShowEventName = @"Local\Seyf.Windows.Show";

    [STAThread]
    private static int Main(string[] args)
    {
        if (OperatingSystem.IsWindows() && (args.Contains("--install-badges") || args.Contains("--uninstall-badges")))
            return BadgeInstall.Run(install: args.Contains("--install-badges"),
                args.FirstOrDefault(a => a.StartsWith("--result=", StringComparison.Ordinal))?["--result=".Length..]);
        var demo = args.Contains("--demo") || !OperatingSystem.IsWindows();
        if (OperatingSystem.IsWindows() && !demo) return RunWindows(args);
        if (OperatingSystem.IsWindows())
        {
            CrashDumps.Exclude(); // the demo drive can hold real files copied into it
            DriveIcon.RemoveStale(); // a crash left the drive icon and label behind
            BadgeServer.RemoveStale(); // and the drive letter published for the Explorer badges
        }
        return Run(args, demo: true, exitEvent: null, showEvent: null);
    }

    [SupportedOSPlatform("windows")]
    private static int RunWindows(string[] args)
    {
        using var exitEvent = new EventWaitHandle(false, EventResetMode.AutoReset, ExitEventName);
        using var showEvent = new EventWaitHandle(false, EventResetMode.AutoReset, ShowEventName);
        using var single = new Mutex(true, @"Local\Seyf.Windows.App", out var first);
        if (!first)
        {
            if (args.Contains("--exit")) exitEvent.Set();
            else showEvent.Set();
            return 0;
        }
        if (args.Contains("--exit")) return 0;
        CrashDumps.Exclude();
        DriveIcon.RemoveStale(); // only the first instance gets here, so no running Seyf owns those entries
        BadgeServer.RemoveStale();
        return Run(args, demo: false, exitEvent, showEvent);
    }

    private static int Run(string[] args, bool demo, EventWaitHandle? exitEvent, EventWaitHandle? showEvent)
    {
        Sodium.Init();
        AppConfig cfg;
        string? notice = null;
        try
        {
            cfg = demo ? new AppConfig() : AppConfig.Load();
        }
        catch (Exception e) when (e is not OutOfMemoryException)
        {
            // Never refuse to start over a settings file: use defaults and say so (Settings can fix it).
            notice = "Your settings file couldn't be read (" + e.Message + "), so Seyf is using the defaults.";
            cfg = new AppConfig();
        }

        IPlatform platform;
        IBackend backend;
        string vaultPath;
        if (demo)
        {
            platform = new DemoPlatform();
            backend = new DemoBackend(DemoOptions.FromArgs(args)); // --demo-slow-upload[=s], --demo-fail-uploads, --demo-attention
            // The demo uses the public test identity; its "stored keys" go to a throwaway folder deleted on exit.
            vaultPath = Path.Combine(Path.GetTempPath(), "seyf-demo-" + Guid.NewGuid().ToString("N")[..8], "keys.bin");
        }
        else if (OperatingSystem.IsWindows())
        {
            platform = new WindowsPlatform();
            try
            {
                backend = new LiveBackend(cfg, platform.Secrets);
            }
            catch (Exception e) when (e is not OutOfMemoryException && cfg.CaFile is not null)
            {
                notice = "The server certificate file in Settings can't be used, so Seyf trusts only Windows' certificates for now.";
                cfg = cfg with { CaFile = null };
                backend = new LiveBackend(cfg, platform.Secrets);
            }
            vaultPath = AppConfig.KeysPath;
        }
        else
        {
            throw new PlatformNotSupportedException("Seyf for Windows runs on Windows; elsewhere only --demo.");
        }

        var session = new Session(cfg, platform, backend, vaultPath);
        App.Options = new StartOptions
        {
            Session = session,
            UnlockOnStart = args.Contains("--mount") || cfg.MountOnUnlock,
            TrayAvailable = OperatingSystem.IsWindows(),
            StartupNotice = notice,
            OnReady = app =>
            {
                Watch(exitEvent, () => _ = app.ExitAsync());
                Watch(showEvent, app.ShowWindow);
            },
        };
        try
        {
            return BuildAvaloniaApp().StartWithClassicDesktopLifetime(args);
        }
        finally
        {
            if (demo && Directory.Exists(Path.GetDirectoryName(vaultPath))) Directory.Delete(Path.GetDirectoryName(vaultPath)!, recursive: true);
        }
    }

    private static void Watch(EventWaitHandle? ev, Action onSignal)
    {
        if (ev is null) return;
        ThreadPool.RegisterWaitForSingleObject(ev, (_, _) => Avalonia.Threading.Dispatcher.UIThread.Post(onSignal), null, Timeout.Infinite, executeOnlyOnce: false);
    }

    public static AppBuilder BuildAvaloniaApp() => AppBuilder.Configure<App>().UsePlatformDetect().WithSeyfFont().LogToTrace();

    /// <summary>The web app's typeface, bundled, as the default for every control.</summary>
    public static AppBuilder WithSeyfFont(this AppBuilder b) => b.With(new FontManagerOptions { DefaultFamilyName = App.FontFamilyName });
}
