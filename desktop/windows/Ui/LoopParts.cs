using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Shapes;
using Lasso.Windows.Core;

namespace Lasso.Windows.Ui;

/// <summary>Rows of any height, built only while they are in view and let go after.</summary>
internal sealed class LoopList : ItemsControl
{
    private readonly Func<object, UIElement> build;
    private double? place;

    /// <param name="build">What draws a row. A row that is already an element is shown as it is.</param>
    internal LoopList(Func<object, UIElement> build)
    {
        this.build = build;
        var scroll = new FrameworkElementFactory(typeof(ScrollViewer), "Scroll");
        scroll.SetValue(ScrollViewer.CanContentScrollProperty, true);
        scroll.SetValue(ScrollViewer.VerticalScrollBarVisibilityProperty, ScrollBarVisibility.Auto);
        scroll.SetValue(ScrollViewer.HorizontalScrollBarVisibilityProperty, ScrollBarVisibility.Disabled);
        scroll.SetValue(FocusableProperty, false);
        scroll.SetValue(PaddingProperty, new TemplateBindingExtension(PaddingProperty));
        scroll.AppendChild(new FrameworkElementFactory(typeof(ItemsPresenter)));
        Template = new ControlTemplate(typeof(ItemsControl)) { VisualTree = scroll };
        ItemsPanel = new ItemsPanelTemplate(new FrameworkElementFactory(typeof(VirtualizingStackPanel)));
        VirtualizingPanel.SetIsVirtualizing(this, true);
        VirtualizingPanel.SetScrollUnit(this, ScrollUnit.Pixel);
        VirtualizingPanel.SetVirtualizationMode(this, VirtualizationMode.Standard);
        Focusable = false;
    }

    internal ScrollViewer? Scroll => Template?.FindName("Scroll", this) as ScrollViewer;

    /// <summary>Shows other rows, staying at the same place in them.</summary>
    internal void Show(IList rows, bool fromTop = false)
    {
        var at = fromTop ? 0 : Scroll?.VerticalOffset ?? 0;
        ItemsSource = rows;
        place = at;
        LayoutUpdated -= Return;
        LayoutUpdated += Return;
    }

    private void Return(object? sender, EventArgs e)
    {
        LayoutUpdated -= Return;
        if (place is { } at) Scroll?.ScrollToVerticalOffset(at);
        place = null;
    }

    /// <summary>Draws one row again, where it is in view.</summary>
    internal void Redraw(object? item) { if (item != null && ItemContainerGenerator.ContainerFromItem(item) is Border row && !ReferenceEquals(row.Child, item)) row.Child = build(item); }

    internal void Reveal(object item)
    {
        if (ItemContainerGenerator.ContainerFromItem(item) is FrameworkElement row) { row.BringIntoView(); return; }
        ApplyTemplate();
        UpdateLayout();
        if (Descend<VirtualizingStackPanel>(this) is { } panel && Items.IndexOf(item) is >= 0 and var index) panel.BringIndexIntoViewPublic(index);
    }

    private static T? Descend<T>(DependencyObject from) where T : DependencyObject
    {
        for (var i = 0; i < VisualTreeHelper.GetChildrenCount(from); i++)
        {
            var child = VisualTreeHelper.GetChild(from, i);
            if (child is T found || (found = Descend<T>(child)!) != null) return found;
        }
        return null;
    }

    protected override bool IsItemItsOwnContainerOverride(object item) => false;
    protected override DependencyObject GetContainerForItemOverride() => new Border();
    protected override void PrepareContainerForItemOverride(DependencyObject element, object item)
    {
        if (element is not Border row) return;
        var shown = item as UIElement ?? build(item);
        if (VisualTreeHelper.GetParent(shown) is Border old && old != row) old.Child = null;
        row.Child = shown;
    }
    protected override void ClearContainerForItemOverride(DependencyObject element, object item) { if (element is Border row) row.Child = null; }
}

/// <summary>A dark menu with ticks, headings and submenus.</summary>
internal static class LoopMenu
{
    internal sealed record Item(string Title, Action? Action = null, bool Ticked = false, string? Glyph = null, Item[]? Inside = null, ImageSource? Icon = null, string? Keys = null, bool Heading = false, FolderColor? Swatch = null);
    internal static readonly Item Line = new("");

