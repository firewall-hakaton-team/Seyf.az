using Avalonia.Data.Converters;
using Avalonia.Media;
using Seyf.Windows.ViewModels;

namespace Seyf.Windows.Views;

/// <summary>Small converters used by the views.</summary>
public static class Conv
{
    /// <summary>true → "Working…", false → the parameter.</summary>
    public static readonly IValueConverter BusyText = new FuncValueConverter<bool, string?, string>((busy, label) => busy ? "Working…" : label ?? "");

    /// <summary>ItemKind → icon geometry from App.axaml.</summary>
    public static readonly IValueConverter KindIcon = new FuncValueConverter<ItemKind, Geometry?>(k => Res(k switch
    {
        ItemKind.Folder => "I.Folder",
        ItemKind.Document => "I.Doc",
        ItemKind.Image => "I.Image",
        ItemKind.Sheet => "I.Sheet",
        ItemKind.Archive => "I.Archive",
        ItemKind.Unreadable => "I.Warning",
        _ => "I.File",
    }) as Geometry);

    /// <summary>ItemKind → icon colour.</summary>
    public static readonly IValueConverter KindBrush = new FuncValueConverter<ItemKind, IBrush?>(k => k switch
    {
        ItemKind.Folder => new SolidColorBrush(Color.Parse("#0F766E")),
        ItemKind.Document => new SolidColorBrush(Color.Parse("#2563EB")),
        ItemKind.Image => new SolidColorBrush(Color.Parse("#9333EA")),
        ItemKind.Sheet => new SolidColorBrush(Color.Parse("#16A34A")),
        ItemKind.Archive => new SolidColorBrush(Color.Parse("#B45309")),
        ItemKind.Unreadable => new SolidColorBrush(Color.Parse("#B91C1C")),
        _ => new SolidColorBrush(Color.Parse("#64748B")),
    });

    /// <summary>A negative progress means "unknown": show an indeterminate bar.</summary>
    public static readonly IValueConverter Indeterminate = new FuncValueConverter<double, bool>(p => p < 0);

    /// <summary>0..1 → a width out of the parameter (pixels).</summary>
    public static readonly IValueConverter FractionWidth = new FuncValueConverter<double, string?, double>((f, total) => Math.Max(0, f) * double.Parse(total ?? "200", System.Globalization.CultureInfo.InvariantCulture));

    private static object? Res(string key) =>
        Avalonia.Application.Current!.TryGetResource(key, null, out var v) ? v : null;
}
