using System;
using System.Collections.Generic;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Shapes;
using Lasso.Windows.Assist;
using Lasso.Windows.Core;

namespace Lasso.Windows.Ui;

/// <summary>The colours The Loop, Settings and Check a Document share. Mirrors LoopLook. The Loop is always dark.</summary>
internal static class LoopLook
{
    private static Brush Of(uint dark, uint light) => Theme.Solid(Dark ? dark : light);
    /// <summary>Set while The Loop builds its own dark surfaces.</summary>
    internal static bool? Forced { get; set; }
    /// <summary>Holds the colours for one drawing or building step, whatever Windows is set to.</summary>
    internal readonly struct Shade : IDisposable
    {
        private readonly bool? before;
        internal Shade(bool? dark) { before = Forced; Forced = dark; }
        public void Dispose() => Forced = before;
    }
    internal static Shade As(bool? dark) => new(dark);
    internal static bool Dark => Forced ?? Theme.IsDark;
    internal static Brush Page => Of(0xFF0B0B0A, 0xFFF4F3EE);
    internal static Brush Panel => Of(0xFF151513, 0xFFFFFFFF);
    internal static Brush Raise => Of(0xFF1F1F1C, 0xFFECEBE5);
    internal static Brush Lift => Of(0xFF2A2A26, 0xFFE1DFD7);
    internal static Brush Ink => Of(0xFFF6F4EC, 0xFF161614);
    internal static Brush Ink2 => Of(0xA3F6F4EC, 0xA3161614);
    internal static Brush Ink3 => Of(0x7AF6F4EC, 0x7A161614);
    internal static Brush Line => Of(0x11F6F4EC, 0x14161614);
    internal static Brush Hover => Of(0x0DF6F4EC, 0x0B161614);
    internal static Brush Press => Of(0x16F6F4EC, 0x14161614);
    internal static readonly Brush Sky = Theme.Solid(0xFF8EC5F4), OnSky = Theme.Solid(0xFF0B1A28), Lime = Theme.Solid(0xFFD4F75C), Rope = Theme.Solid(0xFFD7BD85), Sage = Theme.Solid(0xFF91A984),
        Terracotta = Theme.Solid(0xFFC96749), Forest = Theme.Solid(0xFF2F4322), SkySoft = Theme.Solid(0xFFB9D6F2), RopeSoft = Theme.Solid(0xFFE2D2AC), SageSoft = Theme.Solid(0xFFB4C7A8);
    /// <summary>Sky that also reads as text on the light page.</summary>
    internal static Brush SkyInk => Of(0xFF8EC5F4, 0xFF1F6FB2);
    internal static Brush Bad => Of(0xFFE5937C, 0xFFB04A2E);
    internal static Brush Good => Of(0xFFB4C7A8, 0xFF4C6B3C);

    internal static TextBlock Text(string text, double size = 13, Brush? brush = null, FontWeight? weight = null, bool wrap = false) => Theme.Text(text, size, brush ?? Ink, weight, wrap);

    internal static Border Clickable(UIElement content, Action action, string? name = null, bool chosen = false)
    {
        Brush rest = chosen ? Press : Brushes.Transparent, hover = Hover, press = Press;
        var area = Theme.Clickable(content, action, name, focusable: true);
        area.Background = rest;
        area.Cursor = Cursors.Arrow;
        area.MouseEnter += (_, _) => { if (area.IsEnabled) area.Background = chosen ? press : hover; };
        area.MouseLeave += (_, _) => area.Background = rest;
        if (chosen) AutomationProperties.SetItemStatus(area, "Selected");
        return area;
    }

