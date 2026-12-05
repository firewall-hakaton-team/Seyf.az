using Avalonia.Data.Converters;
using Avalonia.Media;
using Seyf.Windows.ViewModels;

namespace Seyf.Windows.Views;

/// <summary>Small converters used by the views.</summary>
public static class Conv
{
    /// <summary>true → "Working…", false → the parameter.</summary>
    public static readonly IValueConverter BusyText = new FuncValueConverter<bool, string?, string>((busy, label) => busy ? "WORKING…" : label ?? "");

    /// <summary>ItemKind → icon geometry from App.axaml.</summary>
    public static readonly IValueConverter KindIcon = new FuncValueConverter<ItemKind, Geometry?>(k => Lookup(k switch
    {
        ItemKind.Folder => "I.Folder",
        ItemKind.Document => "I.Doc",
        ItemKind.Image => "I.Image",
        ItemKind.Sheet => "I.Sheet",
        ItemKind.Archive => "I.Archive",
        ItemKind.Unreadable => "I.Warning",
        _ => "I.File",
    }) as Geometry);

    /// <summary>ItemKind → icon colour: lime folders, muted files, warn for unreadable (as in the web file table).</summary>
    public static readonly IValueConverter KindBrush = new FuncValueConverter<ItemKind, IBrush?>(k => Lookup(k switch
    {
        ItemKind.Folder => "Accent",
        ItemKind.Unreadable => "Warn",
        _ => "Muted",
    }) as IBrush);

    /// <summary>Transfer state → badge class colour.</summary>
    public static readonly IValueConverter StateBrush = new FuncValueConverter<string?, IBrush?>(s => Lookup(s switch
    {
        "Failed" => "Danger",
        "Cancelled" => "Muted2",
        "Uploaded" or "Saved" => "Accent",
        _ => "Ink2",
    }) as IBrush);

    /// <summary>Resource key ("I.Lock") → geometry.</summary>
    public static readonly IValueConverter Res = new FuncValueConverter<string?, Geometry?>(k => k is null ? null : Lookup(k) as Geometry);

    /// <summary>Button labels are uppercase, like the web app's.</summary>
    public static readonly IValueConverter Upper = new FuncValueConverter<string?, string>(s => (s ?? "").ToUpper(System.Globalization.CultureInfo.CurrentCulture));

    /// <summary>Sort direction → chevron.</summary>
    public static readonly IValueConverter SortIcon = new FuncValueConverter<bool, Geometry?>(desc => Lookup(desc ? "I.ChevronDown" : "I.ChevronUp") as Geometry);

    /// <summary>A negative progress means "unknown": show an indeterminate bar.</summary>
    public static readonly IValueConverter Indeterminate = new FuncValueConverter<double, bool>(p => p < 0);

    /// <summary>0..1 → a width out of the parameter (pixels).</summary>
    public static readonly IValueConverter FractionWidth = new FuncValueConverter<double, string?, double>((f, total) => Math.Max(0, f) * double.Parse(total ?? "200", System.Globalization.CultureInfo.InvariantCulture));

    private static object? Lookup(string key) =>
        Avalonia.Application.Current!.TryGetResource(key, null, out var v) ? v : null;
}
