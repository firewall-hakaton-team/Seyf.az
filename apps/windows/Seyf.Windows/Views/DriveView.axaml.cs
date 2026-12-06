using Avalonia.Controls;
using Avalonia.Input;
using Avalonia.Platform.Storage;
using Avalonia.VisualTree;
using Seyf.Windows.ViewModels;

namespace Seyf.Windows.Views;

public partial class DriveView : UserControl
{
    public DriveView()
    {
        InitializeComponent();
        var files = this.FindControl<ListBox>("Files")!;
        files.DoubleTapped += (_, e) =>
        {
            // Double-clicking a row's own buttons (delete, rename, download) is not "open".
            if (e.Source is Control c && c.FindAncestorOfType<Button>(includeSelf: true) is not null) return;
            if (e.Source is Control { DataContext: FileItem item } && DataContext is DriveViewModel vm && !DialogOpen) Run(vm.OpenCommand, item);
        };
        files.KeyDown += OnFilesKey;

        var zone = this.FindControl<Border>("DropZone")!;
        var hint = this.FindControl<Border>("DropHint")!;
        var chip = this.FindControl<Border>("DropChip")!;
        void Show(bool on)
        {
            if (on == hint.IsVisible) return;
            if (on)
            {
                hint.IsVisible = true;
                // next frame, so the opacity and lift transitions start from the resting state
                Avalonia.Threading.Dispatcher.UIThread.Post(() =>
                {
                    if (!hint.IsVisible) return;
                    hint.Opacity = 1;
                    chip.Classes.Set("over", true);
                }, Avalonia.Threading.DispatcherPriority.Render);
            }
            else
            {
                hint.Opacity = 0;
                chip.Classes.Set("over", false);
                hint.IsVisible = false;
            }
        }
        zone.AddHandler(DragDrop.DragOverEvent, (_, e) =>
        {
            e.DragEffects = e.DataTransfer.Contains(DataFormat.File) ? DragDropEffects.Copy : DragDropEffects.None;
            Show(e.DragEffects != DragDropEffects.None);
        });
        zone.AddHandler(DragDrop.DragLeaveEvent, (_, _) => Show(false));
        zone.AddHandler(DragDrop.DropEvent, async (_, e) =>
        {
            Show(false);
            var paths = e.DataTransfer.TryGetFiles()?.Select(f => f.TryGetLocalPath()).OfType<string>().ToList() ?? [];
            if (paths.Count > 0 && DataContext is DriveViewModel vm) await vm.UploadPaths(paths);
        });
    }

    // Shortcuts (F5, Ctrl+U, ...) listen on the window, not this view: with focus in the sidebar, on a button or nowhere,
    // key presses never reach the view, and F5 did nothing.
    private TopLevel? _top;

    protected override void OnAttachedToVisualTree(Avalonia.VisualTreeAttachmentEventArgs e)
    {
        base.OnAttachedToVisualTree(e);
        _top = TopLevel.GetTopLevel(this);
        _top?.AddHandler(KeyDownEvent, OnViewKey);
    }

    protected override void OnDetachedFromVisualTree(Avalonia.VisualTreeAttachmentEventArgs e)
    {
        _top?.RemoveHandler(KeyDownEvent, OnViewKey);
        _top = null;
        base.OnDetachedFromVisualTree(e);
    }

    /// <summary>A command run from a key, only when it isn't already running and no dialog is open.</summary>
    private static bool Run(System.Windows.Input.ICommand c, object? arg = null)
    {
        if (!c.CanExecute(arg)) return false;
        c.Execute(arg);
        return true;
    }

    private bool DialogOpen => TopLevel.GetTopLevel(this)?.DataContext is ShellViewModel { Dialog: not null } or ShellViewModel { Settings: not null };

    private void OnFilesKey(object? sender, KeyEventArgs e)
    {
        if (DataContext is not DriveViewModel vm || DialogOpen) return;
        var handled = e.Key switch
        {
            Key.Delete when vm.HasSelection => Run(vm.DeleteCommand),
            Key.F2 when vm.SingleSelection => Run(vm.RenameCommand),
            Key.Enter when vm.SingleSelection => Run(vm.OpenCommand, vm.Selected[0]),
            Key.Back => Run(vm.GoUpCommand),
            _ => false,
        };
        e.Handled = handled;
    }

    private void OnViewKey(object? sender, KeyEventArgs e)
    {
        if (DataContext is not DriveViewModel vm || DialogOpen || e.Handled) return;
        var ctrl = e.KeyModifiers.HasFlag(KeyModifiers.Control);
        var shift = e.KeyModifiers.HasFlag(KeyModifiers.Shift);
        switch (e.Key)
        {
            case Key.F5:
                e.Handled = Run(vm.RefreshCommand);
                break;
            case Key.U when ctrl:
                e.Handled = Run(vm.UploadCommand);
                break;
            case Key.N when ctrl && shift:
                e.Handled = Run(vm.NewFolderCommand);
                break;
            case Key.F when ctrl:
                this.FindControl<TextBox>("FilterBox")?.Focus();
                e.Handled = true;
                break;
            case Key.Left when e.KeyModifiers.HasFlag(KeyModifiers.Alt):
                e.Handled = Run(vm.GoUpCommand);
                break;
            case Key.Escape when vm.HasSelection || vm.IsFiltering:
                if (vm.HasSelection) vm.ClearSelectionCommand.Execute(null);
                else vm.ClearFilterCommand.Execute(null);
                e.Handled = true;
                break;
        }
    }
}