    private static Style? style;

    internal static ContextMenu Make(IEnumerable<Item> items)
    {
        var frame = new FrameworkElementFactory(typeof(Border));
        frame.SetValue(Border.BackgroundProperty, Theme.Solid(0xFF242421));
        frame.SetValue(Border.BorderBrushProperty, Theme.Solid(0x24F6F4EC));
        frame.SetValue(Border.BorderThicknessProperty, new Thickness(1));
        frame.SetValue(Border.CornerRadiusProperty, new CornerRadius(8));
        frame.SetValue(Border.PaddingProperty, new Thickness(4));
        var scroll = new FrameworkElementFactory(typeof(ScrollViewer));
        scroll.SetValue(ScrollViewer.VerticalScrollBarVisibilityProperty, ScrollBarVisibility.Auto);
        scroll.AppendChild(new FrameworkElementFactory(typeof(ItemsPresenter)));
        frame.AppendChild(scroll);
        var menu = new ContextMenu { Template = new(typeof(ContextMenu)) { VisualTree = frame }, FontFamily = Theme.Font, FontSize = 13, MaxHeight = 460, HasDropShadow = false };
        TextOptions.SetTextFormattingMode(menu, TextFormattingMode.Ideal);
        Fill(menu.Items, items);
        return menu;
    }

    /// <summary>Opens under what was pressed.</summary>
    internal static void Show(UIElement under, IEnumerable<Item> items, PlacementMode placement = PlacementMode.Bottom)
    {
        var menu = Make(items);
        (menu.PlacementTarget, menu.Placement, menu.VerticalOffset) = (under, placement, placement == PlacementMode.Bottom ? 4 : 0);
        menu.IsOpen = true;
    }

    private static void Fill(ItemCollection into, IEnumerable<Item> items)
    {
        foreach (var item in items)
        {
            if (ReferenceEquals(item, Line)) { into.Add(new Border { Height = 1, Background = Theme.Solid(0x1AF6F4EC), Margin = new(6, 4, 6, 4), IsHitTestVisible = false, Focusable = false }); continue; }
            var row = new MenuItem { Style = style ??= RowStyle(), Header = Face(item), IsEnabled = item.Action != null || item.Inside != null };
            AutomationProperties.SetName(row, item.Title);
            if (item.Ticked) AutomationProperties.SetItemStatus(row, "Selected");
            if (item.Action is { } action) row.Click += (_, e) => { e.Handled = true; action(); };
            if (item.Inside != null) Fill(row.Items, item.Inside);
            into.Add(row);
        }
    }

    private static UIElement Face(Item item)
    {
        var row = new DockPanel { MinWidth = 168, LastChildFill = true };
        void Put(FrameworkElement part, Dock side) { DockPanel.SetDock(part, side); row.Children.Add(part); }
        if (item.Heading) return new Border { Child = Theme.Text(item.Title, 11.5, Theme.Solid(0x7AF6F4EC), FontWeights.SemiBold), Padding = new(2, 0, 0, 0) };
        var tick = Theme.Icon("\uE73E", 11, Theme.Solid(0xFFF6F4EC));
        tick.Width = 18;
        tick.Visibility = item.Ticked ? Visibility.Visible : Visibility.Hidden;
        Put(tick, Dock.Left);
        if (item.Swatch is { } swatch) Put(new Ellipse { Width = 11, Height = 11, Fill = Theme.Solid(swatch.Wpf()), Margin = new(0, 0, 8, 0) }, Dock.Left);
        if (item.Icon != null) Put(new Image { Source = item.Icon, Width = 16, Height = 16, Margin = new(0, 0, 8, 0) }, Dock.Left);
        else if (item.Glyph != null) { var glyph = Theme.Icon(item.Glyph, 13, Theme.Solid(0xA3F6F4EC)); glyph.Margin = new(0, 0, 8, 0); Put(glyph, Dock.Left); }
        if (item.Inside != null) Put(Theme.Icon("\uE76C", 9, Theme.Solid(0x7AF6F4EC)), Dock.Right);
        if (item.Keys != null) { var keys = Theme.Text(item.Keys, 12, Theme.Solid(0x7AF6F4EC)); keys.Margin = new(18, 0, 0, 0); Put(keys, Dock.Right); }
        row.Children.Add(Theme.Text(item.Title, 13, Theme.Solid(0xFFF6F4EC)));
        return row;
    }

