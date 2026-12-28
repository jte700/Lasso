using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using Lasso.Windows.Assist;
using Lasso.Windows.Core;
using Lasso.Windows.Ui;

namespace Lasso.Windows;

/// <summary>
/// Runs the real app on a real Windows desktop, against the packaged server and a scratch library: no personal
/// folders, browser tabs or history. "surfaces" opens every window and saves a picture of each; "edge" and "chrome"
/// type into a browser page with real keystrokes and take a suggestion with Tab.
/// </summary>
internal static class LiveChecks
{
    private static int checks;
    private static string work = "";
    private static readonly List<string> Failures = [];

    [STAThread]
    private static int Main(string[] args)
    {
        var mode = args.FirstOrDefault()?.ToLowerInvariant() ?? "surfaces";
        string? After(string option) => Array.IndexOf(args, option) is >= 0 and var at && at + 1 < args.Length ? Path.GetFullPath(args[at + 1]) : null;
        if (After("--package") is not { } package || mode is not ("surfaces" or "edge" or "chrome"))
        {
            Console.Error.WriteLine("Usage: surfaces|edge|chrome --package <folder build.ps1 made> [--pictures <folder>]");
            return 2;
        }
        work = Path.Combine(Path.GetTempPath(), "lasso-live-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(Path.Combine(work, "library"));
        // Set before anything reads where the app keeps its files.
        Environment.SetEnvironmentVariable("LASSO_DATA_DIR", Path.Combine(work, "data"));
        HostPaths.Initialize();
        ServerProcess.Package = package;
        HostSettings.Current.Update(settings => { settings.SuggestWhileTyping = true; settings.TipsSeen = [.. Enum.GetNames<FeatureTip>()]; settings.Welcomed = true; });
        var app = new Application { ShutdownMode = ShutdownMode.OnExplicitShutdown };
        app.DispatcherUnhandledException += (_, e) => { Failures.Add("Unhandled: " + e.Exception); e.Handled = true; };
        app.Dispatcher.BeginInvoke(new Action(async () =>
        {
            LassoHost? host = null;
            try
            {
                host = new();
                await Library(host);
                if (mode == "surfaces") await Surfaces(host, After("--pictures") ?? Path.Combine(work, "pictures"));
                else await Browser(host, mode);
            }
            catch (Exception error) { Failures.Add(error.ToString()); }
            finally
            {
                foreach (var failure in Failures) Console.Error.WriteLine("FAIL: " + failure);
                if (Failures.Count > 0 && File.Exists(Path.Combine(HostPaths.Logs, "lasso.log"))) Console.Error.WriteLine(await File.ReadAllTextAsync(Path.Combine(HostPaths.Logs, "lasso.log")));
                Console.WriteLine(Failures.Count == 0 ? $"Passed {checks} live Windows {mode} checks." : $"{Failures.Count} live Windows {mode} checks failed.");
                host?.Dispose();
                app.Shutdown(Failures.Count == 0 ? 0 : 1);
            }
        }));
        var code = app.Run();
        for (var tries = 0; tries < 10; tries++)
        {
            try { Directory.Delete(work, true); break; }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException) { Thread.Sleep(300); }
        }
        return code;
    }

    private static void Check(bool value, string what)
    {
        checks++;
        if (value) Console.WriteLine("PASS: " + what);
        else Failures.Add(what);
    }
    private static async Task<bool> Until(Func<bool> met, double seconds = 20)
    {
        for (var clock = Stopwatch.StartNew(); clock.Elapsed.TotalSeconds < seconds; await Task.Delay(100)) if (met()) return true;
        return met();
    }
    private static T Inside<T>(object from, string field) => (T)from.GetType().GetField(field, BindingFlags.Instance | BindingFlags.NonPublic)!.GetValue(from)!;

    /// <summary>A small library, read by the real server.</summary>
    private static async Task Library(LassoHost host)
    {
        var folder = Path.Combine(work, "library");
        await File.WriteAllTextAsync(Path.Combine(folder, "deck-loads.csv"), "member,span_m,dead_kN\nG6,182,441\nG7,184,449\nG8,186,457\n");
        await File.WriteAllTextAsync(Path.Combine(folder, "summary.md"), "# Findings\n\nThe main span is 184 m.\n\nThe design live load is 9.4 kN/m.\n");
        await File.WriteAllTextAsync(Path.Combine(folder, "loads.py"), "LIVE_LOAD = 9.4\n\ndef total(dead):\n    return dead + LIVE_LOAD\n");
        await host.StartAsync();
        Check(host.IsReady, "The packaged server started");
        if (!host.IsReady) throw new InvalidOperationException("The server did not start.");
        await host.Api!.PostAsync("api/workspace/directories", new { rootPaths = new[] { folder }, actor = WorkspaceText.Actor }, seconds: 60);
        Check(await Until(() => { _ = host.RefreshWorkspace(); return host.Directories is [{ Progress: null, Pending: false, FileCount: >= 3 }]; }, 60), "The library was read");
    }

