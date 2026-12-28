using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Shapes;
using Lasso.Windows.Assist;
using Lasso.Windows.Core;
using Microsoft.Win32;

namespace Lasso.Windows.Ui;

/// <summary>
/// Windows' own light and dark colours and type, shared by every Lasso surface. Brushes are looked up
/// when a surface is built or redrawn, and <see cref="Changed"/> says when to do so again.
/// </summary>
internal static class Theme
{
    public static readonly FontFamily Font = new("Segoe UI Variable Text, Segoe UI");
    public static readonly FontFamily Display = new("Segoe UI Variable Display, Segoe UI");
    public static readonly FontFamily Icons = new("Segoe Fluent Icons, Segoe MDL2 Assets");
    public static readonly FontFamily Mono = new("Cascadia Mono, Consolas");
    public static event Action? Changed;
    private static bool? dark;

    static Theme() => SystemEvents.UserPreferenceChanged += (_, _) =>
    {
        dark = null;
        Application.Current?.Dispatcher.BeginInvoke(new Action(() => Changed?.Invoke()));
    };

    public static bool IsDark => LoopLook.Forced ?? HostSettings.Current.Appearance switch { Appearance.Light => false, Appearance.Dark => true, _ => dark ??= ReadDark() };
    /// <summary>Settings chose another look, so every surface is dressed again.</summary>
    internal static void Refresh() { dark = null; Changed?.Invoke(); }
    private static bool ReadDark()
    {
        try
        {
            using var key = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize");
            return key?.GetValue("AppsUseLightTheme") is 0;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or System.Security.SecurityException) { return false; }
    }

    private static bool Contrast => SystemParameters.HighContrast;
    private static Brush Pick(Brush contrast, uint light, uint dark) => Contrast ? contrast : Solid(IsDark ? dark : light);
    public static SolidColorBrush Solid(uint argb) => Solid(Color.FromArgb((byte)(argb >> 24), (byte)(argb >> 16), (byte)(argb >> 8), (byte)argb));
    public static SolidColorBrush Solid(Color color) { var brush = new SolidColorBrush(color); brush.Freeze(); return brush; }

    public static Brush Window => Pick(SystemColors.WindowBrush, 0xFFF3F3F3, 0xFF202020);
    /// <summary>The card's body and menus, opaque enough to read over any app.</summary>
    public static Brush Surface => Pick(SystemColors.WindowBrush, 0xFAFBFBFB, 0xFA2B2B2B);
    /// <summary>A group of rows on a window.</summary>
    public static Brush Card => Pick(SystemColors.WindowBrush, 0xFFFBFBFB, 0xFF2B2B2B);
    public static Brush Sunken => Pick(SystemColors.WindowBrush, 0xFFFFFFFF, 0xFF1E1E1E);
    public static Brush Label => Pick(SystemColors.WindowTextBrush, 0xE4000000, 0xFFFFFFFF);
    public static Brush Secondary => Pick(SystemColors.WindowTextBrush, 0x9B000000, 0xC8FFFFFF);
    public static Brush Tertiary => Pick(SystemColors.GrayTextBrush, 0x72000000, 0x8BFFFFFF);
    public static Brush Line => Pick(SystemColors.WindowTextBrush, 0x17000000, 0x1FFFFFFF);
    public static Brush Outline => Pick(SystemColors.WindowTextBrush, 0x29000000, 0x3DFFFFFF);
    public static Brush Hover => Pick(SystemColors.HighlightBrush, 0x0B000000, 0x12FFFFFF);
    public static Brush Pressed => Pick(SystemColors.HighlightBrush, 0x14000000, 0x0CFFFFFF);
    public static Brush Accent => Contrast ? SystemColors.HotTrackBrush : IsDark ? Solid(0xFF60CDFF) : Solid(0xFF005FB8);
    public static Brush OnAccent => IsDark ? Brushes.Black : Brushes.White;
    public static Brush Success => Pick(SystemColors.WindowTextBrush, 0xFF0F7B0F, 0xFF6CCB5F);
    public static Brush Warning => Pick(SystemColors.WindowTextBrush, 0xFF9D5D00, 0xFFFCE100);
    public static Brush Critical => Pick(SystemColors.WindowTextBrush, 0xFFC42B1C, 0xFFFF99A4);

    public static Color Wpf(this FolderColor color) => Color.FromRgb(color.R, color.G, color.B);
    public static SolidColorBrush Tint(Color color, double opacity) => Solid(Color.FromArgb((byte)(opacity * 255), color.R, color.G, color.B));
    public static bool ReducesMotion => !SystemParameters.ClientAreaAnimation;

