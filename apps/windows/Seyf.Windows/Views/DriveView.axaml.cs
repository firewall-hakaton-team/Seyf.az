using Avalonia.Controls;
using Avalonia.Input;
using Avalonia.Interactivity;
using Avalonia.Platform.Storage;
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
            if (e.Source is Control { DataContext: FileItem item } && DataContext is DriveViewModel vm) vm.OpenCommand.Execute(item);
        };
        files.KeyDown += OnFilesKey;

        var zone = this.FindControl<Grid>("DropZone")!;
        var hint = this.FindControl<Border>("DropHint")!;
        zone.AddHandler(DragDrop.DragOverEvent, (_, e) =>
        {
            e.DragEffects = e.DataTransfer.Contains(DataFormat.File) ? DragDropEffects.Copy : DragDropEffects.None;
            hint.IsVisible = e.DragEffects != DragDropEffects.None;
        });
        zone.AddHandler(DragDrop.DragLeaveEvent, (_, _) => hint.IsVisible = false);
        zone.AddHandler(DragDrop.DropEvent, async (_, e) =>
        {
            hint.IsVisible = false;
            var paths = e.DataTransfer.TryGetFiles()?.Select(f => f.TryGetLocalPath()).OfType<string>().ToList() ?? [];
            if (paths.Count > 0 && DataContext is DriveViewModel vm) await vm.UploadPaths(paths);
        });
    }

    private void OnFilesKey(object? sender, KeyEventArgs e)
    {
        if (DataContext is not DriveViewModel vm) return;
        switch (e.Key)
        {
            case Key.Delete:
                vm.DeleteCommand.Execute(null);
                break;
            case Key.F2:
                vm.RenameCommand.Execute(null);
                break;
            case Key.Enter when vm.Selected.Count == 1:
                vm.OpenCommand.Execute(vm.Selected[0]);
                break;
            case Key.Back:
                vm.GoUpCommand.Execute(null);
                break;
            case Key.F5:
                vm.RefreshCommand.Execute(null);
                break;
            default:
                return;
        }
        e.Handled = true;
    }
}