    private static Style RowStyle()
    {
        var body = new FrameworkElementFactory(typeof(Grid));
        var back = new FrameworkElementFactory(typeof(Border), "Back");
        back.SetValue(Border.CornerRadiusProperty, new CornerRadius(5));
        back.SetValue(Border.BackgroundProperty, Brushes.Transparent);
        back.SetValue(Border.PaddingProperty, new Thickness(6, 5, 10, 6));
        var header = new FrameworkElementFactory(typeof(ContentPresenter));
        header.SetValue(ContentPresenter.ContentSourceProperty, "Header");
        back.AppendChild(header);
        body.AppendChild(back);
        var popup = new FrameworkElementFactory(typeof(Popup), "PART_Popup");
        popup.SetValue(Popup.PlacementProperty, PlacementMode.Right);
        popup.SetValue(Popup.AllowsTransparencyProperty, true);
        popup.SetValue(Popup.HorizontalOffsetProperty, 2.0);
        popup.SetBinding(Popup.IsOpenProperty, new System.Windows.Data.Binding("IsSubmenuOpen") { RelativeSource = System.Windows.Data.RelativeSource.TemplatedParent, Mode = System.Windows.Data.BindingMode.TwoWay });
        var inner = new FrameworkElementFactory(typeof(Border));
        inner.SetValue(Border.BackgroundProperty, Theme.Solid(0xFF242421));
        inner.SetValue(Border.BorderBrushProperty, Theme.Solid(0x24F6F4EC));
        inner.SetValue(Border.BorderThicknessProperty, new Thickness(1));
        inner.SetValue(Border.CornerRadiusProperty, new CornerRadius(8));
        inner.SetValue(Border.PaddingProperty, new Thickness(4));
        inner.AppendChild(new FrameworkElementFactory(typeof(ItemsPresenter)));
        popup.AppendChild(inner);
        body.AppendChild(popup);
        var template = new ControlTemplate(typeof(MenuItem)) { VisualTree = body };
        template.Triggers.Add(new Trigger { Property = MenuItem.IsHighlightedProperty, Value = true, Setters = { new Setter(Border.BackgroundProperty, Theme.Solid(0x1FF6F4EC), "Back") } });
        template.Triggers.Add(new Trigger { Property = UIElement.IsEnabledProperty, Value = false, Setters = { new Setter(UIElement.OpacityProperty, 0.55, "Back") } });
        return new(typeof(MenuItem)) { Setters = { new Setter(Control.TemplateProperty, template) } };
    }
}

/// <summary>The page a kind of file is drawn as: its letters on a coloured band, or a Google file's own sign. Mirrors LoopTypeIcon.</summary>
internal static class TypeIcon
{
    private static readonly (uint Color, string[] Kinds)[] Labelled =
    [
        (0xFFD93025, ["pdf"]), (0xFF188038, ["csv", "tsv"]), (0xFF8E8E93, ["txt", "rtf", "log"]), (0xFF46566B, ["md", "markdown"]), (0xFF8E44AD, ["json", "yaml", "yml", "xml", "toml"]),
        (0xFF5856D6, ["js", "mjs", "cjs", "jsx", "ts", "tsx", "py", "swift", "java", "kt", "c", "h", "cpp", "hpp", "cs", "go", "rs", "rb", "php", "sh", "sql", "css", "scss"]),
        (0xFFE8710A, ["step", "stp", "iges", "igs", "stl", "obj", "ply", "3mf", "usd", "usda", "usdc", "usdz", "f3d", "sldprt", "dxf", "dwg", "ifc"]),
        (0xFFD6336C, ["png", "jpg", "jpeg", "gif", "heic", "tif", "tiff", "webp", "bmp", "svg"]),
    ];
    private static readonly Dictionary<string, string> Short = new() { ["jpeg"] = "JPG", ["markdown"] = "MD", ["sldprt"] = "SLD", ["tiff"] = "TIF" };
    private static readonly Dictionary<string, (uint Color, string Sign)> Google = new() { ["gsheet"] = (0xFF0F9D58, "\uE80A"), ["gdoc"] = (0xFF4285F4, "\uE8A5"), ["gslides"] = (0xFFF4B400, "\uE786") };
    private static readonly Dictionary<string, ImageSource?> Drawn = [];

