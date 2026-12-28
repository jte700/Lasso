using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Media.Effects;
using Lasso.Windows.Assist;
using Lasso.Windows.Core;

namespace Lasso.Windows.Ui;

/// <summary>A small rounded surface beside the caret or a phrase, such as the source switcher.</summary>
internal class Popover : FloatingPanel
{
    private const double Shadow = 14;
    private readonly Border shade, surface;
    private Rect anchor;
    private bool centred, leaving;

    internal Popover(double radius, bool clickThrough = false) : base(clickThrough)
    {
        surface = new() { CornerRadius = new(radius), BorderThickness = new(1) };
        shade = new() { CornerRadius = new(radius), Effect = new DropShadowEffect { BlurRadius = 18, ShadowDepth = 3, Direction = 270, Opacity = 0.24 } };
        Content = new Grid { Margin = new(Shadow), Children = { shade, surface } };
    }

    internal bool IsOpen => base.IsVisible && !leaving;
    internal new bool IsVisible => IsOpen;
    internal bool Contains(Point screen) => IsOpen && new Rect(PointToScreen(new(Shadow, Shadow)), PointToScreen(new(ActualWidth - Shadow, ActualHeight - Shadow))).Contains(screen);

    /// <summary>Shows content beside screen pixels, or in the middle of their screen.</summary>
    internal void Present(UIElement content, Rect at, Size? size = null, bool centre = false)
    {
        surface.Background = shade.Background = Theme.Surface;
        surface.BorderBrush = Theme.Outline;
        surface.Child = content;
        Fixed = size;
        anchor = at;
        centred = centre;
        Settle();
        if (IsOpen) return;
        leaving = false;
        if (!base.IsVisible) Show();
        BeginAnimation(OpacityProperty, Theme.ReducesMotion ? null : new DoubleAnimation(0, 1, TimeSpan.FromMilliseconds(120)));
        Opacity = 1;
    }

    protected Size? Fixed { get; set; }

    /// <summary>Follows the caret, or fits content that changed size.</summary>
    internal void Settle(Rect? at = null)
    {
        if (at != null) anchor = at.Value;
        if (surface.Child == null) return;
        var scale = ScaleAt(anchor);
        var area = WorkArea(anchor);
        surface.Child.InvalidateMeasure();
        surface.Child.Measure(new(double.PositiveInfinity, double.PositiveInfinity));
        var wanted = Fixed ?? surface.Child.DesiredSize;
        var size = new Size(Math.Min(wanted.Width + 2, area.Width / scale - 8), Math.Min(wanted.Height + 2, area.Height / scale - 8));
        surface.Width = shade.Width = size.Width;
        surface.Height = shade.Height = size.Height;
        double width = size.Width * scale, height = size.Height * scale, gap = 6 * scale;
        double left, top;
        if (centred) { left = area.Left + (area.Width - width) / 2; top = area.Top + (area.Height - height) / 2; }
        else
        {
            left = Math.Clamp(anchor.Left - 14 * scale, area.Left + 4, Math.Max(area.Left + 4, area.Right - width - 4));
            var below = anchor.Bottom + gap + height <= area.Bottom || area.Bottom - anchor.Bottom >= anchor.Top - area.Top;
            top = Math.Clamp(below ? anchor.Bottom + gap : anchor.Top - gap - height, area.Top + 4, Math.Max(area.Top + 4, area.Bottom - height - 4));
        }
        PlaceAt(left - Shadow * scale, top - Shadow * scale, new((size.Width + Shadow * 2) * scale, (size.Height + Shadow * 2) * scale));
    }

    internal virtual void Dismiss()
    {
        if (!IsOpen) return;
        if (Theme.ReducesMotion) { Hide(); return; }
        leaving = true;
        var fade = new DoubleAnimation(0, TimeSpan.FromMilliseconds(100));
        fade.Completed += (_, _) => { if (!leaving) return; leaving = false; Hide(); surface.Child = null; };
        BeginAnimation(OpacityProperty, fade);
    }
}