    public static TextBlock Text(string text, double size = 13, Brush? brush = null, FontWeight? weight = null, bool wrap = false) => new()
    {
        Text = text, FontSize = size, Foreground = brush ?? Label, FontWeight = weight ?? FontWeights.Normal, FontFamily = Font,
        TextWrapping = wrap ? TextWrapping.Wrap : TextWrapping.NoWrap,
        TextTrimming = wrap ? TextTrimming.None : TextTrimming.CharacterEllipsis,
    };

    /// <summary>A glyph of Windows' own icon font.</summary>
    public static TextBlock Icon(string glyph, double size = 16, Brush? brush = null) => new()
    {
        Text = glyph, FontFamily = Icons, FontSize = size, Foreground = brush ?? Label,
        VerticalAlignment = VerticalAlignment.Center, HorizontalAlignment = HorizontalAlignment.Center,
    };

    /// <summary>A key as it looks on a keyboard.</summary>
    public static Border Keycap(string key) => new()
    {
        Background = Pick(SystemColors.WindowBrush, 0xFFFFFFFF, 0xFF454545), BorderBrush = Outline, BorderThickness = new(1, 1, 1, 2),
        CornerRadius = new(4), MinWidth = 22, Height = 21, Padding = new(6, 0, 6, 0), Margin = new(0, 0, 4, 0),
        Child = new TextBlock { Text = key, FontFamily = Font, FontSize = 11.5, Foreground = Label,
            HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center },
    };

    /// <summary>A clickable area with Windows' hover and pressed fills. Reached by Tab and Space only where its window takes focus.</summary>
    public static Border Clickable(UIElement content, Action action, string? help = null, bool focusable = false)
    {
        var area = new Border { Child = content, Background = Brushes.Transparent, CornerRadius = new(6), Cursor = Cursors.Hand,
            Focusable = focusable, FocusVisualStyle = focusable ? SystemFocus() : null };
        if (help != null) { area.ToolTip = help; System.Windows.Automation.AutomationProperties.SetName(area, help); }
        area.MouseEnter += (_, _) => { if (area.IsEnabled) area.Background = Hover; };
        area.MouseLeave += (_, _) => area.Background = Brushes.Transparent;
        area.MouseLeftButtonDown += (_, e) => { area.Background = Pressed; e.Handled = true; };
        area.MouseLeftButtonUp += (_, e) => { area.Background = Hover; e.Handled = true; action(); };
        if (focusable) area.KeyDown += (_, e) => { if (e.Key is Key.Space or Key.Enter) { e.Handled = true; action(); } };
        return area;
    }