    internal static ImageSource? For(string extension)
    {
        extension = extension.ToLowerInvariant();
        if (Drawn.TryGetValue(extension, out var known)) return known;
        var google = Google.TryGetValue(extension, out var sign);
        var color = google ? sign.Color : Labelled.FirstOrDefault(group => group.Kinds.Contains(extension)).Color;
        if (color == 0) return Drawn[extension] = FileIcons.For("file." + extension);
        const double Side = 64;
        var drawing = new DrawingGroup();
        using (var context = drawing.Open())
        {
            context.DrawRectangle(Brushes.Transparent, null, new(0, 0, Side, Side));
            double left = Side * 0.12, right = Side * 0.88, top = Side * 0.03, bottom = Side * 0.97, fold = Side * 0.228;
            var page = Geometry.Parse(FormattableString.Invariant($"M{left + 4},{top} L{right - fold},{top} L{right},{top + fold} L{right},{bottom - 4} Q{right},{bottom} {right - 4},{bottom} L{left + 4},{bottom} Q{left},{bottom} {left},{bottom - 4} L{left},{top + 4} Q{left},{top} {left + 4},{top} Z"));
            var corner = Geometry.Parse(FormattableString.Invariant($"M{right - fold},{top} L{right - fold},{top + fold} L{right},{top + fold} Z"));
            Brush ink = Theme.Solid(color);
            context.DrawGeometry(google ? ink : Brushes.White, google ? null : new Pen(Theme.Solid(0x2E000000), 1.3), page);
            context.DrawGeometry(google ? Theme.Solid(0x4D000000) : Theme.Solid(0xFFDBDBDB), null, corner);
            FormattedText Words(string text, FontFamily font, double size) => new(text, CultureInfo.InvariantCulture, FlowDirection.LeftToRight, new(font, FontStyles.Normal, FontWeights.Black, FontStretches.Normal), size, Brushes.White, 1);
            if (google) { var words = Words(sign.Sign, Theme.Icons, 27); context.DrawText(words, new((Side - words.Width) / 2, Side * 0.38)); }
            else
            {
                var band = new Rect(left - Side * 0.04, bottom - Side * 0.94 * 0.54, right - left + Side * 0.08, Side * 0.94 * 0.4);
                context.DrawRoundedRectangle(ink, null, band, 3.2, 3.2);
                var text = Short.GetValueOrDefault(extension) ?? extension.ToUpperInvariant()[..Math.Min(5, extension.Length)];
                var size = band.Height * 0.72;
                var words = Words(text, Theme.Font, size);
                if (words.Width > band.Width - 4) words = Words(text, Theme.Font, size * (band.Width - 4) / words.Width);
                context.DrawText(words, new(band.X + (band.Width - words.Width) / 2, band.Y + (band.Height - words.Height) / 2));
            }
        }
        var image = new DrawingImage(drawing);
        image.Freeze();
        return Drawn[extension] = image;
    }

    internal static Image View(string extension, double size = 16)
    {
        var image = new Image { Source = For(extension), Width = size, Height = size, VerticalAlignment = VerticalAlignment.Center };
        RenderOptions.SetBitmapScalingMode(image, BitmapScalingMode.HighQuality);
        return image;
    }
}

/// <summary>Small pieces every page of The Loop is made of.</summary>
internal static class LoopParts
{
    internal static readonly Brush Busy = Theme.Solid(0xFFF5A623), Done = Theme.Solid(0xFF52D292), Reviewing = Theme.Solid(0xFF8EC5F4), Dim = Theme.Solid(0x73FFFFFF), Rest = Theme.Solid(0xE0FFFFFF), Quiet = Theme.Solid(0x85FFFFFF), Sidebar = Theme.Solid(0xFF1A1A18);