    // MARK: Every window

    private static async Task Surfaces(LassoHost host, string pictures)
    {
        Directory.CreateDirectory(pictures);
        async Task Picture(Window window, string name, double settle = 1.2)
        {
            await Task.Delay(TimeSpan.FromSeconds(settle));
            window.UpdateLayout();
            if (window.Content is not FrameworkElement { ActualWidth: > 1, ActualHeight: > 1 } content) { Check(false, name + " has something in it"); return; }
            var picture = new RenderTargetBitmap((int)Math.Ceiling(content.ActualWidth), (int)Math.Ceiling(content.ActualHeight), 96, 96, PixelFormats.Pbgra32);
            var ground = new DrawingVisual();
            using (var pen = ground.RenderOpen()) { pen.DrawRectangle(window.Background ?? Brushes.Gray, null, new(0, 0, picture.Width, picture.Height)); pen.DrawRectangle(new VisualBrush(content) { Stretch = Stretch.None, AlignmentX = AlignmentX.Left, AlignmentY = AlignmentY.Top }, null, new(0, 0, picture.Width, picture.Height)); }
            picture.Render(ground);
            var pixels = new int[picture.PixelWidth * picture.PixelHeight];
            picture.CopyPixels(pixels, picture.PixelWidth * 4, 0);
            using (var file = File.Create(Path.Combine(pictures, name + ".png"))) { var png = new PngBitmapEncoder(); png.Frames.Add(BitmapFrame.Create(picture)); png.Save(file); }
            Check(pixels.Distinct().Take(12).Count() == 12, name + " is drawn");
        }
        T Shown<T>() where T : Window => Application.Current.Windows.OfType<T>().First(window => window.IsVisible);

        host.ShowPanel();
        await Picture(Inside<Window>(host, "panel"), "panel");

        host.OpenLoop();
        var loop = Shown<LoopWindow>();
        foreach (var step in Enumerable.Range(0, 4))
        {
            await Picture(loop, $"tour-{step + 1}", 3.2);
            Press(0x27); // Right
        }
        await Picture(loop, "tour-begin");
        Press(0x0D);
        await Picture(loop, "tour-directories", 2);
        Press(0x0D);
        Check(await Until(() => HostSettings.Current.LoopToured, 5), "The tour finishes and is remembered");
        foreach (var section in LoopStore.Sections) { loop.Reveal(section); await Picture(loop, "loop-" + section, 2); }

        foreach (var page in Enum.GetValues<SettingsPage>().Where(page => page != SettingsPage.ShortcutSection)) { host.OpenSettings(page); await Picture(Shown<SettingsWindow>(), "settings-" + page.ToString().ToLowerInvariant()); }

        host.CheckDocument();
        var check = Shown<DocumentCheckWindow>();
        await Picture(check, "check-empty");
        host.CheckDocument([Path.Combine(work, "library", "summary.md")]);
        await Picture(check, "check-report", 4);
        host.CheckDocument([Path.Combine(work, "library")]);
        await Picture(check, "check-table", 4);
        check.Close();

        host.OpenConnect();
        await Task.Delay(4000);
        Check(Shown<ConnectWindow>().IsVisible, "The Connect window opens");
        Console.WriteLine("Pictures are in " + pictures);
    }

    // MARK: Writing in a browser