    /// <summary>A pill button: accent for the main action, quiet for the others.</summary>
    public static Border Pill(string title, Action action, bool prominent = false, string? glyph = null, bool focusable = false)
    {
        var row = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Center };
        var ink = prominent ? OnAccent : Label;
        if (glyph != null) { var icon = Icon(glyph, 12, ink); icon.Margin = new(0, 1, 7, 0); row.Children.Add(icon); }
        row.Children.Add(Text(title, 12.5, ink, prominent ? FontWeights.SemiBold : FontWeights.Normal));
        Brush rest = prominent ? Accent : Pick(SystemColors.WindowBrush, 0xB3FFFFFF, 0x0FFFFFFF);
        var pill = new Border { Child = row, Background = rest, BorderBrush = prominent ? Brushes.Transparent : Outline, BorderThickness = new(1),
            CornerRadius = new(5), Padding = new(12, 5, 12, 6), Cursor = Cursors.Hand, Focusable = focusable, FocusVisualStyle = focusable ? SystemFocus() : null };
        System.Windows.Automation.AutomationProperties.SetName(pill, title);
        pill.MouseEnter += (_, _) => pill.Opacity = 0.88;
        pill.MouseLeave += (_, _) => pill.Opacity = 1;
        pill.MouseLeftButtonDown += (_, e) => { pill.Opacity = 0.75; e.Handled = true; };
        pill.MouseLeftButtonUp += (_, e) => { pill.Opacity = 0.88; e.Handled = true; if (pill.IsEnabled) action(); };
        if (focusable) pill.KeyDown += (_, e) => { if (e.Key is Key.Space or Key.Enter) { e.Handled = true; action(); } };
        pill.IsEnabledChanged += (_, _) => pill.Opacity = pill.IsEnabled ? 1 : 0.45;
        return pill;
    }

    /// <summary>A switch as Windows Settings draws it.</summary>
    public static Border Switch(bool on, Action<bool> changed, Color? tint = null, string? name = null)
    {
        var knob = new Ellipse { Width = 12, Height = 12, HorizontalAlignment = HorizontalAlignment.Left, VerticalAlignment = VerticalAlignment.Center };
        var track = new Border { Width = 40, Height = 20, CornerRadius = new(10), BorderThickness = new(1), Child = knob, Cursor = Cursors.Hand,
            Focusable = true, FocusVisualStyle = SystemFocus(), VerticalAlignment = VerticalAlignment.Center };
        if (name != null) System.Windows.Automation.AutomationProperties.SetName(track, name);
        void Draw()
        {
            Brush fill = tint is { } color ? Solid(color) : Accent;
            track.Background = on ? fill : Brushes.Transparent;
            track.BorderBrush = on ? fill : Tertiary;
            knob.Fill = on ? tint != null ? Brushes.White : OnAccent : Secondary;
            knob.Margin = new(on ? 23 : 3, 0, 0, 0);
            System.Windows.Automation.AutomationProperties.SetItemStatus(track, on ? "On" : "Off");
        }
        void Flip() { if (!track.IsEnabled) return; on = !on; Draw(); changed(on); }
        track.MouseLeftButtonDown += (_, e) => e.Handled = true;
        track.MouseLeftButtonUp += (_, e) => { e.Handled = true; Flip(); };
        track.KeyDown += (_, e) => { if (e.Key is Key.Space or Key.Enter) { e.Handled = true; Flip(); } };
        track.IsEnabledChanged += (_, _) => track.Opacity = track.IsEnabled ? 1 : 0.4;
        Draw();
        return track;
    }

    private static Style SystemFocus()
    {
        var outline = new FrameworkElementFactory(typeof(Rectangle));
        outline.SetValue(Shape.StrokeProperty, Label);
        outline.SetValue(Shape.StrokeThicknessProperty, 2.0);
        outline.SetValue(Rectangle.RadiusXProperty, 6.0);
        outline.SetValue(Rectangle.RadiusYProperty, 6.0);
        outline.SetValue(FrameworkElement.MarginProperty, new Thickness(-2));
        var style = new Style();
        style.Setters.Add(new Setter(Control.TemplateProperty, new ControlTemplate { VisualTree = outline }));
        return style;
    }

    public static Rectangle Divider(Thickness margin = default) => new() { Height = 1, Fill = Line, Margin = margin, SnapsToDevicePixels = true };

    /// <summary>Gives an ordinary window the theme's title bar, Mica and colours.</summary>
    public static void Apply(Window window)
    {
        window.FontFamily = Font;
        window.UseLayoutRounding = true;
        void Dress()
        {
            window.Background = Window;
            window.Foreground = Label;
            var handle = new WindowInteropHelper(window).Handle;
            if (handle == IntPtr.Zero) return;
            int isDark = IsDark ? 1 : 0, corners = 2;
            AssistNative.DwmSetWindowAttribute(handle, 20, ref isDark, sizeof(int));
            AssistNative.DwmSetWindowAttribute(handle, 33, ref corners, sizeof(int));
        }
        window.SourceInitialized += (_, _) => Dress();
        Changed += Dress;
        window.Closed += (_, _) => Changed -= Dress;
        Dress();
    }
}

/// <summary>The icon Windows gives a kind of file, from its name alone.</summary>
internal static class FileIcons
{
    private static readonly Dictionary<string, ImageSource?> Cache = new(StringComparer.OrdinalIgnoreCase);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct FileInfoW
    {
        public IntPtr Icon; public int Index; public uint Attributes;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string Name;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 80)] public string Type;
    }
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr SHGetFileInfoW(string path, uint attributes, ref FileInfoW info, uint size, uint flags);
    [DllImport("user32.dll")] private static extern bool DestroyIcon(IntPtr icon);

    public static ImageSource? For(string path, bool folder = false)
    {
        var extension = folder ? "\\folder" : System.IO.Path.GetExtension(path);
        if (Cache.TryGetValue(extension, out var known)) return known;
        var info = new FileInfoW();
        // 0x110: an icon, by attributes, so the file itself is never touched.
        SHGetFileInfoW(folder ? "folder" : "file" + extension, folder ? 0x10u : 0x80u, ref info, (uint)Marshal.SizeOf<FileInfoW>(), 0x110);
        ImageSource? image = null;
        if (info.Icon != IntPtr.Zero)
        {
            image = Imaging.CreateBitmapSourceFromHIcon(info.Icon, Int32Rect.Empty, BitmapSizeOptions.FromEmptyOptions());
            image.Freeze();
            DestroyIcon(info.Icon);
        }
        return Cache[extension] = image;
    }

    public static Image View(string path, double size = 32, bool folder = false)
    {
        var image = new Image { Source = For(path, folder), Width = size, Height = size };
        RenderOptions.SetBitmapScalingMode(image, BitmapScalingMode.HighQuality);
        return image;
    }
}
