using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Reflection;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Media.Imaging;
using System.Windows.Shapes;
using System.Windows.Threading;
using Lasso.Windows.Assist;
using Lasso.Windows.Core;
using Lasso.Windows.Ui;
using Microsoft.Win32;
using Path = System.IO.Path;

namespace Lasso.Windows;

internal enum SettingsPage { Home, Profile, General, TabInserts, Apps, AiRecord, WordDocuments, Unrecorded, Shortcuts, ShortcutSection, Advanced }

/// <summary>Settings as a list of pages, each opening the next. Mirrors SettingsWindow and SettingsPanes.</summary>
internal sealed class SettingsWindow : Window
{
    private readonly LassoHost host;
    private readonly Grid stage = new() { ClipToBounds = true };
    private readonly Border bar = new() { Height = 44, Padding = new(14, 0, 20, 0) };
    private readonly List<(SettingsPage Page, string? Section)> path = [];
    private readonly DispatcherTimer naming = new() { Interval = TimeSpan.FromSeconds(0.8) };
    private JsonElement? record;
    private string? name, pictureProblem;
    private bool busy;

    internal SettingsWindow(LassoHost host)
    {
        this.host = host;
        Title = "Settings";
        (Width, Height, MinWidth, MinHeight) = (496, 640, 420, 420);
        ResizeMode = ResizeMode.CanMinimize;
        WindowStartupLocation = WindowStartupLocation.CenterScreen;
        Icon = BitmapFrame.Create(new Uri("pack://application:,,,/Assets/lasso.ico"));
        var layout = new DockPanel();
        DockPanel.SetDock(bar, Dock.Top);
        layout.Children.Add(bar);
        layout.Children.Add(stage);
        Content = layout;
        Grouped.Dress(this);
        Closing += (_, e) => { if (host.IsQuitting) return; e.Cancel = true; SendName(); Hide(); };
        PreviewKeyDown += (_, e) =>
        {
            if (e.Key == Key.Escape && path.Count == 0) Close();
            else if (e.Key is Key.Escape or Key.BrowserBack || e.Key == Key.OemOpenBrackets && Keyboard.Modifiers == ModifierKeys.Control || e.SystemKey == Key.Left && Keyboard.Modifiers == ModifierKeys.Alt) Back();
            else return;
            e.Handled = true;
        };
        PreviewMouseDown += (_, e) => { if (e.ChangedButton == MouseButton.XButton1) Back(); };
        naming.Tick += (_, _) => SendName();
        host.Changed += Refresh;
        Theme.Changed += Refresh;
        Closed += (_, _) => { host.Changed -= Refresh; Theme.Changed -= Refresh; };
    }

    internal void Reveal(SettingsPage page)
    {
        if (page != SettingsPage.Home || !IsVisible)
        {
            path.Clear();
            if (page is SettingsPage.WordDocuments or SettingsPage.Unrecorded) path.Add((SettingsPage.AiRecord, null));
            if (page == SettingsPage.TabInserts) path.Add((SettingsPage.General, null));
            if (page != SettingsPage.Home) path.Add((page, null));
        }
        Build(0);
        Show();
        if (WindowState == WindowState.Minimized) WindowState = WindowState.Normal;
        Activate();
        LoadRecord();
        LoadPicture();
    }

    private (SettingsPage Page, string? Section) Current => path.Count > 0 ? path[^1] : (SettingsPage.Home, null);
    private static string TitleOf((SettingsPage Page, string? Section) at) => at.Page switch
    {
        SettingsPage.Home => "Settings", SettingsPage.TabInserts => "Tab Inserts", SettingsPage.AiRecord => "AI Record", SettingsPage.WordDocuments => "Word Documents",
        SettingsPage.Unrecorded => "Text With No Record", SettingsPage.ShortcutSection => at.Section ?? "Shortcuts", _ => at.Page.ToString(),
    };

