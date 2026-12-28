using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Interop;
using System.Windows.Media.Imaging;
using Lasso.Windows.Assist;
using Lasso.Windows.Core;
using Lasso.Windows.Ui;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;
using Microsoft.Win32;

namespace Lasso.Windows;

/// <summary>Connect 3rd Party Apps: the page both apps show, with what only the desktop app can do answered here.</summary>
internal sealed class ConnectWindow : Window
{
    // The page speaks to its host as it does on a Mac: a message, and a promise for the answer.
    private const string Bridge = """
        (() => {
          const waiting = new Map();
          let next = 0;
          window.chrome.webview.addEventListener('message', ({ data }) => {
            const pending = waiting.get(data.reply);
            if (!pending) return;
            waiting.delete(data.reply);
            data.error == null ? pending.resolve(data.value) : pending.reject(new Error(data.error));
          });
          window.lassoPlatform = 'windows';
          window.webkit = { messageHandlers: { lasso: { postMessage: (body) => new Promise((resolve, reject) => {
            waiting.set(++next, { resolve, reject });
            window.chrome.webview.postMessage({ id: next, body });
          }) } } };
        })();
        """;
    private readonly LassoHost host;
    private readonly LassoApi api;
    private readonly WebView2 browser = new() { DefaultBackgroundColor = System.Drawing.Color.FromArgb(0x0B, 0x0B, 0x0A) };
    private string? starting;
    private bool ready;

    internal ConnectWindow(LassoHost host, LassoApi api)
    {
        (this.host, this.api) = (host, api);
        Title = "Connect 3rd Party Apps";
        var area = SystemParameters.WorkArea;
        (Width, Height, MinWidth, MinHeight) = (Math.Min(1480, Math.Max(960, area.Width * 0.78)), Math.Min(980, Math.Max(660, area.Height * 0.84)), 860, 600);
        WindowStartupLocation = WindowStartupLocation.CenterScreen;
        Icon = BitmapFrame.Create(new Uri("pack://application:,,,/Assets/lasso.ico"));
        LoopLook.Forced = true;
        Grouped.Dress(this);
        LoopLook.Forced = null;
        Background = Theme.Solid(0xFF0B0B0A);
        Content = browser;
        SourceInitialized += (_, _) => { var dark = 1; AssistNative.DwmSetWindowAttribute(new WindowInteropHelper(this).Handle, 20, ref dark, sizeof(int)); };
        Loaded += async (_, _) => await Load();
        Closed += (_, _) => browser.Dispose();
    }

    internal void Reveal(string? provider)
    {
        starting = provider != null && Regex.IsMatch(provider, "^[a-z0-9-]{1,40}$") ? provider : null;
        if (ready) _ = browser.CoreWebView2.ExecuteScriptAsync("window.lassoConnect?.refresh();" + (starting != null ? $"window.lassoConnect?.start('{starting}')" : ""));
        Show();
        if (WindowState == WindowState.Minimized) WindowState = WindowState.Normal;
        Activate();
    }

    private async System.Threading.Tasks.Task Load()
    {
        try
        {
            await browser.EnsureCoreWebView2Async(await CoreWebView2Environment.CreateAsync(null, HostPaths.Browser));
            var core = browser.CoreWebView2;
            (core.Settings.IsStatusBarEnabled, core.Settings.AreDevToolsEnabled, core.Settings.AreHostObjectsAllowed, core.Settings.IsZoomControlEnabled) = (false, false, false, false);
            await core.AddScriptToExecuteOnDocumentCreatedAsync(Bridge);
            core.NavigationStarting += (_, e) => { if (IsOwn(e.Uri) || e.Uri == "about:blank") return; e.Cancel = true; SourceOpener.OpenWeb(e.Uri); };
            core.FrameNavigationStarting += (_, e) => { if (!IsOwn(e.Uri) && e.Uri != "about:blank") e.Cancel = true; };
            core.NewWindowRequested += (_, e) => { e.Handled = true; SourceOpener.OpenWeb(e.Uri); };
            core.PermissionRequested += (_, e) => e.State = CoreWebView2PermissionState.Deny;
            core.ProcessFailed += (_, _) => Dispatcher.BeginInvoke(core.Reload);
            core.WebMessageReceived += Received;
            var page = new Uri(api.Server, "connect.html" + (starting != null ? "?connect=" + starting : ""));
            core.NavigateWithWebResourceRequest(core.Environment.CreateWebResourceRequest(page.AbsoluteUri, "GET", null, $"Authorization: Bearer {api.Token}\r\n"));
            ready = true;
        }
        catch (Exception error) when (error is WebView2RuntimeNotFoundException or System.Runtime.InteropServices.COMException or InvalidOperationException)
        {
            HostPaths.Log(error.ToString());
            var words = new StackPanel { Width = 420, VerticalAlignment = VerticalAlignment.Center, HorizontalAlignment = HorizontalAlignment.Center };
            words.Children.Add(Theme.Text("This window needs Microsoft Edge WebView2", 18, System.Windows.Media.Brushes.White, FontWeights.SemiBold, wrap: true));
            var more = Theme.Text("Install it from Microsoft, then open this window again.", 13, Theme.Solid(0xA3F6F4EC), wrap: true);
            more.Margin = new(0, 8, 0, 16);
            words.Children.Add(more);
            var install = Theme.Pill("Install WebView2", () => SourceOpener.OpenWeb("https://developer.microsoft.com/microsoft-edge/webview2/"), prominent: true, focusable: true);
            install.HorizontalAlignment = HorizontalAlignment.Left;
            words.Children.Add(install);
            Content = words;
        }
    }