    /// <summary>A row with parts at its ends and one that takes what is left.</summary>
    internal static DockPanel Row(IEnumerable<FrameworkElement> left, FrameworkElement? middle = null, IEnumerable<FrameworkElement>? right = null, double gap = 8)
    {
        var row = new DockPanel { LastChildFill = middle != null };
        foreach (var part in left) { part.VerticalAlignment = VerticalAlignment.Center; part.Margin = new(part.Margin.Left, part.Margin.Top, part.Margin.Right + gap, part.Margin.Bottom); DockPanel.SetDock(part, Dock.Left); row.Children.Add(part); }
        foreach (var part in (right ?? []).Reverse()) { part.VerticalAlignment = VerticalAlignment.Center; part.Margin = new(part.Margin.Left + gap, part.Margin.Top, part.Margin.Right, part.Margin.Bottom); DockPanel.SetDock(part, Dock.Right); row.Children.Add(part); }
        if (middle != null) { middle.VerticalAlignment = VerticalAlignment.Center; row.Children.Add(middle); }
        return row;
    }

    internal static StackPanel Across(double gap, params UIElement?[] parts) => Stack(Orientation.Horizontal, gap, parts);
    internal static StackPanel Down(double gap, params UIElement?[] parts) => Stack(Orientation.Vertical, gap, parts);
    private static StackPanel Stack(Orientation way, double gap, UIElement?[] parts)
    {
        var stack = new StackPanel { Orientation = way };
        foreach (var part in parts)
        {
            if (part == null) continue;
            if (part is FrameworkElement element)
            {
                if (stack.Children.Count > 0) element.Margin = way == Orientation.Horizontal ? new(element.Margin.Left + gap, element.Margin.Top, element.Margin.Right, element.Margin.Bottom) : new(element.Margin.Left, element.Margin.Top + gap, element.Margin.Right, element.Margin.Bottom);
                if (way == Orientation.Horizontal) element.VerticalAlignment = VerticalAlignment.Center;
            }
            stack.Children.Add(part);
        }
        return stack;
    }

    internal static Border Tool(string glyph, Action action, string help, double size = 15, Brush? ink = null, bool on = false)
    {
        var button = LoopLook.Clickable(Theme.Icon(glyph, size, ink ?? LoopLook.Ink2), action, help, on);
        (button.Width, button.Height, button.CornerRadius) = (30, 28, new(7));
        return button;
    }

    /// <summary>A quiet pill that opens a menu.</summary>
    internal static Border MenuButton(string title, Func<IEnumerable<LoopMenu.Item>> items, string? help = null, bool on = false, string? glyph = null)
    {
        Border button = null!;
        var row = Across(6, glyph == null ? null : Theme.Icon(glyph, 12, on ? LoopLook.Sky : LoopLook.Ink2), LoopLook.Text(title, 12.5, on ? LoopLook.Sky : LoopLook.Ink, FontWeights.Medium), Theme.Icon("\uE70D", 8, LoopLook.Ink3));
        button = Pill(row, () => LoopMenu.Show(button, items()), help ?? title);
        return button;
    }

    internal static Border Pill(UIElement content, Action action, string name, string? help = null)
    {
        var pill = LoopLook.Clickable(content, action, name);
        (pill.CornerRadius, pill.Padding, pill.MinHeight, pill.BorderBrush, pill.BorderThickness, pill.ToolTip) = (new(14), new(12, 0, 12, 0), 28, LoopLook.Line, new(1), help);
        if (content is FrameworkElement inside) inside.VerticalAlignment = VerticalAlignment.Center;
        pill.VerticalAlignment = VerticalAlignment.Center;
        return pill;
    }

    internal static Border Tag(string text, Brush ink, string? help = null)
    {
        var tag = new Border { Child = LoopLook.Text(text, 11.5, ink, FontWeights.Medium), CornerRadius = new(9), Padding = new(8, 2, 8, 3), ToolTip = help, VerticalAlignment = VerticalAlignment.Center, HorizontalAlignment = HorizontalAlignment.Left };
        var color = ((SolidColorBrush)ink).Color;
        tag.Background = Theme.Tint(color, 0.13 * color.A / 255);
        return tag;
    }

    internal static Border Monogram(LoopDirectory directory, double size = 18)
    {
        var color = HostSettings.Current.ColorOf(directory.Id).Wpf();
        var letters = Theme.Text(LoopActivity.Monogram(directory.Name), size * 0.47, Theme.Solid(color), FontWeights.Bold);
        (letters.HorizontalAlignment, letters.VerticalAlignment) = (HorizontalAlignment.Center, VerticalAlignment.Center);
        return new() { Child = letters, Width = size, Height = size, CornerRadius = new(size * 0.28), Background = Theme.Tint(color, 0.2), BorderBrush = Theme.Tint(color, 0.18), BorderThickness = new(0.5), VerticalAlignment = VerticalAlignment.Center };
    }

