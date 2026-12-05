using Seyf.Core.Crypto;

namespace Seyf.Windows;

internal static class Program
{
    /// <summary>Signals the running instance to save, unmount, wipe and exit (used by "Seyf.exe --exit").</summary>
    public const string ExitEventName = @"Local\Seyf.Windows.Exit";

    [STAThread]
    private static int Main(string[] args)
    {
        using var exitEvent = new EventWaitHandle(false, EventResetMode.AutoReset, ExitEventName);
        using var single = new Mutex(true, @"Local\Seyf.Windows.Tray", out var first);
        if (args.Contains("--exit"))
        {
            if (!first) exitEvent.Set();
            return 0;
        }
        if (!first) return 0;
        CrashDumps.Exclude();
        ApplicationConfiguration.Initialize();
        AppConfig cfg;
        try
        {
            Sodium.Init();
            cfg = AppConfig.Load();
        }
        catch (Exception e)
        {
            MessageBox.Show("Seyf could not start: " + e.Message, "Seyf", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
        Application.Run(new TrayApp(cfg, exitEvent, mountOnStart: args.Contains("--mount")));
        return 0;
    }
}
