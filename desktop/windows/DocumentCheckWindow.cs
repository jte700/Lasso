using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Shapes;
using Lasso.Windows.Assist;
using Lasso.Windows.Core;
using Lasso.Windows.Ui;
using Microsoft.Web.WebView2.Core;
using Microsoft.Win32;
using Path = System.IO.Path;

namespace Lasso.Windows;

/// <summary>
/// Check a Document: drop files or a folder, and see who wrote each part, one report or a sortable table of them.
/// Mirrors DocumentCheckWindowController and DocumentCheckRootView.
/// </summary>
internal sealed class DocumentCheckWindow : Window
{
    private enum Phase { Waiting, Checking, Failed, Done }
    private readonly LassoHost host;
    private readonly LassoApi api;
    private readonly Border head = new() { Padding = new(22, 14, 18, 10) }, page = new(), outline = new() { BorderThickness = new(2), CornerRadius = new(14), Margin = new(8), IsHitTestVisible = false, Visibility = Visibility.Collapsed };
    private readonly Dictionary<string, LoopChange> changes = [];
    private readonly HashSet<string> openEvents = [], openChanges = [];
    private CancellationTokenSource? asking;
    private Phase phase = Phase.Waiting;
    private string? problem;
    private string[] checkedPaths = [];
    private CheckResult? result;
    private CheckReport? opened;
    private CheckReport? chosen;
    private CheckColumn sort = CheckColumn.Name;
    private bool ascending = true, activityTab, saving;
    private ScrollViewer? scroll;

    internal DocumentCheckWindow(LassoHost host, LassoApi api)
    {
        LoopLook.Forced = true;
        (this.host, this.api) = (host, api);
        (Title, Width, Height, MinWidth, MinHeight, WindowStartupLocation, AllowDrop) = ("Check a Document", 900, 660, 640, 460, WindowStartupLocation.CenterScreen, true);
        if (HostSettings.Current.CheckPlace is [var left, var top, var width, var height] && Fits(new(left, top, width, height)))
            (WindowStartupLocation, Left, Top, Width, Height) = (WindowStartupLocation.Manual, left, top, width, height);
        Grouped.Dress(this);
        Resources.Add(typeof(System.Windows.Controls.Primitives.ScrollBar), LoopScroll.Style);
        outline.BorderBrush = Theme.Solid(AgentStyle.Person.Wpf());
        DockPanel.SetDock(head, Dock.Top);
        Content = new Grid { Children = { new DockPanel { Children = { head, page } }, outline } };
        Activated += (_, _) => LoopLook.Forced = true;
        Deactivated += (_, _) => LoopLook.Forced = null;
        // A file held over the window outlines the page in the person's colour.
        void Over(DragEventArgs e) { var files = e.Data.GetDataPresent(DataFormats.FileDrop); (e.Effects, e.Handled) = (files ? DragDropEffects.Copy : DragDropEffects.None, true); outline.Visibility = files ? Visibility.Visible : Visibility.Collapsed; }
        PreviewDragEnter += (_, e) => Over(e);
        PreviewDragOver += (_, e) => Over(e);
        PreviewDragLeave += (_, _) => outline.Visibility = Visibility.Collapsed;
        PreviewDrop += (_, e) => { outline.Visibility = Visibility.Collapsed; e.Handled = true; if (e.Data.GetData(DataFormats.FileDrop) is string[] files) Check(files); };
        PreviewKeyDown += Pressed;
        Closing += (_, _) => { if (RestoreBounds is { IsEmpty: false } place) { HostSettings.Current.CheckPlace = [place.Left, place.Top, place.Width, place.Height]; HostSettings.Current.Save(); } };
        Closed += (_, _) => { asking?.Cancel(); LoopLook.Forced = null; };
        Draw();
    }

    private static bool Fits(Rect place) => place.Width >= 640 && place.Height >= 460 && Rect.Intersect(new(SystemParameters.VirtualScreenLeft, SystemParameters.VirtualScreenTop, SystemParameters.VirtualScreenWidth, SystemParameters.VirtualScreenHeight), place) is { IsEmpty: false, Width: > 200, Height: > 100 };

    internal void Reveal(string[]? paths = null)
    {
        Show();
        if (WindowState == WindowState.Minimized) WindowState = WindowState.Normal;
        Activate();
        if (paths is { Length: > 0 }) Check(paths);
    }

