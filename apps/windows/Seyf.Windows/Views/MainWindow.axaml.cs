using Avalonia.Controls;
using Avalonia.Input;
using Seyf.Windows.ViewModels;

namespace Seyf.Windows.Views;

public partial class MainWindow : Window
{
    public MainWindow()
    {
        InitializeComponent();
        // Any use of the window counts as activity for the idle auto-lock.
        AddHandler(PointerMovedEvent, (_, _) => (DataContext as ShellViewModel)?.Session.Touch(), handledEventsToo: true);
        AddHandler(KeyDownEvent, (_, _) => (DataContext as ShellViewModel)?.Session.Touch(), handledEventsToo: true);
        // prefers-reduced-motion: Windows "Show animations" off means no transitions anywhere in the app.
        Classes.Set("reduced", Platform.Motion.Reduced);
    }

    protected override void OnDataContextChanged(EventArgs e)
    {
        base.OnDataContextChanged(e);
        if (DataContext is ShellViewModel s)
        {
            s.Storage = StorageProvider;
            s.PropertyChanged += (_, a) =>
            {
                // A dialog takes the keyboard: Enter confirms, Esc cancels, and keys never reach the file list behind it.
                if (a.PropertyName == nameof(ShellViewModel.Dialog) && s.Dialog is { } d)
                    Avalonia.Threading.Dispatcher.UIThread.Post(() =>
                    {
                        if (d.HasInput)
                        {
                            var box = this.FindControl<TextBox>("DialogInput");
                            box?.Focus();
                            if (box is not null)
                            {
                                // Select the name without its extension, like Explorer's rename.
                                var ext = Path.GetExtension(box.Text ?? "");
                                box.SelectionStart = 0;
                                box.SelectionEnd = (box.Text?.Length ?? 0) - (ext.Length > 0 && ext.Length < (box.Text?.Length ?? 0) ? ext.Length : 0);
                            }
                        }
                        else
                        {
                            this.FindControl<Button>("DialogConfirm")?.Focus();
                        }
                    });
            };
        }
    }
}
