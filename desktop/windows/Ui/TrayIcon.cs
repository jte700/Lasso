using System;
using System.ComponentModel;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Interop;
using System.Windows.Threading;
using Forms = System.Windows.Forms;
using Rect = System.Windows.Rect;

namespace Lasso.Windows.Ui;

/// <summary>Lasso's icon in the notification area, with a dot while something waits for the person.</summary>
internal sealed class TrayIcon : IDisposable
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct Data
    {
        public int Size; public IntPtr Window; public uint Id, Flags, Message; public IntPtr Icon;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string Tip;
        public uint State, StateMask;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string Info;
        public uint Version;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string InfoTitle;
        public uint InfoFlags; public Guid Item; public IntPtr BalloonIcon;
    }
    [StructLayout(LayoutKind.Sequential)] private struct Identifier { public int Size; public IntPtr Window; public uint Id; public Guid Item; }
    [StructLayout(LayoutKind.Sequential)] private struct Area { public int Left, Top, Right, Bottom; }
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)] private static extern bool Shell_NotifyIconW(uint message, ref Data data);
    [DllImport("shell32.dll")] private static extern int Shell_NotifyIconGetRect(ref Identifier identifier, out Area area);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern uint RegisterWindowMessageW(string name);
    [DllImport("user32.dll")] private static extern bool DestroyIcon(IntPtr icon);

    private const uint Callback = 0x8001;
    private static readonly uint TaskbarCreated = RegisterWindowMessageW("TaskbarCreated");
    private readonly LassoHost host;
    private readonly HwndSource source = new(new HwndSourceParameters("Lasso notification icon") { Width = 0, Height = 0, WindowStyle = 0 });
    private readonly Icon plain, dotted;
    private readonly DispatcherTimer pulse = new() { Interval = TimeSpan.FromMilliseconds(300) };
    private string tip = "Lasso";
    private int beats;
    private bool dot, shown;

    internal TrayIcon(LassoHost host)
    {
        this.host = host;
        var size = Forms.SystemInformation.SmallIconSize;
        using var stream = System.Windows.Application.GetResourceStream(new Uri("pack://application:,,,/Assets/lasso.ico")).Stream;
        plain = new(stream, size);
        dotted = WithDot(plain, size);
        source.AddHook(Procedure);
        pulse.Tick += (_, _) => { if (--beats <= 0) pulse.Stop(); Send(1); };
        Send(0);
    }

    /// <summary>Where the icon is, in screen pixels, or where the pointer is when Windows keeps it in the overflow.</summary>
    internal Rect? Place
    {
        get
        {
            var identifier = new Identifier { Size = Marshal.SizeOf<Identifier>(), Window = source.Handle, Id = 1 };
            if (Shell_NotifyIconGetRect(ref identifier, out var area) == 0 && area.Right > area.Left) return new(area.Left, area.Top, area.Right - area.Left, area.Bottom - area.Top);
            var work = Forms.Screen.PrimaryScreen?.WorkingArea ?? new(0, 0, 1024, 768);
            return new(work.Right - 40, work.Bottom, 24, 1);
        }
    }

    internal void Refresh()
    {
        var waits = host.HasUnreadDrive || host.Waiting > 0;
        var words = host.HasUnreadDrive ? tip : host.State switch
        {
            ServerState.Failed => "Lasso needs attention", ServerState.Starting => "Lasso is starting",
            _ => host.Waiting > 0 ? $"Lasso: {host.Waiting} waiting for you" : host.SuggestsNow ? "Lasso" : "Lasso (suggestions are off)",
        };
        if (waits == dot && words == tip && shown) return;
        (dot, tip) = (waits, words);
        Send(1);
    }

    /// <summary>Blinks for a moment, so a drive coming or going is noticed.</summary>
    internal void Pulse(string words)
    {
        (tip, dot) = (words, true);
        beats = Theme.ReducesMotion ? 1 : 8;
        Send(1);
        pulse.Start();
    }

    private void Send(uint message)
    {
        var data = new Data
        {
            Size = Marshal.SizeOf<Data>(), Window = source.Handle, Id = 1, Flags = 0x87, Message = Callback, // Message, icon, tip, and the ordinary tooltip
            Icon = (dot && beats % 2 == 0 ? dotted : plain).Handle, Tip = tip.Length > 127 ? tip[..126] + "…" : tip, Info = "", InfoTitle = "", Version = 4,
        };
        if (message == 1 && !shown) message = 0;
        if (!Shell_NotifyIconW(message, ref data)) { shown = false; return; }
        if (message == 0) Shell_NotifyIconW(4, ref data); // Version 4 also answers to the keyboard.
        shown = true;
    }

    private IntPtr Procedure(IntPtr window, int message, IntPtr wParam, IntPtr lParam, ref bool handled)
    {
        if ((uint)message == TaskbarCreated) { shown = false; Send(0); return IntPtr.Zero; }
        if (message != Callback) return IntPtr.Zero;
        handled = true;
        switch ((uint)lParam.ToInt64() & 0xFFFF)
        {
            case 0x400 or 0x401: source.Dispatcher.BeginInvoke(host.TogglePanel); break; // A click, or Enter
            case 0x7B: source.Dispatcher.BeginInvoke(ShowMenu); break;
        }
        return IntPtr.Zero;
    }

    /// <summary>The right-click menu holds only what must work when the panel cannot.</summary>
    private void ShowMenu()
    {
        var menu = new ContextMenu { Placement = System.Windows.Controls.Primitives.PlacementMode.MousePoint };
        void Add(string title, Action action) { var item = new MenuItem { Header = title }; item.Click += (_, _) => action(); menu.Items.Add(item); }
        Add("Show Lasso", host.ShowPanel);
        Add("Quit Lasso", host.Quit);
        AssistForeground(source.Handle); // Windows closes a tray menu on a click elsewhere only when its owner is in front.
        menu.IsOpen = true;
    }
    [DllImport("user32.dll", EntryPoint = "SetForegroundWindow")] private static extern bool AssistForeground(IntPtr window);

    private static Icon WithDot(Icon icon, System.Drawing.Size size)
    {
        using var picture = new Bitmap(size.Width, size.Height);
        using (var graphics = Graphics.FromImage(picture))
        {
            graphics.SmoothingMode = SmoothingMode.AntiAlias;
            graphics.DrawIcon(icon, new Rectangle(System.Drawing.Point.Empty, size));
            float across = size.Width * 0.46f, left = size.Width - across, edge = Math.Max(1, size.Width / 16f);
            graphics.CompositingMode = CompositingMode.SourceCopy;
            using var clear = new SolidBrush(System.Drawing.Color.Transparent);
            graphics.FillEllipse(clear, left - edge, -edge, across + edge * 2, across + edge * 2);
            graphics.CompositingMode = CompositingMode.SourceOver;
            using var fill = new SolidBrush(System.Drawing.Color.FromArgb(0xFF, 0x3B, 0x30));
            graphics.FillEllipse(fill, left, 0, across, across);
        }
        var handle = picture.GetHicon();
        try { using var borrowed = Icon.FromHandle(handle); return (Icon)borrowed.Clone(); }
        finally { DestroyIcon(handle); }
    }

    public void Dispose()
    {
        pulse.Stop();
        var data = new Data { Size = Marshal.SizeOf<Data>(), Window = source.Handle, Id = 1, Tip = "", Info = "", InfoTitle = "" };
        Shell_NotifyIconW(2, ref data);
        source.Dispose();
        plain.Dispose();
        dotted.Dispose();
    }
}

