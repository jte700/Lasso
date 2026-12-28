using System;
using System.Windows;
using System.Windows.Interop;
using System.Windows.Media;
using Lasso.Windows.Assist;

namespace Lasso.Windows.Ui;

/// <summary>
/// A surface that floats over the app being typed in. It never takes the keyboard, so the caret stays
/// where it is, and it stays out of Alt+Tab and the taskbar.
/// </summary>
internal class FloatingPanel : Window
{
    private const long NoActivate = 0x08000000, ToolWindow = 0x80, ClickThroughStyle = 0x20;
    private readonly bool clickThrough;
    protected IntPtr Handle { get; private set; }

    public FloatingPanel(bool clickThrough = false)
    {
        this.clickThrough = clickThrough;
        WindowStyle = WindowStyle.None;
        ResizeMode = ResizeMode.NoResize;
        AllowsTransparency = true;
        Background = Brushes.Transparent;
        ShowActivated = false;
        ShowInTaskbar = false;
        Topmost = true;
        Focusable = false;
        FontFamily = Theme.Font;
        UseLayoutRounding = true;
        SourceInitialized += (_, _) =>
        {
            Handle = new WindowInteropHelper(this).Handle;
            var style = AssistNative.GetWindowLongPtr(Handle, -20).ToInt64();
            AssistNative.SetWindowLongPtr(Handle, -20, new IntPtr(style | NoActivate | ToolWindow | (this.clickThrough ? ClickThroughStyle : 0)));
            HwndSource.FromHwnd(Handle)?.AddHook(Procedure);
        };
    }

    private static IntPtr Procedure(IntPtr window, int message, IntPtr wParam, IntPtr lParam, ref bool handled)
    {
        if (message != 0x21) return IntPtr.Zero; // WM_MOUSEACTIVATE: a click works without activating.
        handled = true;
        return new IntPtr(3);
    }

    /// <summary>How many screen pixels one of this panel's units takes on the screen it is on.</summary>
    protected double ScaleAt(Rect screen)
    {
        if (Handle == IntPtr.Zero) new WindowInteropHelper(this).EnsureHandle();
        // On the caret's screen first, so Windows answers with that screen's scale.
        AssistNative.SetWindowPos(Handle, new IntPtr(-1), (int)screen.Left, (int)screen.Top, 0, 0, 0x0011);
        return Math.Max(96, AssistNative.GetDpiForWindow(Handle)) / 96.0;
    }

    /// <summary>Moves the panel, and with a size also resizes it, in screen pixels.</summary>
    protected void PlaceAt(double left, double top, Size? size = null) =>
        AssistNative.SetWindowPos(Handle, new IntPtr(-1), (int)Math.Round(left), (int)Math.Round(top),
            (int)Math.Ceiling(size?.Width ?? 0), (int)Math.Ceiling(size?.Height ?? 0), size == null ? 0x0011u : 0x0010u);

    protected static Rect WorkArea(Rect screen)
    {
        var area = AssistNative.WorkArea(new() { Left = (int)screen.Left, Top = (int)screen.Top, Right = (int)screen.Right, Bottom = (int)screen.Bottom });
        return new(area.Left, area.Top, Math.Max(1, area.Right - area.Left), Math.Max(1, area.Bottom - area.Top));
    }
}