    private void Pressed(object sender, KeyEventArgs e)
    {
        var held = Keyboard.Modifiers;
        if (e.Key == Key.F5 || e.Key == Key.R && held == ModifierKeys.Control) Again();
        else if (e.Key == Key.O && held == ModifierKeys.Control) ChooseFiles();
        else if (e.Key == Key.W && held == ModifierKeys.Control) Close();
        else if (e.Key == Key.Escape && opened != null) Open(null);
        else if (Table && opened == null && e.Key is Key.Down or Key.Up && Table && opened == null)
        {
            var rows = Rows;
            var at = Array.IndexOf(rows, chosen);
            chosen = rows[Math.Clamp(at + (e.Key == Key.Down ? 1 : -1), 0, rows.Length - 1)];
            Draw(keep: true);
        }
        else if (Table && opened == null && e.Key == Key.Enter && chosen != null) Open(chosen);
        else return;
        e.Handled = true;
    }

    // MARK: Checking

    private bool Table => phase == Phase.Done && result?.Files.Length > 1;
    private CheckReport? Shown => phase != Phase.Done ? null : result?.Files.Length == 1 ? result.Files[0] : opened;
    private CheckReport[] Rows => CheckResult.Sorted(result?.Files ?? [], sort, ascending);

    private async void Check(string[] paths, string? reopen = null)
    {
        paths = [.. paths.Where(path => !string.IsNullOrWhiteSpace(path)).Distinct(StringComparer.OrdinalIgnoreCase)];
        if (paths.Length == 0) return;
        asking?.Cancel();
        var asked = asking = new();
        (checkedPaths, opened, chosen, phase) = (paths, null, null, Phase.Checking);
        openEvents.Clear();
        openChanges.Clear();
        Draw();
        try
        {
            // A folder of documents is read on the spot.
            var answer = CheckResult.Read(await api.PostAsync("api/provenance/check", new { paths }, asked.Token, 120));
            if (asked != asking) return;
            (result, phase, problem) = (answer, answer.Files.Length == 0 ? Phase.Failed : Phase.Done, "There is no document Lasso can read there.");
            opened = answer.Files.FirstOrDefault(file => file.Path == reopen);
            activityTab = Shown?.Activity.Length > 0;
        }
        catch (Exception error) when (LassoApi.IsExpected(error))
        {
            if (asked != asking || asked.IsCancellationRequested) return;
            (phase, problem) = (Phase.Failed, error is ApiException ? error.Message : "Lasso’s server could not be reached.");
        }
        Draw();
    }
    private void Again() { if (phase == Phase.Done && checkedPaths.Length > 0) Check(checkedPaths, opened?.Path); }

    private void ChooseFiles() { var picker = new OpenFileDialog { Title = "Choose Documents to Check", Multiselect = true }; if (picker.ShowDialog(this) == true) Check(picker.FileNames); }
    private void ChooseFolder() { var picker = new OpenFolderDialog { Title = "Choose a Folder of Documents to Check", Multiselect = true }; if (picker.ShowDialog(this) == true) Check(picker.FolderNames); }

    /// <summary>A report opens on what happened to the file when anything did.</summary>
    private void Open(CheckReport? report)
    {
        (opened, activityTab) = (report, report?.Activity.Length > 0);
        openEvents.Clear();
        openChanges.Clear();
        Draw();
    }

    // MARK: Drawing

    private void Draw(bool keep = false)
    {
        using var dark = LoopLook.As(true);
        var at = keep ? scroll?.VerticalOffset ?? 0 : 0;
        scroll = null;
        DrawHead();
        page.Child = phase switch
        {
            Phase.Waiting => DropZone(null),
            Phase.Checking => LoopParts.Loading(checkedPaths.Length == 1 ? "Checking…" : $"Checking {checkedPaths.Length} items…"),
            Phase.Failed => DropZone(problem),
            _ => Shown is { } report ? Scrolled(new Border { Child = Report(report), Padding = new(22, 8, 22, 30), MaxWidth = 1040, HorizontalAlignment = HorizontalAlignment.Stretch }) : DrawTable(),
        };
        if (scroll is { } now && at > 0) now.Loaded += (_, _) => now.ScrollToVerticalOffset(at);
    }
    private ScrollViewer Scrolled(UIElement content) => scroll = new() { Content = content, VerticalScrollBarVisibility = ScrollBarVisibility.Auto, Focusable = false };