    internal static Border Button(string title, Action action, bool prominent = false, string? glyph = null)
    {
        var ink = prominent ? OnSky : Ink;
        var row = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center };
        if (glyph != null) { var icon = Theme.Icon(glyph, 12, ink); icon.Margin = new(0, 1, title.Length > 0 ? 7 : 0, 0); row.Children.Add(icon); }
        row.Children.Add(Text(title, 12.5, ink, FontWeights.Medium));
        var button = Theme.Clickable(row, action, title, focusable: true);
        Brush rest = prominent ? Sky : Raise, hover = prominent ? SkySoft : Lift;
        button.ToolTip = null;
        (button.Background, button.CornerRadius, button.Padding, button.MinHeight, button.HorizontalAlignment, button.VerticalAlignment) = (rest, new(14), new(13, 0, 13, 0), 28, HorizontalAlignment.Left, VerticalAlignment.Center);
        button.MouseEnter += (_, _) => button.Background = hover;
        button.MouseLeave += (_, _) => button.Background = rest;
        button.MouseLeftButtonUp += (_, _) => button.Background = hover;
        button.IsEnabledChanged += (_, _) => button.Opacity = button.IsEnabled ? 1 : 0.45;
        return button;
    }

    internal static Border Rule(double inset = 0) => new() { Height = 1, Background = Line, Margin = new(inset, 0, 0, 0) };
}

/// <summary>The person using this PC, and how anyone is drawn: their picture, or a colour and a letter.</summary>
internal static class Faces
{
    [DllImport("secur32.dll", CharSet = CharSet.Unicode)] private static extern bool GetUserNameExW(int format, StringBuilder name, ref uint size);
    private static string? me;
    internal static string Me
    {
        get
        {
            if (me != null) return me;
            var size = 256u;
            var name = new StringBuilder((int)size);
            me = GetUserNameExW(3, name, ref size) && name.Length > 0 ? name.ToString() : Environment.UserName;
            return me = me.Length > 0 ? me : "You";
        }
    }

    internal static ImageSource? Picture { get; set; }
    private static readonly (uint Light, uint Deep)[] Orbs = [(0xFFB9D6F2, 0xFF6FA8DC), (0xFFE2D2AC, 0xFFC2A25F), (0xFFB4C7A8, 0xFF7E9A6F), (0xFFE5B19C, 0xFFC97B5E), (0xFFF1EACB, 0xFFCDBF84), (0xFFCFC4E8, 0xFF9A86CC)];

    internal static FrameworkElement View(string name, double size, bool you = false, Color? agent = null)
    {
        Brush fill;
        if (you && Picture != null) fill = new ImageBrush(Picture) { Stretch = Stretch.UniformToFill };
        else if (agent is { } color) fill = Theme.Solid(color);
        else
        {
            var hash = 0u;
            foreach (var letter in name.ToLowerInvariant()) hash = hash * 31 + letter;
            var (light, deep) = Orbs[hash % Orbs.Length];
            fill = new LinearGradientBrush(Theme.Solid(light).Color, Theme.Solid(deep).Color, 45);
        }
        var face = new Border { Width = size, Height = size, CornerRadius = new(size / 2), Background = fill, VerticalAlignment = VerticalAlignment.Center };
        AutomationProperties.SetName(face, name);
        if (you && Picture != null) return face;
        var letterText = Theme.Text(name.Trim().Length > 0 ? name.Trim()[..1].ToUpperInvariant() : "?", size * 0.46, agent != null ? Brushes.White : LoopLook.OnSky, FontWeights.SemiBold);
        (letterText.HorizontalAlignment, letterText.VerticalAlignment) = (HorizontalAlignment.Center, VerticalAlignment.Center);
        face.Child = letterText;
        return face;
    }
}

/// <summary>Grouped rows as Settings draws them. Mirrors SettingsLook.</summary>
internal static class Grouped
{
    internal static UIElement Group(IEnumerable<UIElement> rows, string? header = null, string? footer = null, double inset = 14)
    {
        var stack = new StackPanel { Margin = new(0, 0, 0, 22) };
        if (header != null) { var words = LoopLook.Text(header.ToUpperInvariant(), 11.5, LoopLook.Ink3, FontWeights.SemiBold); words.Margin = new(14, 0, 14, 7); stack.Children.Add(words); }
        var inside = new StackPanel();
        foreach (var row in rows) { if (inside.Children.Count > 0) inside.Children.Add(LoopLook.Rule(inset)); inside.Children.Add(row); }
        stack.Children.Add(new Border { Child = inside, Background = LoopLook.Panel, BorderBrush = LoopLook.Line, BorderThickness = new(1), CornerRadius = new(12), Padding = new(0, 1, 0, 1) });
        if (footer != null) { var words = LoopLook.Text(footer, 12, LoopLook.Ink3, wrap: true); words.Margin = new(14, 7, 14, 0); stack.Children.Add(words); }
        return stack;
    }

