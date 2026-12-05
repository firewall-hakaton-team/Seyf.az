using Seyf.Core.Crypto;

namespace Seyf.Windows;

internal static class Program
{
    [STAThread]
    private static int Main()
    {
        using var single = new Mutex(true, @"Local\Seyf.Windows.Tray", out var first);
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
        Application.Run(new TrayApp(cfg));
        return 0;
    }
}