    private void DrawHead()
    {
        var left = new List<FrameworkElement>();
        if (Table && opened != null) left.Add(LoopLook.Button("All Documents", () => Open(null), glyph: "\uE76B"));
        left.Add(LoopParts.Down(1, LoopLook.Text("Check a Document", 16, weight: FontWeights.SemiBold), Table && opened == null ? LoopLook.Text(result!.TableNote, 12, LoopLook.Ink3) : null));
        var right = new List<FrameworkElement>();
        if (Shown is { Supported: true } report) { var export = LoopLook.Button(saving ? "Saving…" : "Export PDF", () => Export(report), glyph: "\uE896"); export.IsEnabled = !saving; right.Add(export); }
        if (phase == Phase.Done && checkedPaths.Length > 0) { var again = LoopLook.Button("Refresh", Again, glyph: "\uE72C"); again.ToolTip = "Check the same documents again (Ctrl+R)"; right.Add(again); }
        if (phase != Phase.Waiting) right.Add(LoopParts.MenuButton("Choose…", () => [new("Documents…", ChooseFiles, Keys: "Ctrl+O"), new("A Folder…", ChooseFolder)], "Check other documents", glyph: "\uE8B7"));
        head.Child = LoopParts.Row(left, null, right, 10);
    }

    private UIElement DropZone(string? note)
    {
        var mark = Theme.Icon("\uE9D5", 34, LoopLook.Sky);
        var title = LoopLook.Text("Drop a file or folder here", 19, weight: FontWeights.SemiBold);
        var words = LoopLook.Text("Lasso reports how much of it each AI, the author and unrecorded text hold, from the record it carries and what the file says of itself. Nothing is sent anywhere.", 13, LoopLook.Ink2, wrap: true);
        (words.MaxWidth, words.TextAlignment) = (430, TextAlignment.Center);
        var problemText = note == null ? null : LoopLook.Text(note, 13, LoopParts.Busy, FontWeights.Medium, true);
        if (problemText != null) (problemText.MaxWidth, problemText.TextAlignment) = (430, TextAlignment.Center);
        var buttons = LoopParts.Across(8, LoopLook.Button("Choose Documents…", ChooseFiles, true), LoopLook.Button("Choose a Folder…", ChooseFolder));
        var stack = LoopParts.Down(14, mark, title, words, problemText, buttons);
        foreach (FrameworkElement part in stack.Children) part.HorizontalAlignment = HorizontalAlignment.Center;
        (stack.HorizontalAlignment, stack.VerticalAlignment) = (HorizontalAlignment.Center, VerticalAlignment.Center);
        return new Grid { Margin = new(22, 6, 22, 22), Children = { new Rectangle { RadiusX = 16, RadiusY = 16, Stroke = Theme.Solid(0x38F6F4EC), StrokeThickness = 1.4, StrokeDashArray = [5, 4] }, stack } };
    }

    private static FrameworkElement Bar(CheckReport report, double height)
    {
        var bar = new Grid { Height = height };
        foreach (var share in report.Shares)
        {
            bar.ColumnDefinitions.Add(new() { Width = new(Math.Max(0.004, share.Share), GridUnitType.Star), MinWidth = 2 });
            var part = new Rectangle { Fill = Theme.Solid(share.Color.Wpf()), Margin = new(bar.Children.Count == 0 ? 0 : 2, 0, 0, 0), ToolTip = $"{share.Label}, {CheckReport.Percent(share.Share)}" };
            Grid.SetColumn(part, bar.Children.Count);
            bar.Children.Add(part);
        }
        var left = 1 - report.Shares.Sum(share => share.Share);
        if (left > 0.001) bar.ColumnDefinitions.Add(new() { Width = new(left, GridUnitType.Star) });
        var frame = new Border { Child = bar, Background = LoopLook.Line, Height = height };
        frame.SizeChanged += (_, e) => frame.Clip = new RectangleGeometry(new(0, 0, e.NewSize.Width, height), height / 2, height / 2);
        return frame;
    }

    // MARK: The table