    private void Open(SettingsPage page, string? section = null) { path.Add((page, section)); Build(1); }
    private void Back() { if (path.Count == 0) return; path.RemoveAt(path.Count - 1); Build(-1); }

    private void Refresh()
    {
        // The name being typed keeps its field and caret.
        if (!IsVisible || Keyboard.FocusedElement is TextBox && IsActive) return;
        Dispatcher.BeginInvoke(() => Build(0));
    }

    private void Build(int direction)
    {
        Background = LoopLook.Page;
        Title = TitleOf(Current);
        bar.Background = LoopLook.Page;
        bar.Child = null;
        if (path.Count > 0)
        {
            var parent = path.Count > 1 ? TitleOf(path[^2]) : "Settings";
            var row = new StackPanel { Orientation = Orientation.Horizontal, Children = { Theme.Icon("\uE76B", 10, LoopLook.Ink2), LoopLook.Text(" " + parent, 13.5, LoopLook.Ink2, FontWeights.Medium) } };
            var back = LoopLook.Clickable(row, Back, "Back to " + parent);
            (back.Padding, back.CornerRadius, back.HorizontalAlignment, back.VerticalAlignment, back.ToolTip) = (new(8, 4, 10, 5), new(14), HorizontalAlignment.Left, VerticalAlignment.Center, "Back (Alt+Left)");
            bar.Child = back;
        }
        var offset = direction == 0 && stage.Children.Count > 0 && stage.Children[^1] is ScrollViewer old ? old.VerticalOffset : 0;
        var body = new StackPanel { Margin = new(20, 2, 20, 28) };
        var heading = LoopLook.Text(Title, 26, weight: FontWeights.SemiBold);
        heading.FontFamily = Theme.Display;
        heading.Margin = new(4, 0, 4, 16);
        body.Children.Add(heading);
        foreach (var part in Page()) body.Children.Add(part);
        var page = new ScrollViewer { Content = body, VerticalScrollBarVisibility = ScrollBarVisibility.Auto, Focusable = false, Background = LoopLook.Page };
        stage.Children.Clear();
        stage.Children.Add(page);
        page.ScrollToVerticalOffset(offset);
        if (direction == 0 || Theme.ReducesMotion) return;
        var shift = new TranslateTransform();
        page.RenderTransform = shift;
        shift.BeginAnimation(TranslateTransform.XProperty, new DoubleAnimation(direction * 90, 0, TimeSpan.FromMilliseconds(260)) { EasingFunction = new CubicEase { EasingMode = EasingMode.EaseOut } });
        page.BeginAnimation(OpacityProperty, new DoubleAnimation(0, 1, TimeSpan.FromMilliseconds(180)));
    }

    private IEnumerable<UIElement> Page() => Current.Page switch
    {
        SettingsPage.Profile => Profile(), SettingsPage.General => General(), SettingsPage.TabInserts => TabInserts(), SettingsPage.Apps => Apps(), SettingsPage.AiRecord => AiRecord(),
        SettingsPage.WordDocuments => WordDocuments(), SettingsPage.Unrecorded => Unrecorded(), SettingsPage.Shortcuts => Shortcuts(), SettingsPage.ShortcutSection => ShortcutRows(Current.Section!),
        SettingsPage.Advanced => Advanced(), _ => Home(),
    };

    // MARK: Pages

