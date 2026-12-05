using Avalonia;
using Avalonia.Controls;
using Avalonia.Controls.Shapes;
using Avalonia.Media;

namespace Seyf.Windows.Views;

/// <summary>A stroke icon drawn on a 24x24 grid (geometry from App.axaml, "I.*"), coloured by the inherited Foreground.</summary>
public sealed class Icon : Viewbox
{
    public static readonly StyledProperty<Geometry?> DataProperty = AvaloniaProperty.Register<Icon, Geometry?>(nameof(Data));
    public static readonly StyledProperty<IBrush?> ForegroundProperty = Avalonia.Controls.Documents.TextElement.ForegroundProperty.AddOwner<Icon>();
    public static readonly StyledProperty<double> ThicknessProperty = AvaloniaProperty.Register<Icon, double>(nameof(Thickness), 1.8);

    private readonly Avalonia.Controls.Shapes.Path _path = new() { StrokeLineCap = PenLineCap.Round, StrokeJoin = PenLineJoin.Round };

    public Icon()
    {
        Width = Height = 18;
        Stretch = Stretch.Uniform;
        Child = new Canvas { Width = 24, Height = 24, Children = { _path } };
    }

    public Geometry? Data { get => GetValue(DataProperty); set => SetValue(DataProperty, value); }
    public IBrush? Foreground { get => GetValue(ForegroundProperty); set => SetValue(ForegroundProperty, value); }
    public double Thickness { get => GetValue(ThicknessProperty); set => SetValue(ThicknessProperty, value); }

    protected override void OnPropertyChanged(AvaloniaPropertyChangedEventArgs change)
    {
        base.OnPropertyChanged(change);
        if (change.Property == DataProperty) _path.Data = Data;
        else if (change.Property == ForegroundProperty) _path.Stroke = Foreground;
        else if (change.Property == ThicknessProperty) _path.StrokeThickness = Thickness;
    }

    protected override void OnAttachedToVisualTree(VisualTreeAttachmentEventArgs e)
    {
        base.OnAttachedToVisualTree(e);
        _path.Stroke = Foreground;
        _path.StrokeThickness = Thickness;
        _path.Data = Data;
    }
}