    private static readonly (string Title, CheckColumn? Column, double Width)[] Columns = [("Document", CheckColumn.Name, 0), ("Signed by", CheckColumn.Signer, 130), ("AI", CheckColumn.AiShare, 72), ("No record", CheckColumn.NoRecordShare, 88), ("Pasted blocks", CheckColumn.PastedBlocks, 108), ("Shares", null, 160)];
    private static Grid Cells(params UIElement?[] cells)
    {
        var grid = new Grid();
        for (var index = 0; index < cells.Length; index++)
        {
            grid.ColumnDefinitions.Add(new() { Width = Columns[index].Width == 0 ? new(1, GridUnitType.Star) : new(Columns[index].Width) });
            if (cells[index] is not FrameworkElement cell) continue;
            (cell.VerticalAlignment, cell.Margin) = (VerticalAlignment.Center, new(0, 0, 12, 0));
            Grid.SetColumn(cell, index);
            grid.Children.Add(cell);
        }
        return grid;
    }

    private UIElement DrawTable()
    {
        var panel = new DockPanel { Margin = new(22, 0, 22, 12) };
        var titles = Cells([.. Columns.Select(column => column.Column is not { } by ? (UIElement)LoopLook.Text(column.Title, 12, LoopLook.Ink3, FontWeights.Medium)
            : LoopLook.Clickable(LoopParts.Across(5, LoopLook.Text(column.Title, 12, sort == by ? LoopLook.Ink : LoopLook.Ink3, FontWeights.Medium), sort == by ? Theme.Icon(ascending ? "\uE70E" : "\uE70D", 8, LoopLook.Ink2) : null),
                () => { (ascending, sort) = (sort != by || !ascending, by); Draw(); }, $"Sort by {column.Title}"))]);
        var top = new Border { Child = titles, Padding = new(6, 4, 0, 6), BorderBrush = LoopLook.Line, BorderThickness = new(0, 0, 0, 1) };
        DockPanel.SetDock(top, Dock.Top);
        panel.Children.Add(top);
        var rows = new StackPanel { Margin = new(0, 4, 0, 0) };
        foreach (var report in Rows)
        {
            var read = report is { Supported: true, IsMissing: false };
            var name = LoopParts.Row([TypeIcon.View(LoopFormat.Extension(report.Name), 18)], LoopParts.Down(1, Cut(report.Name, 13, LoopLook.Ink, FontWeights.Medium), read ? null : Cut(report.Summary, 11.5, LoopLook.Ink3)), gap: 9);
            string Share(double value) => read ? CheckReport.Percent(value) : "–";
            var cells = Cells(name, Cut(report.Signer.Column, 12.5, LoopLook.Ink2), LoopLook.Text(Share(report.AiShare), 12.5, LoopLook.Ink2), LoopLook.Text(Share(report.NoRecordShare), 12.5, LoopLook.Ink2), LoopLook.Text(read ? LoopFormat.Count(report.PastedBlocks) : "–", 12.5, LoopLook.Ink2), report.Shares.Length == 0 ? null : Bar(report, 8));
            var row = LoopLook.Clickable(cells, () => { chosen = report; Open(report); }, report.Path, report == chosen);
            (row.Padding, row.MinHeight, row.ToolTip) = (new(6, 7, 0, 7), 42, report.Path);
            row.MouseRightButtonUp += (_, e) => { e.Handled = true; LoopMenu.Show(row, [new("Show Report", () => Open(report))], System.Windows.Controls.Primitives.PlacementMode.MousePoint); };
            rows.Children.Add(row);
        }
        panel.Children.Add(Scrolled(rows));
        return panel;
    }
    private static TextBlock Cut(string text, double size, Brush ink, FontWeight? weight = null) { var words = LoopLook.Text(text, size, ink, weight); words.TextTrimming = TextTrimming.CharacterEllipsis; return words; }

    // MARK: One report

