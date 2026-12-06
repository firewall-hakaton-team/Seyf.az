// Seyf sandbox demo sample (#67). HARMLESS: it does three things a dropper does, so the Windows Sandbox
// monitor has something to report, and nothing else. No network, no deletion, no payload.
//   1. starts a child process (cmd.exe, alive for ~3 s)                -> DYN_CHILD_PROCESS
//   2. copies itself to %APPDATA%\SeyfTestSample\updater.exe            -> DYN_DROPPED_EXECUTABLE
//   3. adds HKCU\...\Run "SeyfTestSample" pointing at that copy          -> DYN_PERSISTENCE_RUN_KEY (malicious)
// Build with build.ps1; run it only inside Windows Sandbox (Seyf does that for you).
using System;
using System.Diagnostics;
using System.IO;
using System.Threading;
using Microsoft.Win32;

static class SeyfTestSample
{
    static void Main()
    {
        Console.Title = "Seyf test sample (harmless)";
        Console.WriteLine("Seyf test sample - harmless demo of dropper behaviour.");

        Console.WriteLine("1. Starting a child process: cmd.exe (3 s)");
        // ping to the loopback only: a 3 s wait that works without a network and without console input
        var child = Process.Start(new ProcessStartInfo("cmd.exe", "/c ver & ping -n 4 127.0.0.1 > nul") { UseShellExecute = false });
        if (child != null) child.WaitForExit();

        string dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "SeyfTestSample");
        string copy = Path.Combine(dir, "updater.exe");
        Directory.CreateDirectory(dir);
        File.Copy(Process.GetCurrentProcess().MainModule.FileName, copy, true);
        Console.WriteLine("2. Copied itself to " + copy);

        using (var run = Registry.CurrentUser.CreateSubKey(@"Software\Microsoft\Windows\CurrentVersion\Run"))
        {
            run.SetValue("SeyfTestSample", "\"" + copy + "\"");
        }
        Console.WriteLine("3. Added HKCU Run value SeyfTestSample (starts again after a reboot)");

        Console.WriteLine("Done. This window closes in 20 s.");
        Thread.Sleep(20000);
    }
}
