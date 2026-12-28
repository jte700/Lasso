using System;
using System.Globalization;
using System.Text.Json;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Shell;
using Lasso.Windows.Core;
using Lasso.Windows.Ui;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;

namespace Lasso.Windows.Assist;

/// <summary>
/// The source behind a linked phrase, beside it. The page is the server's own inspector, shown in a
/// small window that opens without taking the keyboard. Mirrors SourceInspectorPanel.swift.
/// </summary>
internal sealed class SourceInspector : IDisposable
{
    private const double PanelWidth = 560, PanelHeight = 540;
    // The page speaks to the Mac app by this name, so it is given the same one here.
    private const string Bridge = "window.webkit={messageHandlers:{inspector:{postMessage:m=>window.chrome.webview.postMessage(m)}}};" +
        "addEventListener('DOMContentLoaded',()=>{const s=document.createElement('style');s.textContent='.close-inspector{visibility:hidden!important}';document.head.append(s)});";
    private readonly LassoApi api;
    private Window? window;
    private WebView2? browser;
    private Reference? reference;
    private bool resolved, shareable, failed;

    internal event Action<Reference>? Shared, Unlinked;
    /// <summary>The page asks for the file: the one it names, or the reference's own when it names none.</summary>
    internal event Action<Reference, string?, OpenTarget?>? Opened;
    internal event Action? Closed;

    internal SourceInspector(LassoApi api) { this.api = api; HostSettings.Changed += Recolor; }

    internal bool IsVisible => window?.IsVisible == true;
    internal bool CanShareFromKeyboard => IsVisible && reference != null && resolved && shareable;
    internal void ShareFromKeyboard() { if (CanShareFromKeyboard) Shared?.Invoke(reference!); }
    internal Rect Bounds => window == null ? Rect.Empty : new(window.PointToScreen(new()), window.PointToScreen(new(window.ActualWidth, window.ActualHeight)));

    private string Accent => HostSettings.Current.ColorOf(reference?.ProjectId).Hex;

    internal async void Show(Reference shown, Rect line)
    {
        reference = shown;
        resolved = shareable = false;
        var panel = window ??= Build();
        var handle = new WindowInteropHelper(panel).EnsureHandle();
        AssistNative.SetWindowPos(handle, new IntPtr(-1), (int)line.Left, (int)line.Top, 0, 0, 0x0011);
        var scale = Math.Max(96, AssistNative.GetDpiForWindow(handle)) / 96.0;
        var native = AssistNative.WorkArea(new() { Left = (int)line.Left, Top = (int)line.Top, Right = (int)line.Right, Bottom = (int)line.Bottom });
        double width = Math.Min(PanelWidth * scale, native.Right - native.Left - 8), height = Math.Min(PanelHeight * scale, native.Bottom - native.Top - 8), gap = 10 * scale;
        var left = line.Right + gap;
        if (left + width > native.Right) left = line.Left - width - gap;
        left = Math.Clamp(left, native.Left + 4, native.Right - width - 4);
        var top = Math.Clamp(line.Top, native.Top + 4, native.Bottom - height - 4);
        AssistNative.SetWindowPos(handle, new IntPtr(-1), (int)left, (int)top, (int)width, (int)height, 0x0010);
        panel.Show();
        if (failed) return;
        try
        {
            if (browser!.CoreWebView2 == null) await Prepare(browser);
            if (!ReferenceEquals(reference, shown) || browser?.CoreWebView2 is not { } core) return;
            var query = $"inspect?object={LassoApi.Escape(shown.ObjectId)}&reference={LassoApi.Escape(shown.Id)}&accent={LassoApi.Escape(Accent)}";
            if (shown.VersionId != null) query += $"&version={LassoApi.Escape(shown.VersionId)}";
            if (shown.SnapshotId != null) query += $"&snapshot={LassoApi.Escape(shown.SnapshotId)}";
            if (shown.ShareToken != null) query += $"&share={LassoApi.Escape(shown.ShareToken)}&text={LassoApi.Escape(shown.Anchor.Text)}";
            if (shown.VideoTime is { } time) query += $"&time={time.ToString(CultureInfo.InvariantCulture)}";
            core.NavigateWithWebResourceRequest(core.Environment.CreateWebResourceRequest(new Uri(api.Server, query).AbsoluteUri, "GET", null, $"Authorization: Bearer {api.Token}\r\n"));
        }
        catch (Exception error) when (error is WebView2RuntimeNotFoundException or InvalidOperationException or System.Runtime.InteropServices.COMException or UnauthorizedAccessException)
        {
            HostPaths.Log("Inspector: " + error.Message);
            failed = true;
            if (window is { } open) ((Grid)open.Content).Children.Insert(0, Missing());
        }
    }

    private static UIElement Missing()
    {
        var stack = new StackPanel { VerticalAlignment = VerticalAlignment.Center, Margin = new(40) };
        var text = Theme.Text("Microsoft Edge WebView2 Runtime shows sources here. Install it, then reopen Lasso.", 13, Theme.Secondary, wrap: true);
        text.TextAlignment = TextAlignment.Center;
        stack.Children.Add(text);
        var install = Theme.Pill("Install WebView2", () => SourceOpener.OpenWeb("https://developer.microsoft.com/microsoft-edge/webview2/"), true);
        install.Margin = new(0, 14, 0, 0);
        install.HorizontalAlignment = HorizontalAlignment.Center;
        stack.Children.Add(install);
        return stack;
    }