    private UIElement Report(CheckReport report)
    {
        var stack = LoopParts.Down(18, LoopParts.Down(4, LoopLook.Text(report.Name, 19, weight: FontWeights.SemiBold, wrap: true), LoopLook.Text(report.Summary, 12, LoopLook.Ink2, wrap: true)));
        void Add(UIElement part, double above = 18) { ((FrameworkElement)part).Margin = new(0, above, 0, 0); stack.Children.Add(part); }
        ((FrameworkElement)stack.Children[0]).ToolTip = report.Path;
        if (report.Shares.Length > 0)
        {
            Add(Bar(report, 14));
            var legend = new WrapPanel();
            foreach (var share in report.Shares)
            {
                var entry = LoopParts.Across(6, new Ellipse { Width = 8, Height = 8, Fill = Theme.Solid(share.Color.Wpf()) }, LoopLook.Text(share.Label, 12, weight: FontWeights.Medium), LoopLook.Text(CheckReport.Percent(share.Share), 12, LoopLook.Ink2));
                entry.Margin = new(0, 0, 14, 6);
                legend.Children.Add(entry);
            }
            Add(legend, 10);
        }
        var tabs = new StackPanel { Orientation = Orientation.Horizontal };
        foreach (var (title, activity) in new[] { ("General", false), ("Activity", true) })
        {
            var on = activity == activityTab;
            var tab = LoopLook.Clickable(LoopLook.Text(title, 13, on ? LoopLook.Ink : LoopLook.Ink3, on ? FontWeights.Medium : FontWeights.Normal), () => { activityTab = activity; Draw(keep: true); }, title);
            (tab.CornerRadius, tab.Padding, tab.Margin, tab.BorderBrush, tab.BorderThickness) = (new(0), new(0, 4, 0, 8), new(0, 0, 17, -1), on ? LoopLook.Ink : Brushes.Transparent, new(0, 0, 0, 1.5));
            System.Windows.Automation.AutomationProperties.SetItemStatus(tab, on ? "Selected" : "");
            tabs.Children.Add(tab);
        }
        Add(new Border { Child = tabs, BorderBrush = LoopLook.Line, BorderThickness = new(0, 0, 0, 1) });
        Add(activityTab ? Timeline(report) : General(report));
        return stack;
    }

    private UIElement General(CheckReport report)
    {
        var stack = new StackPanel();
        foreach (var (kind, text) in report.Facts)
        {
            var (glyph, ink) = kind switch
            {
                CheckFact.Signer => report.Signer.State switch { SignerState.Signed => ("\uE73E", Theme.Solid(AgentStyle.Person.Wpf())), SignerState.Invalid => ("\uE7BA", LoopParts.Busy), SignerState.Library => ("\uE81C", LoopLook.Ink3), _ => ("\uEA18", LoopLook.Ink3) },
                CheckFact.FirstRead => ("\uE896", LoopLook.Ink3), CheckFact.SavedBy => ("\uE77B", LoopLook.Ink3), CheckFact.Pasted => ("\uE77F", Theme.Solid(AgentStyle.Of(Unrecorded.PastedId, "").Color.Wpf())), _ => ("\uE71B", LoopLook.Ink3),
            };
            var row = Fact(glyph, ink, LoopLook.Text(text, 12.5, LoopLook.Ink2, wrap: true));
            row.Margin = new(0, 0, 0, 7);
            stack.Children.Add(row);
        }
        var rule = LoopLook.Rule();
        rule.Margin = new(0, 10, 0, 16);
        stack.Children.Add(rule);
        stack.Children.Add(LoopLook.Text(report.PassagesTitle, 12, LoopLook.Ink3, FontWeights.SemiBold));
        // A long document has hundreds: the first are drawn, and more as they are asked for.
        void More(int from)
        {
            const int batch = 60;
            foreach (var passage in report.Passages.Skip(from).Take(batch)) stack.Children.Add(Passage(passage));
            if (report.Passages.Length <= from + batch) return;
            Border? button = null;
            button = LoopLook.Button($"Show {LoopFormat.Count(Math.Min(batch, report.Passages.Length - from - batch))} More", () => { using var dark = LoopLook.As(true); stack.Children.Remove(button); More(from + batch); });
            (button.Margin, button.HorizontalAlignment) = (new(0, 14, 0, 0), HorizontalAlignment.Center);
            stack.Children.Add(button);
        }
        More(0);
        return stack;
    }
    private static DockPanel Fact(string glyph, Brush ink, FrameworkElement words)
    {
        var icon = Theme.Icon(glyph, 12, ink);
        (icon.Width, icon.VerticalAlignment, icon.Margin) = (16, VerticalAlignment.Top, new(0, 2, 0, 0));
        return LoopParts.Row([icon], words);
    }