    private IEnumerable<UIElement> Home()
    {
        if (!Launcher.IsOn) yield return Grouped.Group([Grouped.Row("Lasso can’t start at login", LoopLook.Button("Fix…", Launcher.Fix))], footer: Launcher.Note);
        yield return Grouped.Group([Grouped.Link(Faces.Me, () => Open(SettingsPage.Profile), leading: Faces.View(Faces.Me, 26, you: true), help: "Your picture, shown wherever Lasso shows you")]);
        var settings = HostSettings.Current;
        yield return Grouped.Group([
            Grouped.Link("General", () => Open(SettingsPage.General), leading: Grouped.Tile("\uE713", LoopLook.Lift, LoopLook.Ink)),
            Grouped.Link("Apps", () => Open(SettingsPage.Apps), Assistant.Apps.Summary, Grouped.Tile("\uF0E2", LoopLook.SkySoft, LoopLook.OnSky)),
            Grouped.Link("AI Record", () => Open(SettingsPage.AiRecord), settings.RecordOnly ? "Record Only" : settings.MarksAiText ? "On" : "Off", Grouped.Tile("\uE945", LoopLook.RopeSoft, LoopLook.OnSky)),
            Grouped.Link("Shortcuts", () => Open(SettingsPage.Shortcuts), leading: Grouped.Tile("\uE765", LoopLook.SageSoft, LoopLook.Forest)),
        ], inset: 52);
        yield return Grouped.Group([Grouped.Link("Advanced", () => Open(SettingsPage.Advanced), leading: Grouped.Tile("\uE9E9", LoopLook.Lift, LoopLook.Ink))]);
    }

    private IEnumerable<UIElement> Profile()
    {
        var face = Faces.View(Faces.Me, 88, you: true);
        face.HorizontalAlignment = HorizontalAlignment.Center;
        var named = LoopLook.Text(Faces.Me, 17, weight: FontWeights.SemiBold);
        (named.HorizontalAlignment, named.Margin) = (HorizontalAlignment.Center, new(0, 10, 0, 18));
        var top = new StackPanel { AllowDrop = true, Background = Brushes.Transparent, ToolTip = "Drop a picture here", Children = { face, named } };
        top.Drop += (_, e) => { if (e.Data.GetData(DataFormats.FileDrop) is string[] { Length: > 0 } files) UsePicture(files[0]); };
        yield return top;
        var rows = new List<UIElement> { Grouped.Link(Faces.Picture == null ? "Choose Picture…" : "Change Picture…", ChoosePicture) };
        if (Faces.Picture != null) rows.Add(Grouped.Press(Grouped.Row("Remove Picture", help: "Go back to your colour and letters"), RemovePicture, "Remove Picture"));
        yield return Grouped.Group(rows, footer: pictureProblem ?? "Shown for you in The Loop, Review Changes and Check a Document.");
    }

    private static readonly (InsertionMode Mode, string Title, string Explanation)[] Modes =
    [
        (InsertionMode.Plain, "Plain Text", "Tab inserts the source’s text. Ctrl+Shift+Enter still offers a share link."),
        (InsertionMode.Ask, "Ask Each Time", "Tab asks whether to insert plain text or a share link."),
        (InsertionMode.Share, "Share Link", "Tab opens the sharing options, then inserts a share link."),
    ];

    private IEnumerable<UIElement> General()
    {
        var settings = HostSettings.Current;
        var looks = new Segments(12, focusable: true);
        looks.Set(["Auto", "Light", "Dark"], (int)settings.Appearance);
        looks.Chosen += index => settings.Update(current => current.Appearance = (Appearance)index);
        var mode = Modes.First(mode => mode.Mode == settings.Insertion);
        yield return Grouped.Group([Grouped.Row("Appearance", looks), Grouped.Link("Tab Inserts", () => Open(SettingsPage.TabInserts), mode.Title, help: mode.Explanation)]);
        var swatches = new StackPanel { Orientation = Orientation.Horizontal };
        var chosen = settings.ColorOf(null);
        var ready = FolderColor.Presets.Select(preset => preset.Color).ToList();
        if (FolderColor.Parse(settings.LastCustomColor) is { } custom) ready.Add(custom);
        if (!ready.Contains(chosen)) ready.Add(chosen);
        foreach (var color in ready.Distinct()) swatches.Children.Add(ColorPalette.Swatch(color, 18, color == chosen, () => ColorPalette.Keep(null, color)));
        yield return Grouped.Group([Grouped.Row("Default Folder Colour", swatches)], footer: "For folders without a colour of their own.");
        yield return Grouped.Group([Grouped.Row("Feature Tips", LoopLook.Button("Show Again", host.ShowTipsAgain))], footer: "Short cards that show a feature the first time it would help.");
    }