    private Window Build()
    {
        browser = new WebView2 { DefaultBackgroundColor = System.Drawing.Color.Transparent };
        var strip = new Border { Height = 46, VerticalAlignment = VerticalAlignment.Top, Background = Brushes.Transparent, Margin = new(0, 0, 96, 0) };
        var panel = new Window
        {
            Title = "Lasso source", Width = PanelWidth, Height = PanelHeight, MinWidth = PanelWidth, MinHeight = 440, WindowStyle = WindowStyle.None, ShowActivated = false, ShowInTaskbar = false, Topmost = true,
            WindowStartupLocation = WindowStartupLocation.Manual,
        };
        Theme.Apply(panel);
        WindowChrome.SetWindowChrome(panel, new WindowChrome { CaptionHeight = 0, ResizeBorderThickness = new(6), GlassFrameThickness = new(1), UseAeroCaptionButtons = false });
        // WebView2 draws over WPF, so the bar the window is dragged by sits above the page, not on it.
        var bar = new DockPanel { Height = 30, Background = Brushes.Transparent };
        var close = Theme.Clickable(Theme.Icon("\uE711", 10, Theme.Secondary), Dismiss, "Close (Esc)");
        close.Width = close.Height = 24;
        close.Margin = new(0, 3, 6, 3);
        DockPanel.SetDock(close, Dock.Right);
        bar.Children.Add(close);
        bar.Children.Add(new Border { Background = Brushes.Transparent });
        bar.MouseLeftButtonDown += (_, e) => { if (e.ButtonState == MouseButtonState.Pressed) panel.DragMove(); };
        var layout = new DockPanel();
        DockPanel.SetDock(bar, Dock.Top);
        layout.Children.Add(bar);
        layout.Children.Add(browser);
        panel.Content = new Grid { Children = { layout } };
        panel.PreviewKeyDown += (_, e) => { if (e.Key == Key.Escape) { e.Handled = true; Dismiss(); } };
        panel.Closing += (_, e) => { if (!disposed) { e.Cancel = true; Dismiss(); } };
        // Out of Alt+Tab, as a panel of the app it stands beside.
        panel.SourceInitialized += (_, _) =>
        {
            var handle = new WindowInteropHelper(panel).Handle;
            AssistNative.SetWindowLongPtr(handle, -20, new IntPtr(AssistNative.GetWindowLongPtr(handle, -20).ToInt64() | 0x80));
        };
        return panel;
    }

    private async Task Prepare(WebView2 view)
    {
        await view.EnsureCoreWebView2Async(await CoreWebView2Environment.CreateAsync(null, HostPaths.Browser));
        var core = view.CoreWebView2;
        core.Settings.IsStatusBarEnabled = core.Settings.AreDevToolsEnabled = core.Settings.IsBuiltInErrorPageEnabled = core.Settings.AreHostObjectsAllowed = false;
        core.PermissionRequested += (_, args) => args.State = CoreWebView2PermissionState.Deny;
        core.NewWindowRequested += (_, args) => { args.Handled = true; if (args.IsUserInitiated) SourceOpener.OpenWeb(args.Uri); };
        core.NavigationStarting += (_, args) => { if (IsPage(args.Uri)) { resolved = false; return; } args.Cancel = true; if (args.IsUserInitiated) SourceOpener.OpenWeb(args.Uri); };
        core.FrameNavigationStarting += (_, args) => { if (!IsOwn(args.Uri) && args.Uri != "about:blank") args.Cancel = true; };
        core.WebResourceResponseReceived += (_, args) =>
        {
            if (!IsPage(args.Request.Uri)) return;
            shareable = args.Response.StatusCode == 200 && args.Response.Headers.Contains("x-lasso-shareable") && args.Response.Headers.GetHeader("x-lasso-shareable") == "1";
        };
        core.NavigationCompleted += (_, args) => resolved = args.IsSuccess && IsPage(core.Source);
        core.WebMessageReceived += (_, args) => Hear(args.Source, args.WebMessageAsJson);
        await core.AddScriptToExecuteOnDocumentCreatedAsync(Bridge);
    }

    private bool IsOwn(string? address) => Uri.TryCreate(address, UriKind.Absolute, out var url) && url.Scheme == api.Server.Scheme && url.Host == api.Server.Host && url.Port == api.Server.Port && url.UserInfo.Length == 0;
    private bool IsPage(string? address) => IsOwn(address) && new Uri(address!).AbsolutePath == "/inspect";

    private void Hear(string page, string message)
    {
        if (!IsVisible || !IsPage(page) || message.Length > 16_384 || reference is not { } shown) return;
        JsonElement json;
        try { using var document = JsonDocument.Parse(message); json = document.RootElement.Clone(); } catch (JsonException) { return; }
        var action = json.Str("action");
        if (action == "close") { Dismiss(); return; }
        if (json.Str("referenceId") != shown.Id) return;
        switch (action)
        {
            case "open": Opened?.Invoke(shown, json.Str("absolutePath"), OpenTarget.Parse(json.Get("openAt"))); break;
            case "share": if (shareable) Shared?.Invoke(shown); break;
            case "unlink": Unlinked?.Invoke(shown); Dismiss(); break;
        }
    }

    private void Recolor() { if (IsVisible && browser?.CoreWebView2 is { } core) _ = core.ExecuteScriptAsync($"document.documentElement.style.setProperty('--cited','{Accent}')"); }

    internal void Dismiss()
    {
        if (!IsVisible) return;
        reference = null;
        resolved = false;
        browser?.CoreWebView2?.Stop();
        window!.Hide();
        Closed?.Invoke();
    }

    private bool disposed;
    public void Dispose() { if (disposed) return; disposed = true; HostSettings.Changed -= Recolor; browser?.Dispose(); window?.Close(); }
}
