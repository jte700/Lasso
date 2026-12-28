using System;
using System.Collections.Generic;
using System.Linq;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Shapes;
using Lasso.Windows.Core;

namespace Lasso.Windows.Ui;

/// <summary>A folder's highlight colour: the ready ones, or any colour from a field with its hue below.</summary>
internal sealed class ColorPalette : StackPanel
{
    private const double FieldHeight = 96;
    private readonly WrapPanel swatches = new(), shades = new() { Margin = new(0, 8, 0, 0) };
    private readonly Canvas field = new() { Height = FieldHeight, ClipToBounds = true, Cursor = Cursors.Cross }, slider = new() { Height = 14, Margin = new(0, 8, 0, 0), Cursor = Cursors.SizeWE };
    private readonly Border hueFill = new() { CornerRadius = new(6), Height = FieldHeight };
    private readonly Ellipse spot = Knob(14), stop = Knob(16);
    private readonly StackPanel custom = new() { Margin = new(0, 10, 0, 0), Visibility = Visibility.Collapsed };
    private readonly TextBlock grade = Theme.Text("", 11, Theme.Secondary);
    private readonly Action<FolderColor> picked;
    private FolderColor color;
    private double hue, saturation, brightness;

    internal ColorPalette(FolderColor color, Action<FolderColor> picked)
    {
        (this.color, this.picked) = (color, picked);
        (hue, saturation, brightness) = color.Hsb;
        Border Layer(Brush brush) => new() { CornerRadius = new(6), Height = FieldHeight, Background = brush, IsHitTestVisible = false };
        Border white = Layer(new LinearGradientBrush(Colors.White, Color.FromArgb(0, 255, 255, 255), 0)), black = Layer(new LinearGradientBrush(Color.FromArgb(0, 0, 0, 0), Colors.Black, 90));
        var rainbow = new Border { Height = 10, CornerRadius = new(5), Background = new LinearGradientBrush(new(Enumerable.Range(0, 7).Select(i => new GradientStop(FolderColor.FromHsb(i % 6 / 6.0, 1, 1).Wpf(), i / 6.0))), 0) };
        Canvas.SetTop(rainbow, 2);
        foreach (var layer in new UIElement[] { hueFill, white, black, spot }) field.Children.Add(layer);
        slider.Children.Add(rainbow);
        slider.Children.Add(stop);
        field.Background = slider.Background = Brushes.Transparent;
        field.SizeChanged += (_, _) => { hueFill.Width = white.Width = black.Width = field.ActualWidth; Place(); };
        slider.SizeChanged += (_, _) => { rainbow.Width = slider.ActualWidth; Place(); };
        Drag(field, at => (saturation, brightness) = (Unit(at.X / field.ActualWidth), 1 - Unit(at.Y / FieldHeight)));
        Drag(slider, at => hue = Math.Min(0.9999, Unit(at.X / slider.ActualWidth)));
        custom.Children.Add(field);
        custom.Children.Add(slider);
        custom.Children.Add(shades);
        custom.Children.Add(grade);
        grade.Margin = new(0, 6, 0, 0);
        Children.Add(swatches);
        Children.Add(custom);
        Draw();
    }

    internal bool IsDragging { get; private set; }

    private static double Unit(double value) => double.IsNaN(value) ? 0 : Math.Clamp(value, 0, 1);
    private static Ellipse Knob(double size) => new() { Width = size, Height = size, Stroke = Brushes.White, StrokeThickness = 2.5, IsHitTestVisible = false, Effect = new System.Windows.Media.Effects.DropShadowEffect { BlurRadius = 3, ShadowDepth = 0, Opacity = 0.5 } };

    private void Drag(Canvas area, Action<Point> move)
    {
        void Move(MouseEventArgs e) { move(e.GetPosition(area)); color = FolderColor.FromHsb(hue, saturation, brightness); Place(); }
        area.MouseLeftButtonDown += (_, e) => { e.Handled = IsDragging = true; area.CaptureMouse(); Move(e); };
        area.MouseMove += (_, e) => { if (IsDragging && area.IsMouseCaptured) Move(e); };
        area.MouseLeftButtonUp += (_, e) => { e.Handled = true; area.ReleaseMouseCapture(); };
        area.LostMouseCapture += (_, _) => { if (!IsDragging) return; IsDragging = false; picked(color); Draw(); };
    }

    private void Choose(FolderColor chosen)
    {
        color = chosen;
        (hue, saturation, brightness) = chosen.Hsb;
        picked(chosen);
        Draw();
    }

    private void Place()
    {
        hueFill.Background = Theme.Solid(FolderColor.FromHsb(hue, 1, 1).Wpf());
        spot.Fill = Theme.Solid(color.Wpf());
        stop.Fill = hueFill.Background;
        Canvas.SetLeft(spot, saturation * field.ActualWidth - 7);
        Canvas.SetTop(spot, (1 - brightness) * FieldHeight - 7);
        Canvas.SetLeft(stop, hue * Math.Max(0, slider.ActualWidth - 16));
        Canvas.SetTop(stop, -1);
        var contrast = color.Contrast(color.TakesDarkText ? new(0, 0, 0) : new(255, 255, 255));
        grade.Text = $"{color.Hex}  ·  {(contrast >= 7 ? "AAA" : contrast >= 4.5 ? "AA" : contrast >= 3 ? "AA large text" : "Low contrast")} with {(color.TakesDarkText ? "black" : "white")} text";
    }

    private void Draw()
    {
        swatches.Children.Clear();
        shades.Children.Clear();
        IEnumerable<FolderColor> ready = FolderColor.Presets.Select(preset => preset.Color);
        if (FolderColor.Parse(HostSettings.Current.LastCustomColor) is { } last) ready = ready.Append(last);
        if (!ready.Contains(color)) ready = ready.Append(color);
        foreach (var choice in ready.Distinct()) swatches.Children.Add(Swatch(choice, 18, choice == color, () => Choose(choice)));
        var more = Theme.Clickable(Theme.Icon("\uE790", 13, Theme.Secondary), () => { custom.Visibility = custom.Visibility == Visibility.Visible ? Visibility.Collapsed : Visibility.Visible; }, "More colours", focusable: true);
        more.Padding = new(5);
        swatches.Children.Add(more);
        foreach (var (s, b) in FolderColor.Shades) { var shade = FolderColor.FromHsb(hue, s, b); shades.Children.Add(Swatch(shade, 16, shade == color, () => Choose(shade))); }
        Place();
    }

    internal static Border Swatch(FolderColor color, double size, bool chosen, Action choose)
    {
        var swatch = Theme.Clickable(new Ellipse { Width = size, Height = size, Fill = Theme.Solid(color.Wpf()) }, choose, color.Title, focusable: true);
        swatch.Padding = new(2);
        swatch.Margin = new(0, 0, 3, 0);
        swatch.CornerRadius = new(size);
        swatch.BorderThickness = new(1.5);
        swatch.BorderBrush = chosen ? Theme.Label : Brushes.Transparent;
        if (chosen) System.Windows.Automation.AutomationProperties.SetItemStatus(swatch, "Selected");
        return swatch;
    }

    /// <summary>Keeps a folder's colour, remembering one that is not among the ready ones.</summary>
    internal static void Keep(string? projectId, FolderColor color) => HostSettings.Current.Update(settings =>
    {
        if (projectId == null) settings.DefaultFolderColor = color.Hex; else settings.FolderColors[projectId] = color.Hex;
        if (FolderColor.Presets.All(preset => preset.Color != color)) settings.LastCustomColor = color.Hex;
    });
}