    /// <summary>A marked passage: its words beside a rule in its owner's colour, and the card the brackets show for it.</summary>
    private static UIElement Passage(CheckPassage passage)
    {
        var row = new Grid { Margin = new(0, 12, 0, 0) };
        row.ColumnDefinitions.Add(new());
        row.ColumnDefinitions.Add(new() { Width = GridLength.Auto });
        var words = LoopChangeView.Selectable(passage.Quote, 13, LoopLook.Ink);
        words.TextWrapping = TextWrapping.Wrap;
        var quote = new Border { Child = words, BorderBrush = Theme.Solid((passage.Info?.Style.Color ?? AgentStyle.Person).Wpf()), BorderThickness = new(3, 0, 0, 0), Padding = new(10, 0, 0, 0), Margin = new(0, 0, 14, 0), VerticalAlignment = VerticalAlignment.Top };
        FrameworkElement said = passage.Info is { } info ? ProvenanceCard.View(info, 0)
            : new Border { Width = 300, Padding = new(14), Child = LoopParts.Down(6, LoopParts.Across(7, Theme.Icon("\uE77B", 12, LoopLook.Ink), LoopLook.Text($"Written by {passage.Author ?? "The author"}", 13, weight: FontWeights.SemiBold)), LoopLook.Text(CheckPaper.AuthorNote, 11.5, LoopLook.Ink2, wrap: true)) };
        var card = new Border { Child = said, Background = LoopLook.Panel, BorderBrush = LoopLook.Line, BorderThickness = new(1), CornerRadius = new(12), VerticalAlignment = VerticalAlignment.Top };
        Grid.SetColumn(card, 1);
        row.Children.Add(quote);
        row.Children.Add(card);
        return row;
    }

    // MARK: Activity

    private static readonly Brush Dot = Theme.Solid(0x5CF6F4EC), Rail = Theme.Solid(0x1AF6F4EC), Wash = Theme.Solid(0x0EF6F4EC), Elbow = Theme.Solid(0x33F6F4EC);

    private UIElement Timeline(CheckReport report)
    {
        var stack = new StackPanel { MaxWidth = 600, HorizontalAlignment = HorizontalAlignment.Left, Margin = new(0, 10, 0, 0) };
        for (var index = 0; index < report.Activity.Length; index++) stack.Children.Add(Event(report.Activity[index], index == report.Activity.Length - 1));
        if (report.ActivityNote is { } note) stack.Children.Add(LoopLook.Text(note, 12, LoopLook.Ink3, wrap: true));
        return stack;
    }

    private static UIElement Avatar(CheckActor actor, double size)
    {
        if (actor.Kind == ActorKind.Ai && actor.Style is { } style) return ProvenanceCard.Badge(style, size);
        if (actor.Kind == ActorKind.Lasso) return new Image { Source = System.Windows.Media.Imaging.BitmapFrame.Create(new Uri("pack://application:,,,/Assets/lasso.ico")), Width = size, Height = size };
        if (actor.Kind == ActorKind.Unknown) return new Grid { Width = size, Height = size, Children = { new Ellipse { Stroke = LoopLook.Ink3, StrokeThickness = 1, StrokeDashArray = [2, 1.5] }, Centred(LoopLook.Text("?", size * 0.6, LoopLook.Ink3)) } };
        if (actor.You && Faces.Picture != null) return Faces.View(actor.Name, size, true);
        var (fill, letter) = actor.Tint;
        return new Grid { Width = size, Height = size, Children = { new Ellipse { Fill = Theme.Solid(fill.Wpf()) }, Centred(LoopLook.Text(actor.Initial, size * 0.58, Theme.Solid(letter.Wpf()), FontWeights.SemiBold)) } };
    }
    private static FrameworkElement Centred(FrameworkElement part) { (part.HorizontalAlignment, part.VerticalAlignment) = (HorizontalAlignment.Center, VerticalAlignment.Center); return part; }
    private static TextBlock Named(string name, double size, Brush ink)
    {
        var words = LoopLook.Text(name, size, ink, FontWeights.Medium);
        words.TextDecorations.Add(new TextDecoration(TextDecorationLocation.Underline, new(LoopLook.Ink3, 1) { DashStyle = new([1, 2], 0) }, 1.5, TextDecorationUnit.Pixel, TextDecorationUnit.FontRecommended));
        return words;
    }
    private static Border Boxed(UIElement content) => new() { Child = content, Background = Wash, CornerRadius = new(8), Padding = new(13, 10, 13, 11), Margin = new(18, 0, 0, 0) };

