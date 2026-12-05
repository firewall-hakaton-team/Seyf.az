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
    }

    protected override void OnDataContextChanged(EventArgs e)
    {
        base.OnDataContextChanged(e);
        if (DataContext is ShellViewModel s)
        {
            s.Storage = StorageProvider;
            s.PropertyChanged += (_, a) =>
            {
                if (a.PropertyName == nameof(ShellViewModel.Dialog) && s.Dialog?.HasInput == true)
                    Avalonia.Threading.Dispatcher.UIThread.Post(() =>
                    {
                        var box = this.FindControl<TextBox>("DialogInput");
                        box?.Focus();
                        box?.SelectAll();
                    });
            };
        }
    }
}