    internal static Border Row(string title, UIElement? trailing = null, UIElement? leading = null, string? help = null, bool dim = false, bool wrap = false)
    {
        var row = new DockPanel { MinHeight = 42 };
        if (leading is FrameworkElement lead) { lead.Margin = new(0, 0, 12, 0); lead.VerticalAlignment = VerticalAlignment.Center; DockPanel.SetDock(lead, Dock.Left); row.Children.Add(lead); }
        if (trailing is FrameworkElement trail) { trail.Margin = new(12, 0, 0, 0); trail.VerticalAlignment = VerticalAlignment.Center; DockPanel.SetDock(trail, Dock.Right); row.Children.Add(trail); }
        var words = LoopLook.Text(title, 13.5, dim ? LoopLook.Ink3 : LoopLook.Ink, FontWeights.Medium, wrap);
        words.VerticalAlignment = VerticalAlignment.Center;
        if (wrap) words.Margin = new(0, 6, 0, 6);
        row.Children.Add(words);
        return new() { Child = row, Padding = new(14, 0, 14, 0), ToolTip = help, Background = Brushes.Transparent };
    }

    internal static Border Link(string title, Action open, string value = "", UIElement? leading = null, string? help = null)
    {
        var end = new StackPanel { Orientation = Orientation.Horizontal };
        if (value.Length > 0) { var words = LoopLook.Text(value, 13, LoopLook.Ink3); words.Margin = new(0, 0, 8, 0); end.Children.Add(words); }
        end.Children.Add(Theme.Icon("\uE76C", 10, LoopLook.Ink3));
        var row = Press(Row(title, end, leading), open, value.Length > 0 ? $"{title}, {value}" : title);
        row.ToolTip = help;
        return row;
    }

    internal static Border Press(Border row, Action action, string name)
    {
        var area = LoopLook.Clickable(row, action, name);
        area.ToolTip = row.ToolTip;
        row.ToolTip = null;
        area.CornerRadius = new(11);
        return area;
    }

    internal static Border Switch(string title, bool on, Action<bool> changed, string? help = null, UIElement? leading = null, bool enabled = true)
    {
        var toggle = Theme.Switch(on, changed, Theme.Solid(0xFF4A9BE0).Color, title);
        toggle.IsEnabled = enabled;
        var row = Row(title, toggle, leading, help, !enabled);
        row.MouseLeftButtonUp += (_, e) => { if (!enabled) return; e.Handled = true; changed(!on); };
        return row;
    }

    internal static Border Check(string title, bool chosen, Action choose)
    {
        var mark = Theme.Icon("\uE73E", 13, LoopLook.SkyInk);
        mark.Visibility = chosen ? Visibility.Visible : Visibility.Hidden;
        var row = Press(Row(title, mark), choose, title);
        if (chosen) AutomationProperties.SetItemStatus(row, "Selected");
        return row;
    }

    internal static UIElement Tile(string glyph, Brush fill, Brush ink) => new Border { Width = 26, Height = 26, CornerRadius = new(7), Background = fill, Child = Theme.Icon(glyph, 14, ink) };
    internal static UIElement Value(string text) => LoopLook.Text(text, 13, LoopLook.Ink3);

    /// <summary>Gives a window the page colour, matching title bar and rounded corners.</summary>
    internal static void Dress(Window window)
    {
        window.FontFamily = Theme.Font;
        window.UseLayoutRounding = true;
        void Paint()
        {
            window.Background = LoopLook.Page;
            window.Foreground = LoopLook.Ink;
            var handle = new WindowInteropHelper(window).Handle;
            if (handle == IntPtr.Zero) return;
            int dark = LoopLook.Dark ? 1 : 0, corners = 2, caption = LoopLook.Dark ? 0x000A0B0B : 0x00EEF3F4;
            AssistNative.DwmSetWindowAttribute(handle, 20, ref dark, sizeof(int));
            AssistNative.DwmSetWindowAttribute(handle, 33, ref corners, sizeof(int));
            AssistNative.DwmSetWindowAttribute(handle, 35, ref caption, sizeof(int)); // The title bar runs into the page.
        }
        window.SourceInitialized += (_, _) => Paint();
        window.Loaded += (_, _) => Paint();
        Paint();
    }
}