/// <summary>One key combination that works in every app while it is held.</summary>
internal sealed class HotKey : IDisposable
{
    [DllImport("user32.dll", SetLastError = true)] private static extern bool RegisterHotKey(IntPtr window, int id, uint modifiers, uint key);
    [DllImport("user32.dll")] private static extern bool UnregisterHotKey(IntPtr window, int id);
    private readonly HwndSource source = new(new HwndSourceParameters("Lasso key") { ParentWindow = new IntPtr(-3), Width = 0, Height = 0, WindowStyle = 0 });
    private readonly int id;

    internal HotKey(int id, uint modifiers, uint key, Action pressed)
    {
        this.id = id;
        source.AddHook((IntPtr window, int message, IntPtr wParam, IntPtr lParam, ref bool handled) =>
        {
            if (message == 0x312 && wParam.ToInt32() == id) { handled = true; pressed(); }
            return IntPtr.Zero;
        });
        Held = RegisterHotKey(source.Handle, id, modifiers, key);
        if (!Held) HostPaths.Log("Key: " + new Win32Exception(Marshal.GetLastWin32Error()).Message);
    }

    /// <summary>False when another app already has the combination.</summary>
    internal bool Held { get; }

    public void Dispose() { if (Held) UnregisterHotKey(source.Handle, id); source.Dispose(); }
}

/// <summary>Questions asked in Windows' own dialog, with the action named on its button.</summary>
internal static class Question
{
    internal static bool Ask(string message, string details, string action)
    {
        var yes = new Forms.TaskDialogButton(action);
        var page = new Forms.TaskDialogPage
        {
            Caption = "Lasso", Heading = message, Text = details, Icon = Forms.TaskDialogIcon.Warning, AllowCancel = true,
            Buttons = { yes, Forms.TaskDialogButton.Cancel }, DefaultButton = Forms.TaskDialogButton.Cancel,
        };
        return Forms.TaskDialog.ShowDialog(page, Forms.TaskDialogStartupLocation.CenterScreen) == yes;
    }
}

/// <summary>Says a drive came or went, beside the tray icon, for twelve seconds.</summary>
internal sealed class DriveNotice
{
    private readonly Popover card = new(12);
    private readonly DispatcherTimer timer = new() { Interval = TimeSpan.FromSeconds(12) };
    private readonly UIElement content;

    internal DriveNotice(string message, Action review, Action close)
    {
        var words = new StackPanel { Width = 304, Margin = new(16, 14, 16, 14) };
        var head = new DockPanel();
        var dismiss = Theme.Clickable(Theme.Icon("\uE8BB", 9, Theme.Secondary), close, "Close");
        dismiss.Padding = new(6);
        DockPanel.SetDock(dismiss, Dock.Right);
        head.Children.Add(dismiss);
        head.Children.Add(Theme.Text("External drive update", 13.5, weight: FontWeights.SemiBold));
        words.Children.Add(head);
        var body = Theme.Text(message, 12.5, Theme.Secondary, wrap: true);
        body.Margin = new(0, 6, 0, 12);
        words.Children.Add(body);
        var button = Theme.Pill("Review", review, prominent: true);
        button.HorizontalAlignment = System.Windows.HorizontalAlignment.Right;
        words.Children.Add(button);
        content = words;
        timer.Tick += (_, _) => close();
    }

    internal void Open(Rect? near) { card.Present(content, near ?? new Rect(MouseWatch.Cursor, new System.Windows.Size(1, 1))); timer.Start(); }
    internal void Close() { timer.Stop(); card.Close(); }
}