    private IEnumerable<UIElement> TabInserts()
    {
        var chosen = HostSettings.Current.Insertion;
        yield return Grouped.Group(Modes.Select(mode => Grouped.Check(mode.Title, mode.Mode == chosen, () => HostSettings.Current.Update(settings => settings.Insertion = mode.Mode))), footer: Modes.First(mode => mode.Mode == chosen).Explanation);
    }

    private IEnumerable<UIElement> Apps()
    {
        var apps = Assistant.Apps.Listed.Select(id => (Id: id, Name: AppName(id))).OrderBy(app => app.Name, StringComparer.CurrentCultureIgnoreCase).ToArray();
        var rows = apps.Select(app => (UIElement)Grouped.Switch(app.Name, Assistant.Apps.Allows(app.Id), on => Allow(app.Id, on), app.Id, AppIcon(app.Id))).ToArray();
        yield return Grouped.Group(rows.Length > 0 ? rows : [Grouped.Row("Apps you type in show up here.", dim: true)], "Suggest while typing in", "Switched off, Lasso stays quiet there and reads nothing.", rows.Length > 0 ? 48 : 14);
        Border add = null!;
        var plus = Theme.Icon("\uE710", 12, LoopLook.SkyInk);
        plus.Width = 22;
        add = Grouped.Press(Grouped.Row("Add App…", leading: plus, help: "Switch suggestions off in an app you haven’t typed in yet."), () =>
        {
            var menu = new ContextMenu { PlacementTarget = add, Placement = System.Windows.Controls.Primitives.PlacementMode.Bottom };
            foreach (var app in RunningApps()) { var item = new MenuItem { Header = app.Name.Replace("_", "__"), Icon = AppIcon(app.Id, 16) }; item.Click += (_, _) => Allow(app.Id, false); menu.Items.Add(item); }
            if (menu.Items.Count > 0) menu.Items.Add(new Separator());
            var choose = new MenuItem { Header = "Choose…" };
            choose.Click += (_, _) => ChooseApp();
            menu.Items.Add(choose);
            menu.IsOpen = true;
        }, "Add App…");
        yield return Grouped.Group([add]);
    }

    private IEnumerable<UIElement> AiRecord()
    {
        var settings = HostSettings.Current;
        yield return Grouped.Group([
            Grouped.Switch("AI-Written Text", settings.MarksAiText, on => settings.Update(current => current.MarksAiText = on), "Brackets in each AI’s colour around what ChatGPT, Claude and others wrote, from Lasso’s records. Hover one to see who wrote it and why."),
            Grouped.Switch("Copies From AI Apps", settings.RemembersAiCopies, on => settings.Update(current => current.RemembersAiCopies = on), "Text copied in an AI’s app or website is marked where you paste it. Copies from other apps are never read."),
            Grouped.Switch("AI Coding Tools", settings.RecordsCodingTools, on => { settings.Update(current => current.RecordsCodingTools = on); TerminalCommand.ApplyHooks(on); },
                "Lasso adds its hook to Claude Code, Codex, Gemini CLI, Antigravity, Cursor and Copilot CLI, so what they write into your folders is recorded."),
        ], "Mark in other apps");
        if (record is not { } kept) yield break;
        var on = new[] { "unverified", "pastedAtOnce", "chatgptLinks" }.Count(key => kept.Bool(key) != false);
        yield return Grouped.Group([
            Grouped.Link("Word Documents", () => Open(SettingsPage.WordDocuments), kept.Bool("carry") != false ? "On" : "Off"),
            Grouped.Link("Text With No Record", () => Open(SettingsPage.Unrecorded), on switch { 0 => "Off", 3 => "All On", _ => $"{on} On" }),
        ]);
        yield return Grouped.Group([Grouped.Switch("Record Only", kept.Bool("recordOnly") == true, only => { ChangeRecord("recordOnly", only); settings.Update(current => current.RecordOnly = only); },
            "Lasso keeps recording what ChatGPT, Claude and others write and signs your Word documents, but suggests nothing and indexes nothing for suggestions.")], footer: "Record AI writing, with no suggestions.");
    }