    private static async Task Browser(LassoHost host, string name)
    {
        string Under(Environment.SpecialFolder folder, string path) => Path.Combine(Environment.GetFolderPath(folder), path);
        var program = (name == "chrome"
            ? new[] { Under(Environment.SpecialFolder.ProgramFiles, "Google/Chrome/Application/chrome.exe"), Under(Environment.SpecialFolder.LocalApplicationData, "Google/Chrome/Application/chrome.exe") }
            : [Under(Environment.SpecialFolder.ProgramFilesX86, "Microsoft/Edge/Application/msedge.exe"), Under(Environment.SpecialFolder.ProgramFiles, "Microsoft/Edge/Application/msedge.exe")])
            .FirstOrDefault(File.Exists) ?? throw new FileNotFoundException("Install " + name + " to run this check.");
        var title = "Lasso browser check " + Guid.NewGuid().ToString("N");
        var free = new TcpListener(IPAddress.Loopback, 0);
        free.Start();
        var origin = $"http://127.0.0.1:{((IPEndPoint)free.LocalEndpoint).Port}/";
        free.Stop();
        using var server = new HttpListener();
        server.Prefixes.Add(origin);
        server.Start();
        var page = Encoding.UTF8.GetBytes($"<!doctype html><title>{title}</title><style>body{{font:18px Segoe UI;padding:70px}}textarea,input,div[contenteditable]{{display:block;font:18px Segoe UI;width:650px;min-height:60px;margin:25px}}</style><textarea aria-label='Test textarea' autofocus></textarea><input aria-label='Test input'><div contenteditable='true' role='textbox' aria-label='Test rich editor'></div>");
        var serving = Task.Run(async () =>
        {
            while (server.IsListening)
            {
                HttpListenerContext request;
                try { request = await server.GetContextAsync(); } catch (Exception error) when (error is HttpListenerException or ObjectDisposedException or InvalidOperationException) { break; }
                request.Response.ContentType = "text/html; charset=utf-8";
                try { await request.Response.OutputStream.WriteAsync(page); } catch (HttpListenerException) { } finally { request.Response.Close(); }
            }
        });
        var info = new ProcessStartInfo(program) { UseShellExecute = false };
        foreach (var flag in new[] { "--user-data-dir=" + Path.Combine(work, "browser"), "--no-first-run", "--no-default-browser-check", "--force-renderer-accessibility", "--disable-background-networking", "--disable-sync", "--app=" + origin }) info.ArgumentList.Add(flag);
        using var browser = Process.Start(info)!;
        using var reader = new AutomationReader();
        try
        {
            var window = IntPtr.Zero;
            await Until(() =>
            {
                foreach (var process in Process.GetProcessesByName(Path.GetFileNameWithoutExtension(program))) using (process) if (process.MainWindowTitle.Contains(title)) window = process.MainWindowHandle;
                return window != IntPtr.Zero;
            }, 25);
            Check(window != IntPtr.Zero, "The test page opened");
            var assistant = Inside<Assistant>(host, "assistant");
            Check(await Until(() => assistant.Enabled, 5), "Suggestions are on");
            CardState Card() => Inside<CardState>(assistant, "view");
            foreach (var field in new[] { "Test textarea", "Test input", "Test rich editor" })
            {
                SetForegroundWindow(window);
                await Task.Delay(300);
                var element = await Task.Run(() => AutomationElement.FromHandle(window).FindFirst(TreeScope.Descendants, new PropertyCondition(AutomationElement.NameProperty, field)));
                Check(element != null, field + " can be reached");
                if (element == null) continue;
                await Task.Run(element.SetFocus);
                await Task.Delay(300);
                foreach (var letter in "The main span is ") { Type(letter); await Task.Delay(25); }
                var offered = await Until(() => Card() is { Popup: CardPopup.Suggestions, Rows.Count: > 0 }, 15);
                Check(offered, field + " shows suggestions for what was typed");
                if (!offered) continue;
                Check(Card().Rows.Any(row => row.InsertText.Contains("184")), field + " offers the value in the files");
                await Task.Delay(3000);
                Check(Card().Popup == CardPopup.Suggestions, field + " keeps its card while nothing is typed");
                var expected = Card().Rows[Card().Selected].InsertText;
                Press(0x09); // Tab
                AutomationReader.Snapshot? after = null;
                for (var tries = 0; tries < 40 && after?.Before.Contains(expected) != true; tries++) { await Task.Delay(150); after = await reader.CaptureAsync(CancellationToken.None); }
                Check(after?.Before.TrimEnd() == "The main span is " + expected.TrimEnd(), $"{field} holds the words typed and the suggestion once (has “{after?.Before}”, took “{expected}”)");
                Check(await Until(() => Inside<HighlightLayer>(assistant, "highlights").Phrases.Any(), 10), field + " marks the linked words");
                Press(0x1B); // Escape
                await Task.Delay(400);
            }
        }
        finally
        {
            server.Stop();
            if (!browser.HasExited) browser.Kill(true);
            await serving;
        }
    }

    // MARK: Real keystrokes, which the keyboard hook hears as a person's

    [StructLayout(LayoutKind.Sequential)] private struct KeyInput { public ushort Key, Scan; public uint Flags, Time; public UIntPtr Extra; }
    [StructLayout(LayoutKind.Explicit, Size = 40)] private struct Input { [FieldOffset(0)] public uint Type; [FieldOffset(8)] public KeyInput Key; }
    [DllImport("user32.dll", SetLastError = true)] private static extern uint SendInput(uint count, Input[] inputs, int size);
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] private static extern short VkKeyScanW(char letter);
    private static Input Stroke(ushort key, bool up) => new() { Type = 1, Key = new() { Key = key, Flags = up ? 2u : 0 } };
    private static void Press(ushort key) => SendInput(2, [Stroke(key, false), Stroke(key, true)], Marshal.SizeOf<Input>());
    private static void Type(char letter)
    {
        var code = VkKeyScanW(letter);
        var (key, shift) = ((ushort)(code & 0xFF), (code & 0x100) != 0);
        Input[] strokes = shift ? [Stroke(0x10, false), Stroke(key, false), Stroke(key, true), Stroke(0x10, true)] : [Stroke(key, false), Stroke(key, true)];
        SendInput((uint)strokes.Length, strokes, Marshal.SizeOf<Input>());
    }
}