    private bool IsOwn(string address) => Uri.TryCreate(address, UriKind.Absolute, out var uri) && uri.Scheme == api.Server.Scheme && uri.Host == api.Server.Host && uri.Port == api.Server.Port && uri.UserInfo.Length == 0;

    private void Received(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        if (!IsOwn(e.Source) || e.WebMessageAsJson.Length > 65536) return;
        using var message = JsonDocument.Parse(e.WebMessageAsJson);
        var body = message.RootElement.Get("body");
        if (message.RootElement.Int("id") is not { } id) return;
        void Reply(object? value, string? error = null) { if (IsLoaded) browser.CoreWebView2.PostWebMessageAsJson(JsonSerializer.Serialize(new { reply = id, value, error })); }
        switch (body.Str("type"))
        {
            case "close": Reply(true); Dispatcher.BeginInvoke(Close); break;
            case "openURL": if (SourceOpener.OpenWeb(body.Str("url") ?? "")) Reply(true); else Reply(null, "Only web addresses can be opened."); break;
            case "connected": _ = host.RefreshWorkspace(); Reply(true); break;
            case "appIcons": Reply(AppIcons()); break;
            case "confirm":
                string title = body.Str("title") ?? "Are you sure?", details = body.Str("message") ?? "", action = body.Str("action") ?? "OK";
                // After this handler returns: WebView2 does not run a dialog from inside one.
                Dispatcher.BeginInvoke(() => Reply(Question.Ask(title, details, action)));
                break;
            default: Reply(null, "Unknown request."); break;
        }
    }

    /// <summary>The apps' own icons where they are installed. The page draws a plain symbol for the rest.</summary>
    private static Dictionary<string, string> AppIcons()
    {
        var local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        var programs = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
        var places = new Dictionary<string, string?[]>
        {
            ["outlook"] = [Registered("OUTLOOK.EXE")], ["notion"] = [Path.Combine(local, "Programs", "Notion", "Notion.exe")],
            ["google-drive"] = [Newest(Path.Combine(programs, "Google", "Drive File Stream"), "GoogleDriveFS.exe")],
            ["onedrive"] = [Path.Combine(local, "Microsoft", "OneDrive", "OneDrive.exe"), Path.Combine(programs, "Microsoft OneDrive", "OneDrive.exe")],
            ["dropbox"] = [Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "Dropbox", "Client", "Dropbox.exe"), Path.Combine(programs, "Dropbox", "Client", "Dropbox.exe")],
        };
        var icons = new Dictionary<string, string>();
        foreach (var (provider, files) in places)
            if (files.FirstOrDefault(File.Exists) is { } file)
            {
                using var icon = System.Drawing.Icon.ExtractIcon(file, 0, 128) ?? System.Drawing.Icon.ExtractAssociatedIcon(file);
                if (icon == null) continue;
                using var picture = icon.ToBitmap();
                using var png = new MemoryStream();
                picture.Save(png, System.Drawing.Imaging.ImageFormat.Png);
                icons[provider] = "data:image/png;base64," + Convert.ToBase64String(png.ToArray());
            }
        return icons;
    }

    private static string? Registered(string app)
    {
        using var key = Registry.LocalMachine.OpenSubKey(@"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\" + app);
        return (key?.GetValue(null) as string)?.Trim('"');
    }

    private static string? Newest(string folder, string file)
    {
        try { return Directory.Exists(folder) ? Directory.EnumerateDirectories(folder).Select(version => Path.Combine(version, file)).Where(File.Exists).OrderByDescending(File.GetLastWriteTimeUtc).FirstOrDefault() : null; }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { return null; }
    }
}