    private IEnumerable<UIElement> WordDocuments()
    {
        var carries = record?.Bool("carry") != false;
        yield return Grouped.Group([
            Grouped.Switch("Carry the AI Record", carries, on => ChangeRecord("carry", on), "Once you close a Word document with AI-written parts, Lasso writes which parts an AI wrote into the file, signed by your Lasso."),
            Grouped.Switch("Include Prompts", record?.Bool("includePrompts") == true, on => ChangeRecord("includePrompts", on), "Off, the record says which AI wrote each part but not what it was asked.", enabled: carries),
        ], footer: "Signed into each Word file you close, so anyone with Lasso sees who wrote what.");
        var field = new TextBox { Text = name ?? record?.Str("name") ?? "", Width = 220, IsEnabled = carries, FontSize = 13, TextAlignment = TextAlignment.Right, BorderThickness = new(0, 0, 0, 1), BorderBrush = LoopLook.Line, Background = Brushes.Transparent, Foreground = LoopLook.Ink, CaretBrush = LoopLook.Ink, Padding = new(0, 3, 0, 3) };
        System.Windows.Automation.AutomationProperties.SetName(field, "Signed As");
        field.TextChanged += (_, _) => { name = field.Text; naming.Stop(); naming.Start(); };
        yield return Grouped.Group([Grouped.Row("Signed As", field, help: "Your name")], footer: "Shown to the people you send documents to.");
    }

    private IEnumerable<UIElement> Unrecorded()
    {
        UIElement Dot(uint color) => new Ellipse { Width = 9, Height = 9, Fill = Theme.Solid(color) };
        Border Choice(string title, string key, uint color, string help) => Grouped.Switch(title, record?.Bool(key) != false, on => ChangeRecord(key, on), help, Dot(color));
        yield return Grouped.Group([
            Choice("Added Without Lasso", "unverified", 0xFF8E8E93, "Grey brackets around words added to a Word document on a computer with no Lasso running. Nothing recorded whether a person or an AI wrote them."),
            Choice("Pasted All at Once", "pastedAtOnce", 0xFFE0A030, "Amber brackets around a block of words that appeared between two saves faster than anyone types."),
            Choice("Links ChatGPT Cited", "chatgptLinks", 0xFF10A37F, "ChatGPT adds utm_source=chatgpt.com to the links in its answers. A link that still carries it is bracketed in ChatGPT’s colour."),
        ], footer: "Brackets for text no AI record explains.", inset: 35);
    }

    private static readonly Lazy<ShortcutSection[]> Catalog = new(() =>
    {
        try { using var json = JsonDocument.Parse(File.ReadAllText(Path.Combine(ServerProcess.AppFolder, "public", "shortcuts.json"))); return ShortcutCatalog.Windows(json.RootElement); }
        catch (Exception error) when (error is IOException or JsonException or UnauthorizedAccessException) { HostPaths.Log("Shortcuts: " + error.Message); return []; }
    });

    private IEnumerable<UIElement> Shortcuts()
    {
        if (Catalog.Value.Length == 0) { yield return Grouped.Group([Grouped.Row("Lasso couldn’t read its shortcuts.")], footer: "Installing Lasso again restores it."); yield break; }
        foreach (var section in Catalog.Value.Where(section => !section.Advanced)) yield return Grouped.Group(Keys(section), section.Title);
        var more = Catalog.Value.Where(section => section.Advanced).ToArray();
        if (more.Length > 0) yield return Grouped.Group(more.Select(section => Grouped.Link(section.Title, () => Open(SettingsPage.ShortcutSection, section.Title), section.Rows.Count.ToString())), "More");
    }