    internal static UIElement Empty(string glyph, string title, string message, UIElement? action = null)
    {
        var mark = new Border { Child = Theme.Icon(glyph, 19, LoopLook.Ink2), Width = 48, Height = 48, CornerRadius = new(24), Background = LoopLook.Panel, HorizontalAlignment = HorizontalAlignment.Center };
        var name = LoopLook.Text(title, 15, weight: FontWeights.SemiBold);
        var words = LoopLook.Text(message, 12.5, LoopLook.Ink2, wrap: true);
        words.MaxWidth = 320;
        name.TextAlignment = words.TextAlignment = TextAlignment.Center;
        name.HorizontalAlignment = words.HorizontalAlignment = HorizontalAlignment.Center;
        var stack = Down(10, mark, name, words, action);
        if (action is FrameworkElement below) below.HorizontalAlignment = HorizontalAlignment.Center;
        (stack.VerticalAlignment, stack.HorizontalAlignment, stack.Margin) = (VerticalAlignment.Center, HorizontalAlignment.Center, new(24));
        return stack;
    }

    internal static UIElement Loading(string text)
    {
        var words = LoopLook.Text(text, 12.5, LoopLook.Ink2);
        var bar = new ProgressBar { IsIndeterminate = true, Width = 120, Height = 3, Foreground = LoopLook.Sky, Background = LoopLook.Raise, BorderThickness = new(0) };
        var stack = Down(10, bar, words);
        words.HorizontalAlignment = HorizontalAlignment.Center;
        (stack.VerticalAlignment, stack.HorizontalAlignment) = (VerticalAlignment.Center, HorizontalAlignment.Center);
        return stack;
    }

    internal static UIElement Banner(string text, Brush ink, params UIElement[] actions)
    {
        var words = LoopLook.Text(text, 12.5, LoopLook.Ink, wrap: true);
        var icon = Theme.Icon("\uE7BA", 14, ink);
        var row = Row([icon], words, actions.OfType<FrameworkElement>());
        return new Border { Child = row, Background = Theme.Tint(((SolidColorBrush)ink).Color, 0.10), CornerRadius = new(10), Padding = new(12, 8, 10, 8) };
    }

    /// <summary>A box to type in with a glyph and grey words while it is empty.</summary>
    internal static (Border Frame, TextBox Box) Field(string prompt, string text = "", string? glyph = null, double size = 13, bool wraps = false)
    {
        var box = new TextBox { Text = text, FontSize = size, FontFamily = Theme.Font, Background = Brushes.Transparent, Foreground = LoopLook.Ink, CaretBrush = LoopLook.Ink, SelectionBrush = LoopLook.Sky, BorderThickness = new(0), Padding = new(0),
            VerticalContentAlignment = wraps ? VerticalAlignment.Top : VerticalAlignment.Center, AcceptsReturn = wraps, TextWrapping = wraps ? TextWrapping.Wrap : TextWrapping.NoWrap };
        AutomationProperties.SetName(box, prompt);
        var hint = LoopLook.Text(prompt, size, LoopLook.Ink3, wrap: wraps);
        (hint.IsHitTestVisible, hint.Margin, hint.VerticalAlignment) = (false, new(2, 0, 0, 0), wraps ? VerticalAlignment.Top : VerticalAlignment.Center);
        void Hint() => hint.Visibility = box.Text.Length == 0 ? Visibility.Visible : Visibility.Collapsed;
        box.TextChanged += (_, _) => Hint();
        Hint();
        var inside = new Grid { Children = { hint, box } };
        var frame = new Border { Child = glyph == null ? inside : Row([Theme.Icon(glyph, 12, LoopLook.Ink3)], inside), Background = LoopLook.Raise, CornerRadius = new(8), Padding = new(10, 6, 10, 6), BorderBrush = LoopLook.Line, BorderThickness = new(1), Cursor = Cursors.IBeam };
        frame.MouseLeftButtonDown += (_, _) => box.Focus();
        var (rest, focused) = (LoopLook.Line, LoopLook.Sky);
        box.GotKeyboardFocus += (_, _) => frame.BorderBrush = focused;
        box.LostKeyboardFocus += (_, _) => frame.BorderBrush = rest;
        return (frame, box);
    }