    /// <summary>One event: a dot on a thin line, when, what happened, who did it, what was asked, and its details.</summary>
    private UIElement Event(CheckEvent happened, bool last)
    {
        var grid = new Grid();
        grid.ColumnDefinitions.Add(new() { Width = new(19) });
        grid.ColumnDefinitions.Add(new());
        grid.Children.Add(new Ellipse { Width = 8, Height = 8, Fill = Dot, HorizontalAlignment = HorizontalAlignment.Left, VerticalAlignment = VerticalAlignment.Top, Margin = new(0, 5, 0, 0) });
        if (!last) grid.Children.Add(new Rectangle { Width = 1, Fill = Rail, HorizontalAlignment = HorizontalAlignment.Left, Margin = new(3.5, 23, 0, -5) });

        var inside = new StackPanel { Margin = new(0, 0, 0, last ? 16 : 35) };
        Grid.SetColumn(inside, 1);
        grid.Children.Add(inside);
        inside.Children.Add(LoopLook.Text(happened.When, 12, LoopLook.Ink3));
        FrameworkElement[] ends = [];
        if (happened.ChangeId != null)
        {
            var shown = openChanges.Contains(happened.Id);
            var view = LoopParts.Pill(LoopParts.Across(5, Theme.Icon("\uE9D5", 10, LoopLook.Ink2), LoopLook.Text(shown ? "Hide change" : "View change", 12, LoopLook.Ink2, FontWeights.Medium)), () => Flip(openChanges, happened.Id), shown ? "Hide change" : "View change", shown ? "Hide what this save changed" : "Show what this save changed in the document");
            ends = [view];
        }
        var title = LoopParts.Row([], LoopLook.Text(happened.Title, 14, weight: FontWeights.Medium, wrap: true), ends, 10);
        title.Margin = new(0, 4, 0, 0);
        inside.Children.Add(title);
        var who = LoopParts.Across(7, Avatar(happened.Actor, 15), happened.Actor.Kind == ActorKind.Unknown ? LoopLook.Text(happened.Actor.Name, 12.5, LoopLook.Ink2) : Named(happened.Actor.Name, 12.5, LoopLook.Ink), happened.Actor.Style is { } style ? LoopParts.Tag("AI", Theme.Solid(style.Color.Wpf())) : null);
        who.Margin = new(0, 7, 0, 0);
        inside.Children.Add(who);
        if (happened.Note is { } note) { var box = Boxed(LoopLook.Text(note, 12.5, LoopLook.Ink2, wrap: true)); box.Margin = new(18, 9, 0, 0); inside.Children.Add(box); }
        var open = openEvents.Contains(happened.Id);
        if (happened.HasDetails)
        {
            // From under the avatar, round into the details' line.
            var line = new System.Windows.Shapes.Path { Stroke = Elbow, StrokeThickness = 1, Data = Geometry.Parse("M 7.5,0 L 7.5,10 Q 7.5,14 11.5,14 L 17,14"), IsHitTestVisible = false };
            var fold = LoopLook.Clickable(LoopParts.Across(7, LoopLook.Text(happened.DetailsTitle, 12, LoopLook.Ink2, FontWeights.Medium), Theme.Icon(open ? "\uE70E" : "\uE70D", 8, LoopLook.Ink3)), () => Flip(openEvents, happened.Id), happened.DetailsTitle);
            (fold.Padding, fold.Margin, fold.HorizontalAlignment) = (new(4, 2, 6, 2), new(17, 4, 0, 0), HorizontalAlignment.Left);
            inside.Children.Add(new Grid { Children = { line, fold } });
        }
        if (open && happened.HasDetails) { var box = Boxed(Details(happened)); box.Margin = new(18, 8, 0, 0); inside.Children.Add(box); }
        if (happened.ChangeId is { } id && openChanges.Contains(happened.Id)) inside.Children.Add(new Border { Child = Change(id), Background = LoopLook.Panel, BorderBrush = LoopLook.Line, BorderThickness = new(1), CornerRadius = new(10), Margin = new(0, 10, 0, 0), ClipToBounds = true });
        return grid;
    }
    private void Flip(HashSet<string> set, string id) { if (!set.Remove(id)) set.Add(id); Draw(keep: true); }

    private static UIElement Details(CheckEvent happened)
    {
        var groups = happened.Details.Select(detail => (UIElement)LoopParts.Down(5, LoopLook.Text(detail.Label, 11.5, LoopLook.Ink3), detail.Name ? Named(detail.Value, 12.5, LoopLook.Ink) : LoopLook.Text(detail.Value, 12.5, wrap: true))).ToList();
        if (happened.Outcome is { } outcome)
        {
            var (glyph, ink) = outcome.State switch { OutcomeState.Intact => ("\uE73E", LoopParts.Done), OutcomeState.Partial => ("\uE793", LoopLook.Ink2), OutcomeState.Gone => ("\uE738", LoopLook.Ink3), OutcomeState.Unknown => ("\uE9CE", LoopLook.Ink3), _ => ("\uE7BA", LoopParts.Busy) };
            groups.Add(LoopParts.Down(5, LoopLook.Text("Result", 11.5, LoopLook.Ink3), Fact(glyph, ink, LoopLook.Text(outcome.Text, 12.5, wrap: true))));
        }
        return LoopParts.Down(14, [.. groups]);
    }