    private static IEnumerable<UIElement> ShortcutRows(string title)
    {
        if (Catalog.Value.FirstOrDefault(section => section.Title == title) is { } section) yield return Grouped.Group(Keys(section), footer: section.Note);
    }

    private static IEnumerable<UIElement> Keys(ShortcutSection section) => section.Rows.Select(row => Grouped.Row(row.Action, new Border
    {
        Background = LoopLook.Raise, BorderBrush = LoopLook.Line, BorderThickness = new(1), CornerRadius = new(6), Padding = new(7, 2, 7, 3), Child = LoopLook.Text(row.Keys, 12, LoopLook.Ink2, FontWeights.Medium),
    }, wrap: true));

    private IEnumerable<UIElement> Advanced()
    {
        var terminal = TerminalCommand.State;
        var control = terminal switch
        {
            CommandState.Installed => LoopLook.Button("Remove", () => { TerminalCommand.Remove(); Build(0); }),
            CommandState.Absent => LoopLook.Button("Install", () => { TerminalCommand.Install(); Build(0); }),
            CommandState.Other => Grouped.Value("In Use"),
            _ => null,
        };
        var rows = new List<UIElement> { Grouped.Row("Start at Login", Launcher.IsOn ? Grouped.Value("On") : LoopLook.Button("Open Startup Apps…", Launcher.Fix), help: Launcher.Note) };
        if (control != null) rows.Add(Grouped.Row("Terminal Command", control, help: TerminalCommand.Note));
        yield return Grouped.Group(rows);
        yield return Grouped.Group([Grouped.Row("Version", Grouped.Value(typeof(App).Assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion.Split('+')[0] ?? "")),
            Grouped.Link("Open Log Folder", () => SourceOpener.OpenFolder(HostPaths.Logs))]);
    }

    // MARK: The AI record, kept by the server

    private async void LoadRecord()
    {
        if (host.Api is not { } api) return;
        try { record = await api.GetAsync("api/ai-record"); Refresh(); }
        catch (Exception error) when (LassoApi.IsExpected(error)) { }
    }

    private async void ChangeRecord(string key, object value)
    {
        if (host.Api is not { } api) return;
        try { record = await api.SendAsync(HttpMethod.Put, "api/ai-record", new Dictionary<string, object> { [key] = value }); }
        catch (Exception error) when (LassoApi.IsExpected(error)) { HostPaths.Log("AI record: " + error.Message); }
        Refresh();
    }

    private void SendName() { naming.Stop(); if (name is not { } typed) return; name = null; ChangeRecord("name", typed); }

    // MARK: Picture

    private async void LoadPicture()
    {
        if (host.Api is not { } api) return;
        try { Faces.Picture = Decode(await api.BytesAsync("api/account/picture")); }
        catch (ApiException error) when (error.Status == 404) { Faces.Picture = null; }
        catch (Exception error) when (LassoApi.IsExpected(error) || error is NotSupportedException or FileFormatException) { return; }
        Refresh();
    }

    private static BitmapSource Decode(byte[] bytes)
    {
        var picture = BitmapFrame.Create(new MemoryStream(bytes), BitmapCreateOptions.PreservePixelFormat, BitmapCacheOption.OnLoad);
        picture.Freeze();
        return picture;
    }

    private void ChoosePicture()
    {
        var picker = new OpenFileDialog { Title = "Choose a picture for your profile", Filter = "Pictures|*.png;*.jpg;*.jpeg;*.bmp;*.gif;*.tif;*.tiff;*.heic;*.webp" };
        if (picker.ShowDialog(this) == true) UsePicture(picker.FileName);
    }

