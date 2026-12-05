using Microsoft.Win32;
using Seyf.Core.Crypto;

namespace Seyf.Windows;

/// <summary>
/// Tray icon and menu. Every action runs async so the menu (and Explorer) never wait on the network.
/// Errors are shown as short notifications; they never contain file names or content.
/// </summary>
internal sealed class TrayApp : ApplicationContext
{
    private readonly Session _s;
    private readonly NotifyIcon _icon;
    private readonly ToolStripMenuItem _status = new() { Enabled = false };
    private readonly ToolStripMenuItem _signIn, _unlock, _setup, _openDrive, _lock, _signOut;
    private readonly System.Windows.Forms.Timer _idle = new() { Interval = 30_000 };
    private readonly SynchronizationContext _ui;
    private string? _lastError;
    private DateTime _lastBalloon;
    private bool _busy;

    private readonly RegisteredWaitHandle _exitWait;

    public TrayApp(AppConfig cfg, EventWaitHandle exitEvent, bool mountOnStart)
    {
        _ui = SynchronizationContext.Current ?? new WindowsFormsSynchronizationContext();
        _s = new Session(cfg, ReportFromFs);
        _signIn = new ToolStripMenuItem("Sign in…", null, (_, _) => Do(SignInAsync));
        _unlock = new ToolStripMenuItem($"Unlock and mount {cfg.Drive}", null, (_, _) => Do(() => _s.UnlockAndMountAsync(CancellationToken.None)));
        _setup = new ToolStripMenuItem("Set up this PC");
        _setup.DropDownItems.Add("With my recovery code…", null, (_, _) => Do(SetupWithRecoveryCodeAsync));
        _setup.DropDownItems.Add("With a key file (.seyfkey)…", null, (_, _) => Do(SetupWithKeyFileAsync));
        _openDrive = new ToolStripMenuItem($"Open {cfg.Drive}", null, (_, _) => _s.OpenDrive());
        _lock = new ToolStripMenuItem("Lock (unmount and forget keys in memory)", null, (_, _) => Do(() => _s.LockAsync(force: false).ContinueWith(t =>
        {
            if (!t.Result) throw new InvalidOperationException("A file could not be saved. Check your connection, then lock again.");
        }, TaskScheduler.Default)));
        _signOut = new ToolStripMenuItem("Sign out and remove keys from this PC…", null, (_, _) => Do(SignOutAsync));
        var menu = new ContextMenuStrip();
        menu.Items.AddRange([
            _status, new ToolStripSeparator(), _signIn, _setup, _unlock, _openDrive, _lock, new ToolStripSeparator(),
            new ToolStripMenuItem("Open Seyf in the browser", null, (_, _) => _s.OpenWebApp()), _signOut, new ToolStripSeparator(),
            new ToolStripMenuItem("Exit", null, (_, _) => Exit()),
        ]);
        _icon = new NotifyIcon { Icon = SystemIcons.Shield, Text = "Seyf", ContextMenuStrip = menu, Visible = true };
        _icon.DoubleClick += (_, _) =>
        {
            if (_s.State == SessionState.Mounted) _s.OpenDrive();
        };
        _idle.Tick += (_, _) => IdleCheck();
        _idle.Start();
        SystemEvents.SessionSwitch += OnSessionSwitch;
        Refresh();
        _exitWait = ThreadPool.RegisterWaitForSingleObject(exitEvent, (_, _) => _ui.Post(_ => Exit(), null), null, Timeout.Infinite, executeOnlyOnce: true);
        // Resume a previous session silently (stored refresh token); never opens the browser on its own.
        // --mount also unlocks from this PC's stored keys, so scripts can start the drive without clicks.
        Do(async () =>
        {
            await _s.SignInAsync(interactive: false, CancellationToken.None);
            if (mountOnStart && _s.State == SessionState.Locked) await _s.UnlockAndMountAsync(CancellationToken.None);
        });
    }