    /// <summary>What one save changed, read when it opens and kept while the window is.</summary>
    private Border Change(string id)
    {
        var place = new Border();
        if (changes.TryGetValue(id, out var known)) { place.Child = LoopChangeView.Body(known); return place; }
        place.Child = new Border { Child = LoopParts.Loading("Reading this change…"), Height = 80 };
        _ = Read();
        return place;
        async Task Read()
        {
            try
            {
                var change = LoopChange.Read(await api.GetAsync($"api/loop/change?id={LassoApi.Escape(id)}"));
                if (changes.Count >= 40) changes.Clear();
                changes[id] = change;
                using var dark = LoopLook.As(true);
                place.Child = LoopChangeView.Body(change);
            }
            catch (Exception error) when (LassoApi.IsExpected(error)) { using var dark = LoopLook.As(true); place.Child = new Border { Child = LoopLook.Text(error is ApiException ? error.Message : "This change couldn’t be read.", 12.5, LoopLook.Ink2, wrap: true), Padding = new(14, 11, 14, 12) }; }
        }
    }

    // MARK: The PDF

    private async void Export(CheckReport report)
    {
        if (saving) return;
        var picker = new SaveFileDialog { Title = "Export PDF", Filter = "PDF|*.pdf", DefaultExt = ".pdf", AddExtension = true, FileName = report.PdfName };
        if (picker.ShowDialog(this) != true) return;
        saving = true;
        using (LoopLook.As(true)) DrawHead();
        var saved = false;
        try { saved = await Print(report, picker.FileName); }
        catch (Exception error) when (error is WebView2RuntimeNotFoundException or System.Runtime.InteropServices.COMException or InvalidOperationException or IOException or UnauthorizedAccessException or TimeoutException or ArgumentException) { HostPaths.Log("The provenance report could not be saved: " + error); }
        saving = false;
        using (LoopLook.As(true)) DrawHead();
        if (!saved) host.ShowError($"Lasso could not write {Path.GetFileName(picker.FileName)}. Check that the folder can be written to, and that the file is not open in another app.", "The report could not be saved");
    }

    /// <summary>Prints the report's page to a PDF in a browser nobody sees, which runs no script and reaches no address.</summary>
    private async Task<bool> Print(CheckReport report, string file)
    {
        const string address = "https://report.lasso.invalid/";
        var place = await CoreWebView2Environment.CreateAsync(null, HostPaths.Browser);
        var control = await place.CreateCoreWebView2ControllerAsync(new WindowInteropHelper(this).Handle);
        try
        {
            control.IsVisible = false;
            var web = control.CoreWebView2;
            (web.Settings.IsScriptEnabled, web.Settings.AreDevToolsEnabled) = (false, false);
            var html = Encoding.UTF8.GetBytes(CheckPaper.Html(report, DateTimeOffset.Now));
            web.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All);
            web.WebResourceRequested += (_, e) => e.Response = e.Request.Uri == address ? place.CreateWebResourceResponse(new MemoryStream(html), 200, "OK", "Content-Type: text/html; charset=utf-8") : place.CreateWebResourceResponse(null, 403, "Blocked", "");
            var loaded = new TaskCompletionSource<bool>();
            web.NavigationCompleted += (_, e) => loaded.TrySetResult(e.IsSuccess);
            web.Navigate(address);
            if (!await loaded.Task.WaitAsync(TimeSpan.FromSeconds(30))) return false;
            var paper = place.CreatePrintSettings();
            (paper.PageWidth, paper.PageHeight, paper.ShouldPrintBackgrounds, paper.ShouldPrintHeaderAndFooter) = (8.5, 11, true, false);
            (paper.MarginTop, paper.MarginBottom, paper.MarginLeft, paper.MarginRight) = (40 / 72.0, 40 / 72.0, 40 / 72.0, 40 / 72.0);
            return await web.PrintToPdfAsync(file, paper).WaitAsync(TimeSpan.FromSeconds(60));
        }
        finally { control.Close(); }
    }
}