    private async void UsePicture(string file)
    {
        if (busy || host.Api is not { } api) return;
        busy = true;
        pictureProblem = null;
        try
        {
            var picture = Decode(await File.ReadAllBytesAsync(file));
            var side = Math.Min(picture.PixelWidth, picture.PixelHeight);
            var square = new CroppedBitmap(picture, new((picture.PixelWidth - side) / 2, (picture.PixelHeight - side) / 2, side, side));
            var shrink = Math.Min(1, 512.0 / side);
            var encoder = new PngBitmapEncoder();
            encoder.Frames.Add(BitmapFrame.Create(new TransformedBitmap(square, new ScaleTransform(shrink, shrink))));
            using var png = new MemoryStream();
            encoder.Save(png);
            await api.PutBytesAsync("api/account/picture", png.ToArray(), "image/png");
            Faces.Picture = Decode(png.ToArray());
        }
        catch (Exception error) when (LassoApi.IsExpected(error) && error is not IOException) { pictureProblem = error.Message; }
        catch (Exception error) when (error is IOException or NotSupportedException or ArgumentException or UnauthorizedAccessException or System.Runtime.InteropServices.COMException) { pictureProblem = "Lasso couldn’t read that picture."; }
        busy = false;
        Build(0);
    }

    private async void RemovePicture()
    {
        if (busy || host.Api is not { } api) return;
        try { await api.SendAsync(HttpMethod.Delete, "api/account/picture"); (Faces.Picture, pictureProblem) = (null, null); }
        catch (Exception error) when (LassoApi.IsExpected(error)) { pictureProblem = error.Message; }
        Build(0);
    }

    // MARK: Apps

    private static string AppName(string id)
    {
        if (HostSettings.Current.AppPaths.TryGetValue(id, out var file) && File.Exists(file) && FileVersionInfo.GetVersionInfo(file).FileDescription is { Length: > 0 } described) return described;
        var plain = Path.GetFileNameWithoutExtension(id);
        return plain.Length > 0 ? char.ToUpperInvariant(plain[0]) + plain[1..] : id;
    }

    private static UIElement AppIcon(string id, double size = 22)
    {
        if (HostSettings.Current.AppPaths.TryGetValue(id, out var file) && File.Exists(file))
        {
            using var icon = System.Drawing.Icon.ExtractAssociatedIcon(file);
            if (icon != null) return new Image { Width = size, Height = size, Source = System.Windows.Interop.Imaging.CreateBitmapSourceFromHIcon(icon.Handle, Int32Rect.Empty, BitmapSizeOptions.FromEmptyOptions()) };
        }
        return new Border { Width = size, Height = size, Child = Theme.Icon("\uE737", size * 0.7, LoopLook.Ink3) };
    }

    private static void Allow(string id, bool on)
    {
        Assistant.Apps.SetAllowed(id, on);
        HostSettings.Current.Update(settings => (settings.AppsListed, settings.AppsOff) = ([.. Assistant.Apps.Listed], [.. Assistant.Apps.Off]));
    }

    private static (string Id, string Name)[] RunningApps()
    {
        var found = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var process in Process.GetProcesses())
        {
            using (process)
            {
                try { if (process.MainWindowHandle != IntPtr.Zero && process.Id != Environment.ProcessId && process.MainModule?.FileName is { } file) found.TryAdd(Path.GetFileName(file).ToLowerInvariant(), file); }
                catch (Exception error) when (error is Win32Exception or InvalidOperationException) { } // Another person's app, or one that just closed.
            }
        }
        foreach (var listed in Assistant.Apps.Listed) found.Remove(listed);
        foreach (var (id, file) in found) HostSettings.Current.AppPaths.TryAdd(id, file);
        return found.Keys.Select(id => (id, AppName(id))).OrderBy(app => app.Item2, StringComparer.CurrentCultureIgnoreCase).ToArray();
    }

    private void ChooseApp()
    {
        var picker = new OpenFileDialog { Title = "Choose an App", Filter = "Apps|*.exe", Multiselect = true, InitialDirectory = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles) };
        if (picker.ShowDialog(this) != true) return;
        foreach (var file in picker.FileNames) { var id = Path.GetFileName(file).ToLowerInvariant(); HostSettings.Current.AppPaths[id] = file; Allow(id, false); }
    }
}