    private async Task SignInAsync()
    {
        Notify("Finish signing in in your browser.");
        await _s.SignInAsync(interactive: true, CancellationToken.None);
        if (_s.State == SessionState.Locked) await _s.UnlockAndMountAsync(CancellationToken.None);
        else if (_s.State == SessionState.NeedsKeys) Notify("Signed in. Now set up this PC with your recovery code or a key file.");
    }

    private async Task SetupWithRecoveryCodeAsync()
    {
        var code = Prompt.Ask("Set up this PC", "Enter your Seyf recovery code (26 characters, dashes optional).", secret: true);
        if (code is null) return;
        var keys = await _s.KeysFromRecoveryCodeAsync(code, CancellationToken.None);
        await ConfirmAndMountAsync(keys);
    }

    private async Task SetupWithKeyFileAsync()
    {
        using var dlg = new OpenFileDialog { Title = "Choose your Seyf key file", Filter = "Seyf key file (*.seyfkey)|*.seyfkey", CheckFileExists = true };
        if (dlg.ShowDialog() != DialogResult.OK) return;
        var json = await File.ReadAllTextAsync(dlg.FileName);
        var pass = Prompt.Ask("Set up this PC", "Enter the passphrase you chose when you exported the key file.", secret: true);
        if (pass is null) return;
        Notify("Checking the key file…");
        var keys = await _s.KeysFromFileAsync(json, pass, CancellationToken.None);
        await ConfirmAndMountAsync(keys);
    }

    private async Task ConfirmAndMountAsync(IdentityKeys keys)
    {
        var fp = Session.Fingerprint(keys);
        var ok = MessageBox.Show(
            $"Your key fingerprint is:\n\n{fp}\n\nIt must match the fingerprint shown in the Seyf web app (Contacts, Your fingerprint). Does it match?",
            "Seyf: confirm your keys", MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2);
        if (ok != DialogResult.Yes)
        {
            keys.Dispose();
            Notify("Keys not saved.");
            return;
        }
        await _s.AcceptKeysAndMountAsync(keys);
        Notify($"Seyf is on {_s.Drive}");
    }

    private async Task SignOutAsync()
    {
        var ok = MessageBox.Show("Unmount the drive, sign out and remove your keys from this PC? You will need your recovery code or a key file to set it up again.",
            "Seyf", MessageBoxButtons.OKCancel, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2);
        if (ok == DialogResult.OK) await _s.SignOutAsync(CancellationToken.None);
    }

    private void IdleCheck()
    {
        if (_busy || _s.State != SessionState.Mounted || _s.Idle < TimeSpan.FromMinutes(_s.IdleLockMinutes)) return;
        Do(async () =>
        {
            if (await _s.LockAsync(force: false)) Notify("Seyf locked after inactivity.");
        });
    }

    private void OnSessionSwitch(object? sender, SessionSwitchEventArgs e)
    {
        if (e.Reason is SessionSwitchReason.SessionLock or SessionSwitchReason.SessionLogoff or SessionSwitchReason.ConsoleDisconnect or SessionSwitchReason.RemoteDisconnect)
            _ui.Post(_ => Do(() => _s.LockAsync(force: false)), null);
    }

    /// <summary>Runs one action at a time; shows its failure without crashing the tray.</summary>
    private async void Do(Func<Task> action)
    {
        if (_busy) return;
        _busy = true;
        Refresh();
        try
        {
            await action();
            _lastError = null;
        }
        catch (Exception e)
        {
            _lastError = Describe(e);
            Notify(_lastError, error: true);
        }
        finally
        {
            _busy = false;
            Refresh();
        }
    }

