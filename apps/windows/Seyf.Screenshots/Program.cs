using Avalonia;
using Avalonia.Headless;
using Avalonia.Threading;
using Avalonia.VisualTree;
using Seyf.Core.Crypto;
using Seyf.Windows;
using Seyf.Windows.Platform;
using Seyf.Windows.Services;
using Seyf.Windows.ViewModels;
using Seyf.Windows.Views;

// dotnet run --project apps/windows/Seyf.Screenshots -- <output dir>
var outDir = args.Length > 0 ? args[0] : "screenshots";
Directory.CreateDirectory(outDir);
Sodium.Init();
AppBuilder.Configure<App>().UseSkia().UseHeadless(new AvaloniaHeadlessPlatformOptions { UseHeadlessDrawing = false }).WithSeyfFont().SetupWithoutStarting();

var backend = new DemoBackend();
await Run(backend.SeedAsync());
var vault = Path.Combine(Path.GetTempPath(), "seyf-shots-" + Guid.NewGuid().ToString("N")[..8], "keys.bin");
var session = new Session(new AppConfig(), new DemoPlatform(), backend, vault);
var shell = new ShellViewModel(session);
var w = new MainWindow { DataContext = shell, Width = 1180, Height = 760 };
w.Show();
var n = 0;

void Shot(string name)
{
    for (var i = 0; i < 20; i++)
    {
        Dispatcher.UIThread.RunJobs();
        AvaloniaHeadlessPlatform.ForceRenderTimerTick();
        Thread.Sleep(15);
    }
    w.CaptureRenderedFrame()!.Save(Path.Combine(outDir, $"{++n:00}-{name}.png"));
    Console.WriteLine($"{n:00}-{name}.png");
}

Task Run(Task t)
{
    while (!t.IsCompleted)
    {
        Dispatcher.UIThread.RunJobs();
        Thread.Sleep(10);
    }
    return t;
}

// 1. Sign in, then the "continue in your browser" state.
Shot("sign-in");
var signIn = (SignInViewModel)shell.Page!;
var pending = signIn.SignInCommand.ExecuteAsync(null);
Shot("sign-in-waiting");
await Run(pending);
await Run(Task.Delay(100));

// 2. Set up this PC: recovery code, key file, fingerprint.
var setup = (SetupViewModel)shell.Page!;
setup.UseDemoCodeCommand.Execute(null);
Shot("setup-recovery-code");
setup.Tab = 1;
setup.UseDemoKeyFileCommand.Execute(null);
Shot("setup-key-file");
setup.Tab = 0;
setup.UseDemoCodeCommand.Execute(null);
await Run(setup.ContinueCommand.ExecuteAsync(null));
Shot("setup-fingerprint");
await Run(setup.ConfirmMatchCommand.ExecuteAsync(null));

// 3. The drive.
await Run(Task.Delay(300));
var drive = (DriveViewModel)shell.Page!;
await Run(Task.Delay(300));
Shot("drive-my-files");
await Run(drive.OpenCommand.ExecuteAsync(drive.Items.First(i => i.Name == "Projects")));
var files = w.GetVisualDescendants().OfType<Avalonia.Controls.ListBox>().First(l => l.Name == "Files");
files.SelectedItems!.Add(drive.Items.First(i => !i.IsDir));
files.SelectedItems!.Add(drive.Items.Last());
Shot("drive-folder-selected");
await Run(drive.GoToCommand.ExecuteAsync(drive.Crumbs[0]));
var ask = drive.NewFolderCommand.ExecuteAsync(null);
Shot("dialog-new-folder");
shell.Dialog!.CancelCommand.Execute(null);
await Run(ask);
var del = drive.DeleteCommand.ExecuteAsync(drive.Items.First(i => i.Name == "Notes.md"));
Shot("dialog-delete");
shell.Dialog!.CancelCommand.Execute(null);
await Run(del);

// Uploads: two local files through the same path as drag-and-drop, shown in the Transfers card.
var tmp = Path.Combine(Path.GetTempPath(), "seyf-shots-up-" + Guid.NewGuid().ToString("N")[..8]);
Directory.CreateDirectory(tmp);
var a = Path.Combine(tmp, "Board minutes.pdf");
var b = Path.Combine(tmp, "Site photos.zip");
File.WriteAllBytes(a, new byte[300_000]);
File.WriteAllBytes(b, new byte[2_400_000]);
await Run(drive.UploadPaths([a, b]));
shell.Notice = null;
Shot("drive-uploaded");
Directory.Delete(tmp, true);
drive.ClearFinishedCommand.Execute(null);

await Run(drive.OpenCommand.ExecuteAsync(drive.Items.First(i => i.Name == "Broken")));
var broken = drive.Items.Single();
var h = session.Volume!.Open(broken.Node);
try { await Run(session.Volume.ReadAsync(h, 0, new byte[64])); }
catch (Exception e) { shell.Notify(ShellViewModel.Describe(e), error: true); }
await Run(session.Volume.CloseAsync(h));
Shot("drive-tampered-file");
shell.Notice = null;
await Run(drive.GoToCommand.ExecuteAsync(drive.Crumbs[0]));
await Run(drive.OpenCommand.ExecuteAsync(drive.Items.First(i => i.Name == "Design")));
drive.Filter = "nothing-like-this";
Shot("drive-no-matches");
drive.Filter = "";
await Run(drive.GoToCommand.ExecuteAsync(drive.Crumbs[0]));

// Drop zone: an empty folder, then the drag-over state (as while files are dragged over the list).
await Run(session.Volume!.CloseAsync(await session.Volume.CreateAsync("\\Inbox scans", isDir: true)));
await Run(drive.RefreshCommand.ExecuteAsync(null));
await Run(drive.OpenCommand.ExecuteAsync(drive.Items.First(i => i.Name == "Inbox scans")));
shell.Notice = null;
Shot("drive-empty-drop-zone");
var hint = w.GetVisualDescendants().OfType<Avalonia.Controls.Border>().First(b => b.Name == "DropHint");
var chip = w.GetVisualDescendants().OfType<Avalonia.Controls.Border>().First(b => b.Name == "DropChip");
await Run(drive.GoToCommand.ExecuteAsync(drive.Crumbs[0]));
(hint.IsVisible, hint.Opacity) = (true, 1);
chip.Classes.Set("over", true);
Shot("drive-drag-over");
(hint.IsVisible, hint.Opacity) = (false, 0);
chip.Classes.Set("over", false);

shell.OpenSettingsCommand.Execute(null);
Shot("settings");
shell.Settings!.CloseCommand.Execute(null);

// 4. Locked.
await Run(drive.LockCommand.ExecuteAsync(null));
await Run(Task.Delay(200));
Shot("locked");

Directory.Delete(Path.GetDirectoryName(vault)!, true);