/// <summary>
/// The mouse over every app, watched only while something on screen answers to it. Windows sends a
/// copy of the input, so nothing is held up and nothing is taken from the app under the pointer.
/// </summary>
internal sealed class MouseWatch : IDisposable
{
    [StructLayout(LayoutKind.Sequential)] private struct Device { public ushort Page, Usage; public uint Flags; public IntPtr Target; }
    [StructLayout(LayoutKind.Sequential)] private struct Header { public uint Type, Size; public IntPtr Source, Parameter; }
    [StructLayout(LayoutKind.Sequential)] private struct Mouse { public Header Header; public ushort Flags; public uint Buttons, RawButtons; public int X, Y; public uint Extra; }
    [DllImport("user32.dll", SetLastError = true)] private static extern bool RegisterRawInputDevices([In] Device[] devices, uint count, uint size);
    [DllImport("user32.dll")] private static extern uint GetRawInputData(IntPtr input, uint command, out Mouse data, ref uint size, uint header);
    [DllImport("user32.dll")] private static extern bool GetCursorPos(out System.Drawing.Point point);
    [DllImport("user32.dll")] private static extern int GetSystemMetrics(int index);

    private readonly HwndSource source = new(new HwndSourceParameters("Lasso mouse") { ParentWindow = new IntPtr(-3), Width = 0, Height = 0, WindowStyle = 0 });
    private bool active;

    internal event Action<Point>? Moved, Pressed;
    internal event Action? Scrolled;

    internal MouseWatch() => source.AddHook(Procedure);

    internal bool Active
    {
        get => active;
        set
        {
            if (active == value) return;
            active = value;
            // 0x100: also while another app is in front. 0x1: no more.
            RegisterRawInputDevices([new() { Page = 1, Usage = 2, Flags = value ? 0x100u : 1u, Target = value ? source.Handle : IntPtr.Zero }], 1, (uint)Marshal.SizeOf<Device>());
        }
    }

    internal static Point Cursor => GetCursorPos(out var point) ? new(point.X, point.Y) : new();

    private IntPtr Procedure(IntPtr window, int message, IntPtr wParam, IntPtr lParam, ref bool handled)
    {
        if (message != 0xFF || !active) return IntPtr.Zero;
        var size = (uint)Marshal.SizeOf<Mouse>();
        if (GetRawInputData(lParam, 0x10000003, out var data, ref size, (uint)Marshal.SizeOf<Header>()) == uint.MaxValue || data.Header.Type != 0) return IntPtr.Zero;
        var buttons = data.Buttons & 0xFFFF;
        if ((buttons & 0x0C00) != 0) Scrolled?.Invoke();
        else if ((buttons & (GetSystemMetrics(23) != 0 ? 0x4u : 0x1u)) != 0) Pressed?.Invoke(Cursor);
        else if (buttons == 0) Moved?.Invoke(Cursor);
        return IntPtr.Zero;
    }

    public void Dispose() { Active = false; source.Dispose(); }
}

/// <summary>Choices side by side, one of them chosen, as Windows' own segmented control.</summary>
internal sealed class Segments : Border
{
    private readonly StackPanel row = new() { Orientation = Orientation.Horizontal };
    private readonly double size;
    private readonly double? each;
    private readonly bool focusable;
    internal event Action<int>? Chosen;
    internal int Selected { get; private set; } = -1;

    internal Segments(double size = 12, double? each = null, bool focusable = false)
    {
        (this.size, this.each, this.focusable) = (size, each, focusable);
        CornerRadius = new(6);
        Padding = new(2);
        Background = Theme.Hover;
        HorizontalAlignment = HorizontalAlignment.Left;
        VerticalAlignment = VerticalAlignment.Center;
        Child = row;
    }

    internal void Set(IReadOnlyList<string> titles, int selected)
    {
        Selected = selected;
        row.Children.Clear();
        for (var i = 0; i < titles.Count; i++)
        {
            var index = i;
            var text = Theme.Text(titles[i], size, weight: i == selected ? FontWeights.SemiBold : null);
            text.HorizontalAlignment = HorizontalAlignment.Center;
            var segment = Theme.Clickable(text, () => Chosen?.Invoke(index), titles[i], focusable);
            segment.ToolTip = null;
            segment.Padding = new(10, 3, 10, 4);
            segment.CornerRadius = new(4);
            if (each != null) segment.Width = each.Value;
            // The chosen one is a raised knob that hovering does not change.
            if (i == selected)
            {
                var knob = new Border { Child = segment, Background = Theme.Card, CornerRadius = new(4), BorderBrush = Theme.Outline, BorderThickness = new(1) };
                System.Windows.Automation.AutomationProperties.SetItemStatus(segment, "Selected");
                row.Children.Add(knob);
            }
            else row.Children.Add(segment);
        }
    }
}