    private static string Describe(Exception e) => e switch
    {
        Seyf.Core.Auth.KeyPinMismatchException => "Your account's keys changed on the server. Seyf stopped. Check the web app; if you reset your keys, sign out here and set up this PC again.",
        CryptographicFailure c => "Keys did not unlock: " + c.Message,
        Seyf.Core.Api.SeyfApiException { Status: 0 } => "Seyf server unreachable. Check your connection.",
        Seyf.Core.Api.SeyfApiException a => $"Server refused the request ({a.Status}).",
        UnauthorizedAccessException u => "Sign-in needed: " + u.Message,
        HttpRequestException => "Seyf server unreachable. Check your connection.",
        OperationCanceledException => "Cancelled.",
        InvalidOperationException i => i.Message,
        _ => "Something went wrong (" + e.GetType().Name + ").",
    };

    /// <summary>Called on WinFsp threads. Never includes names or content (see SeyfFileSystem).</summary>
    private void ReportFromFs(string reason) => _ui.Post(_ =>
    {
        _lastError = "Drive: " + reason;
        Refresh();
        if (DateTime.UtcNow - _lastBalloon > TimeSpan.FromSeconds(10)) Notify(_lastError, error: true);
    }, null);

    private void Notify(string text, bool error = false)
    {
        _lastBalloon = DateTime.UtcNow;
        _icon.ShowBalloonTip(5000, "Seyf", text, error ? ToolTipIcon.Warning : ToolTipIcon.Info);
    }

    private void Refresh()
    {
        var st = _s.State;
        _status.Text = (_busy ? "Working… " : "") + st switch
        {
            SessionState.SignedOut => "Signed out",
            SessionState.NeedsKeys => $"Signed in as {_s.Email}; this PC is not set up",
            SessionState.Locked => $"{_s.Email}: locked",
            SessionState.Mounted => $"{_s.Email}: on {_s.Drive}",
            _ => "",
        } + (_lastError is null ? "" : " — last error: " + Truncate(_lastError, 80));
        _icon.Text = Truncate("Seyf: " + st, 63);
        var idle = !_busy;
        _signIn.Visible = st == SessionState.SignedOut;
        _signIn.Enabled = idle;
        _setup.Visible = st == SessionState.NeedsKeys;
        _setup.Enabled = idle;
        _unlock.Visible = st == SessionState.Locked;
        _unlock.Enabled = idle;
        _openDrive.Visible = _lock.Visible = st == SessionState.Mounted;
        _lock.Enabled = idle;
        _signOut.Enabled = idle && st != SessionState.SignedOut;
    }

    private static string Truncate(string s, int n) => s.Length <= n ? s : s[..(n - 1)] + "…";

    private void Exit()
    {
        _exitWait.Unregister(null);
        _idle.Stop();
        SystemEvents.SessionSwitch -= OnSessionSwitch;
        _s.Dispose();
        _icon.Visible = false;
        _icon.Dispose();
        ExitThread();
    }
}

/// <summary>A one-field input box. Secret fields are masked and the text box is cleared after reading.</summary>
internal static class Prompt
{
    public static string? Ask(string title, string label, bool secret)
    {
        using var f = new Form
        {
            Text = title, FormBorderStyle = FormBorderStyle.FixedDialog, StartPosition = FormStartPosition.CenterScreen,
            MinimizeBox = false, MaximizeBox = false, ClientSize = new Size(440, 130), TopMost = true, ShowInTaskbar = true,
        };
        var l = new Label { Text = label, Left = 12, Top = 12, Width = 416, Height = 36 };
        var t = new TextBox { Left = 12, Top = 52, Width = 416, UseSystemPasswordChar = secret };
        var ok = new Button { Text = "OK", Left = 272, Top = 90, Width = 75, DialogResult = DialogResult.OK };
        var cancel = new Button { Text = "Cancel", Left = 353, Top = 90, Width = 75, DialogResult = DialogResult.Cancel };
        f.Controls.AddRange([l, t, ok, cancel]);
        f.AcceptButton = ok;
        f.CancelButton = cancel;
        var result = f.ShowDialog() == DialogResult.OK ? t.Text : null;
        t.Clear();
        return string.IsNullOrWhiteSpace(result) ? null : result;
    }
}