    /// <summary>A line of choices where one is on, with counts after them.</summary>
    internal static Border Choices(IReadOnlyList<(string Title, bool On, Action Choose)> choices)
    {
        var row = new StackPanel { Orientation = Orientation.Horizontal };
        foreach (var (title, on, choose) in choices)
        {
            var words = LoopLook.Text(title, 12.5, on ? LoopLook.Ink : LoopLook.Ink2, FontWeights.Medium);
            var part = LoopLook.Clickable(words, choose, title, on);
            (part.Padding, part.CornerRadius, part.ToolTip) = (new(11, 3, 11, 4), new(11), null);
            if (on) part.Background = LoopLook.Lift;
            row.Children.Add(part);
        }
        return new() { Child = row, Background = LoopLook.Panel, BorderBrush = LoopLook.Line, BorderThickness = new(1), CornerRadius = new(14), Padding = new(2), VerticalAlignment = VerticalAlignment.Center, HorizontalAlignment = HorizontalAlignment.Left };
    }

    /// <summary>A thin edge that is dragged to size what is beside it.</summary>
    internal static Thumb Edge(Func<double> width, Action<double> sized, double least, double most, bool leftward)
    {
        var face = new FrameworkElementFactory(typeof(Border));
        face.SetValue(Border.BackgroundProperty, Brushes.Transparent);
        var line = new FrameworkElementFactory(typeof(Rectangle));
        line.SetValue(FrameworkElement.WidthProperty, 1.0);
        line.SetValue(Shape.FillProperty, LoopLook.Line);
        line.SetValue(FrameworkElement.HorizontalAlignmentProperty, HorizontalAlignment.Center);
        face.AppendChild(line);
        var edge = new Thumb { Width = 7, Cursor = Cursors.SizeWE, Template = new(typeof(Thumb)) { VisualTree = face }, Focusable = false };
        edge.DragDelta += (_, e) => sized(Math.Clamp(width() + (leftward ? -e.HorizontalChange : e.HorizontalChange), least, most));
        edge.DragCompleted += (_, _) => HostSettings.Current.Save();
        return edge;
    }

    /// <summary>Colours a directory can have, with what it has ticked.</summary>
    internal static LoopMenu.Item[] Colors(LoopStore store, LoopDirectory directory)
    {
        var now = HostSettings.Current.ColorOf(directory.Id);
        return [.. FolderColor.Presets.Select(preset => preset.Color).Append(now).DistinctBy(color => color.Hex).Select(color => new LoopMenu.Item(color.Title, () => store.SetColor(directory.Id, color), color.Hex == now.Hex, Swatch: color))];
    }

    internal static IEnumerable<LoopMenu.Item> DirectoryMenu(LoopStore store, LoopDirectory directory)
    {
        yield return new(store.IsPinned(directory.Id) ? "Unpin" : "Pin to Top", () => store.TogglePin(directory.Id), Glyph: "\uE718");
        yield return new("Colour", Glyph: "\uE790", Inside: Colors(store, directory));
        if (directory.IsApp || !directory.Available || directory.Offline) yield break;
        yield return LoopMenu.Line;
        yield return new("Show in File Explorer", () => Assist.SourceOpener.OpenFolder(directory.RootPath), Glyph: "\uE838");
    }

    internal static IEnumerable<LoopMenu.Item> SourceMenu(LoopStore store, LoopSource source)
    {
        var here = store.FileOf(source) != null;
        yield return new("Open", here ? () => store.Edit(source) : null, Glyph: "\uE8A7");
        yield return new("Share…", source.Size > 0 ? () => store.AskShare(source) : null, Glyph: "\uE71B");
        yield return new("Request Review…", () => store.RequestReview(source), Glyph: "\uE8F2");
        yield return LoopMenu.Line;
        yield return new("Show in File Explorer", here ? () => store.Reveal(source) : null, Glyph: "\uE838");
        yield return new("Copy Path", here ? () => Copy(store.FileOf(source)!) : null, Glyph: "\uE8C8");
    }

    internal static bool Copy(string text)
    {
        try { Clipboard.SetDataObject(text, true); return true; }
        catch (System.Runtime.InteropServices.ExternalException) { return false; }
    }
}
