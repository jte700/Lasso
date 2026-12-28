using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Documents;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Shapes;
using Lasso.Windows.Assist;
using Lasso.Windows.Core;

namespace Lasso.Windows.Ui;

/// <summary>One line of a list in The Loop, or one card.</summary>
internal sealed record LoopRow(string Id, string? Extension, string Title, string Caption)
{
    internal string Kind { get; init; } = "";
    internal LoopDirectory? Directory { get; init; }
    internal (string Word, Brush Dot, bool Dim) Status { get; init; }
    internal string Detail { get; init; } = "";
    internal bool Strong { get; init; }
    internal string When { get; init; } = "";
    internal string? Copies { get; init; }
    internal LoopSource? Source { get; init; }
}

/// <summary>A column of a list: how wide it is, and how wide the page must be for it to show.</summary>
internal sealed record LoopColumn(string Title, double Width, double From, Func<LoopRow, UIElement> Cell, Action? Sort = null, string? Help = null, string? Arrow = null);

/// <summary>A page that lists things as a table or as cards under a heading. Mirrors LoopActivityPage and LoopList.</summary>
internal abstract class LoopListPage : LoopPage
{
    protected sealed record Content(string Title, string Caption, IReadOnlyList<LoopRow> Rows, IReadOnlyList<LoopColumn> Columns, (string Glyph, string Title, string Message) Empty, UIElement? Notice = null);
    private sealed record Cards(LoopRow[] Rows, int Across);
    protected const double Inset = 28;
    protected readonly LoopStore store;
    protected readonly LoopList list;
    private Content? content;
    protected string? Chosen;
    private double drawnAt;

    protected LoopListPage(LoopStore store)
    {
        this.store = store;
        Background = LoopLook.Page;
        list = new(item => { using var dark = LoopLook.As(true); return item is Cards cards ? CardLine(cards) : Line((LoopRow)item); }) { Padding = new(0, 0, 0, 0) };
        Children.Add(list);
        SizeChanged += (_, e) => { if (e.WidthChanged && Step(ActualWidth) != Step(drawnAt)) { using var dark = LoopLook.As(true); Refresh(); } };
    }

    /// <summary>The widths at which a column comes or goes, or a card more fits.</summary>
    private static int Step(double width) { var inside = width - Inset * 2; return (int)(inside / 286) * 100 + (inside >= 540 ? 1 : 0) + (inside >= 640 ? 1 : 0) + (inside >= 720 ? 1 : 0) + (inside >= 880 ? 1 : 0) + (inside >= 980 ? 1 : 0); }
    protected double Inside => Math.Max(300, ActualWidth - Inset * 2);
    protected static bool AsCards => HostSettings.Current.LoopCards;
    protected static bool Compact => HostSettings.Current.LoopCompact;

    protected abstract Content Make();
    protected virtual IEnumerable<UIElement> Above() => [];
    protected virtual IEnumerable<FrameworkElement> Tools() => [];
    protected abstract void Open(LoopRow row);
    protected virtual void Activate(LoopRow row) { if (SourceOf(row) is { } source && store.FileOf(source) != null) store.Edit(source); }
    protected virtual IEnumerable<LoopMenu.Item> Menu(LoopRow row) => SourceOf(row) is { } source ? LoopParts.SourceMenu(store, source) : [];
    protected virtual LoopSource? SourceOf(LoopRow row) => row.Source;
    protected virtual IEnumerable<FrameworkElement> Ends(LoopRow row) => row.Copies is { } url ? [CopyButton(url)] : [];

    internal override void Refresh()
    {
        drawnAt = ActualWidth;
        content = Make();
        var rows = new List<object>();
        rows.AddRange(Above());
        rows.Add(Heading(content));
        if (content.Rows.Count == 0) rows.Add(new Border { Child = LoopParts.Empty(content.Empty.Glyph, content.Empty.Title, content.Empty.Message), MinHeight = 280, Margin = new(Inset, 0, Inset, 0), Background = LoopLook.Panel, CornerRadius = new(14), BorderBrush = LoopLook.Line, BorderThickness = new(1) });
        else if (AsCards)
        {
            var across = Math.Max(1, (int)((Inside + 14) / (270 + 14)));
            for (var i = 0; i < content.Rows.Count; i += across) rows.Add(new Cards(content.Rows.Skip(i).Take(across).ToArray(), across));
        }
        else { rows.Add(Head(content.Columns)); rows.AddRange(content.Rows); }
        if (content.Notice is FrameworkElement notice) { notice.Margin = new(Inset, 16, Inset, 0); rows.Add(notice); }
        rows.Add(new Border { Height = 90 });
        list.Show(rows);
    }

    private UIElement Heading(Content content)
    {
        var title = LoopParts.Down(3, LoopLook.Text(content.Title, 22, weight: FontWeights.SemiBold), LoopLook.Text(content.Caption, 12.5, LoopLook.Ink2));
        var tools = Tools().Append(LoopParts.Choices([("Table", !AsCards, () => Look(false, Compact)), ("Cards", AsCards, () => Look(true, Compact))])).ToList();
        if (!AsCards) tools.Add(LoopParts.Tool(Compact ? "\uE8C0" : "\uE8BF", () => Look(AsCards, !Compact), Compact ? "Show taller rows" : "Show shorter rows", 13));
        var row = LoopParts.Row([], title, tools, 10);
        row.Margin = new(Inset, 22, Inset, 14);
        return row;
    }

    private void Look(bool cards, bool compact)
    {
        (HostSettings.Current.LoopCards, HostSettings.Current.LoopCompact) = (cards, compact);
        HostSettings.Current.Save();
        using var dark = LoopLook.As(true);
        Refresh();
    }

    // MARK: The table

    private Grid Columns(FrameworkElement first, IReadOnlyList<LoopColumn> columns, Func<LoopColumn, UIElement> cell, IEnumerable<FrameworkElement> ends)
    {
        var row = new Grid { Margin = new(20, 0, 14, 0) };
        row.ColumnDefinitions.Add(new());
        first.Margin = new(0, 0, 14, 0);
        row.Children.Add(first);
        foreach (var column in columns.Where(column => Inside >= column.From))
        {
            row.ColumnDefinitions.Add(new() { Width = new(column.Width) });
            var part = cell(column);
            if (part is FrameworkElement element) element.VerticalAlignment = VerticalAlignment.Center;
            SetColumn(part, row.ColumnDefinitions.Count - 1);
            row.Children.Add(part);
        }
        row.ColumnDefinitions.Add(new() { Width = new(40) });
        foreach (var end in ends) { SetColumn(end, row.ColumnDefinitions.Count - 1); (end.HorizontalAlignment, end.VerticalAlignment) = (HorizontalAlignment.Right, VerticalAlignment.Center); row.Children.Add(end); }
        return row;
    }

    private UIElement Head(IReadOnlyList<LoopColumn> columns)
    {
        var name = LoopLook.Text("Name", 12, LoopLook.Ink3, FontWeights.Medium);
        name.VerticalAlignment = VerticalAlignment.Center;
        var row = Columns(name, columns, column =>
        {
            var words = LoopLook.Text(column.Title + (column.Arrow is { } arrow ? "  " + arrow : ""), 12, column.Arrow != null ? LoopLook.Sky : LoopLook.Ink3, FontWeights.Medium);
            if (column.Sort == null) return words;
            var button = LoopLook.Clickable(words, column.Sort, column.Help ?? column.Title);
            (button.HorizontalAlignment, button.Padding, button.Margin) = (HorizontalAlignment.Left, new(6, 2, 6, 3), new(-6, 0, 0, 0));
            return button;
        }, []);
        row.Height = 40;
        return Framed(row, true, false);
    }

    /// <summary>A row inside the table's panel, which is drawn a row at a time so long tables stay quick.</summary>
    private Border Framed(UIElement child, bool top, bool bottom) => new()
    {
        Child = child, Margin = new(Inset, 0, Inset, 0), Background = LoopLook.Panel, BorderBrush = LoopLook.Line, BorderThickness = new(1, 1, 1, bottom ? 1 : 0),
        CornerRadius = new(top ? 14 : 0, top ? 14 : 0, bottom ? 14 : 0, bottom ? 14 : 0),
    };

    private UIElement Line(LoopRow row)
    {
        var size = Compact ? 22 : 30;
        var icon = row.Extension == null ? (FrameworkElement)Theme.Icon("\uE8B7", size * 0.7, LoopLook.Ink2) : TypeIcon.View(row.Extension, size);
        icon.Width = size;
        var name = LoopLook.Text(row.Title, 13.5, weight: FontWeights.Medium);
        name.ToolTip = row.Source?.Path ?? (row.Title.Length > 40 ? row.Title : null);
        var words = Compact ? (FrameworkElement)name : LoopParts.Down(1, name, LoopLook.Text(row.Caption, 12, LoopLook.Ink3));
        var body = Columns(LoopParts.Row([icon], words, gap: 12), content!.Columns, column => column.Cell(row), Ends(row));
        body.Height = Compact ? 42 : 58;
        var last = content.Rows.Count > 0 && ReferenceEquals(content.Rows[^1], row);
        var frame = Framed(body, false, last);
        Hold(frame, row, Chosen == row.Id ? LoopLook.Raise : LoopLook.Panel);
        return frame;
    }

    /// <summary>One click shows it, two edit it, the right button offers what can be done.</summary>
    private void Hold(Border frame, LoopRow row, Brush rest)
    {
        frame.Background = rest;
        var over = LoopLook.Raise;
        frame.MouseEnter += (_, _) => frame.Background = over;
        frame.MouseLeave += (_, _) => frame.Background = rest;
        frame.MouseLeftButtonUp += (_, e) => { if (e.Handled) return; e.Handled = true; Choose(row); };
        frame.MouseLeftButtonDown += (_, e) => { if (e.ClickCount == 2 && !e.Handled) { e.Handled = true; Activate(row); } };
        frame.MouseRightButtonUp += (_, e) => { e.Handled = true; using var dark = LoopLook.As(true); var items = Menu(row).ToArray(); if (items.Length > 0) LoopMenu.Show(frame, items, PlacementMode.MousePoint); };
        if (SourceOf(row) is { } source) LoopSidebar.DragsFile(frame, store, source);
        global::System.Windows.Automation.AutomationProperties.SetName(frame, row.Title);
    }

    private void Choose(LoopRow row)
    {
        Mark(row.Id);
        Open(row);
    }

    private void Mark(string? id)
    {
        var before = content?.Rows.FirstOrDefault(row => row.Id == Chosen);
        Chosen = id;
        if (AsCards) { foreach (var line in list.Items.OfType<Cards>().Where(line => line.Rows.Any(row => row.Id == id || row == before)).ToArray()) list.Redraw(line); return; }
        list.Redraw(before);
        list.Redraw(content?.Rows.FirstOrDefault(row => row.Id == id));
    }

    internal override bool Press(Key key, ModifierKeys modifiers)
    {
        if (content is not { Rows.Count: > 0 } || modifiers != ModifierKeys.None) return false;
        var at = content.Rows.ToList().FindIndex(row => row.Id == Chosen);
        if (key is Key.Up or Key.Down)
        {
            var next = content.Rows[key == Key.Up ? at < 0 ? content.Rows.Count - 1 : Math.Max(0, at - 1) : Math.Min(content.Rows.Count - 1, at + 1)];
            Mark(next.Id);
            list.Reveal(AsCards ? list.Items.OfType<Cards>().First(line => line.Rows.Contains(next)) : next);
            if (store.Selected != null) Open(next);
            return true;
        }
        if (key != Key.Enter || at < 0) return false;
        Open(content.Rows[at]);
        return true;
    }

    // MARK: Cards

    private UIElement CardLine(Cards line)
    {
        var row = new UniformGrid { Rows = 1, Columns = line.Across, Margin = new(Inset - 7, 0, Inset - 7, 14) };
        foreach (var each in line.Rows) row.Children.Add(Card(each));
        return row;
    }

    private UIElement Card(LoopRow row)
    {
        var icon = new Border { Child = row.Extension == null ? Theme.Icon("\uE8B7", 18, LoopLook.Ink2) : TypeIcon.View(row.Extension, 22), Width = 40, Height = 40, CornerRadius = new(20), Background = LoopLook.Raise };
        if (icon.Child is FrameworkElement mark) (mark.HorizontalAlignment, mark.VerticalAlignment) = (HorizontalAlignment.Center, VerticalAlignment.Center);
        var name = LoopLook.Text(row.Title, 14, weight: FontWeights.SemiBold);
        name.ToolTip = row.Source?.Path;
        Border more = null!;
        more = LoopParts.Tool("\uE712", () => LoopMenu.Show(more, Menu(row)), "More", 13);
        var top = LoopParts.Row([icon], LoopParts.Down(1, name, LoopLook.Text(row.Caption, 12, LoopLook.Ink3)), Ends(row).Concat(Menu(row).Any() ? [more] : []), 4);
        var pills = LoopParts.Across(8, LoopParts.Tag(row.Kind, LoopLook.Ink2), Dot(row.Status));
        var facts = new UniformGrid { Rows = 1, Columns = 2 };
        foreach (var column in content!.Columns.Where(column => column.Title is not ("Kind" or "Shares" or "Status")).Take(4).Chunk(2).Take(1).SelectMany(pair => pair))
            facts.Children.Add(LoopParts.Down(3, LoopLook.Text(column.Title, 11, LoopLook.Ink3), column.Cell(row)));
        var parts = new List<UIElement?> { top, pills, facts };
        if (row.Source is { } source) parts.Add(LoopSourcesPage.Usage(source));
        else if (row.Detail.Length > 0) parts.Add(LoopLook.Text(row.Detail, 12, LoopLook.Ink2));
        var card = new Border { Child = LoopParts.Down(14, [.. parts]), Padding = new(16), Margin = new(7, 0, 7, 0), CornerRadius = new(14), BorderBrush = Chosen == row.Id ? LoopLook.Sky : LoopLook.Line, BorderThickness = new(1) };
        Hold(card, row, LoopLook.Panel);
        return card;
    }

    // MARK: Cells

    protected static UIElement Dot((string Word, Brush Dot, bool Dim) status) => LoopParts.Across(7, new Ellipse { Width = 7, Height = 7, Fill = status.Dot }, LoopLook.Text(status.Word, 12.5, status.Dim ? LoopLook.Ink3 : LoopLook.Ink));

    protected static UIElement Place(LoopRow row)
    {
        if (row.Directory is not { } directory) return LoopLook.Text("Removed directory", 12.5, LoopLook.Ink3);
        return LoopParts.Row([new Ellipse { Width = 7, Height = 7, Fill = Theme.Solid(HostSettings.Current.ColorOf(directory.Id).Wpf()) }], LoopLook.Text(directory.Name, 12.5, LoopLook.Ink2));
    }

    protected static LoopColumn KindColumn(string title = "Kind") => new(title, title == "Kind" ? 108 : 118, 540, row => LoopLook.Text(row.Kind, 12.5, LoopLook.Ink2));
    protected static readonly LoopColumn DirectoryColumn = new("Directory", 156, 880, Place);
    protected static LoopColumn StatusColumn(double width = 140) => new("Status", width, 0, row => Dot(row.Status));
    protected static LoopColumn DetailColumn(string title, double from) => new(title, 220, from, row => { var text = LoopLook.Text(row.Detail, 12.5, row.Strong ? LoopLook.Ink : LoopLook.Ink2); (text.Margin, text.ToolTip) = (new(0, 0, 14, 0), row.Detail.Length > 28 ? row.Detail : null); return text; });
    protected static LoopColumn WhenColumn(string title) => new(title, 116, 0, row => LoopLook.Text(row.When, 12.5, LoopLook.Ink2));

    /// <summary>Copies a link and shows a tick for a moment.</summary>
    protected static Border CopyButton(string url)
    {
        Border button = null!;
        button = LoopParts.Tool("\uE8C8", () =>
        {
            if (!LoopParts.Copy(url) || button.Child is not TextBlock mark) return;
            mark.Text = "\uE73E";
            var timer = new global::System.Windows.Threading.DispatcherTimer { Interval = TimeSpan.FromSeconds(1.5) };
            timer.Tick += (_, _) => { timer.Stop(); mark.Text = "\uE8C8"; };
            timer.Start();
        }, "Copy link", 13);
        button.MouseLeftButtonUp += (_, e) => e.Handled = true;
        return button;
    }

    protected bool Matches(string text) => store.SearchText.Trim() is not { Length: > 0 } query || text.Contains(query, StringComparison.CurrentCultureIgnoreCase);
    protected static string FolderOf(string path) => LoopFormat.Folder(path) is { Length: > 0 } folder ? folder : "Top of the directory";
    protected static string Short(string url) => url.Replace("https://", "").Replace("http://", "");
}

/// <summary>Share links made here and links received. Mirrors the links side of LoopActivityPage.</summary>
internal sealed class LoopLinksPage(LoopStore store) : LoopListPage(store)
{
    protected override IEnumerable<FrameworkElement> Tools() =>
    [
        LoopParts.Choices([($"Shared by you {LoopFormat.Count(store.Overview.Outgoing.Count)}", !store.ReceivedLinks, () => Turn(false)), ($"Received {LoopFormat.Count(store.Overview.Received.Count)}", store.ReceivedLinks, () => Turn(true))]),
    ];
    private void Turn(bool received) { store.ReceivedLinks = received; Chosen = null; using var dark = LoopLook.As(true); Refresh(); }

    protected override Content Make()
    {
        if (store.ReceivedLinks)
            return new("Links", $"{LoopFormat.Count(store.Overview.Received.Count)} received",
                store.Overview.Received.Where(link => Matches(link.Url + link.Path)).Select(link => new LoopRow(link.Id, LoopFormat.Extension(link.Path), Uri.TryCreate(link.Url, UriKind.Absolute, out var url) ? url.Host : link.Url, "In " + LoopFormat.Name(link.Path))
                {
                    Kind = "Received", Directory = store.Overview.Directory(link.DirectoryId), Status = ("Received", LoopLook.Sky, false), Detail = Short(link.Url), Strong = true, When = LoopFormat.Capitalized(LoopFormat.Ago(link.ReceivedAt)), Copies = link.Url, Source = store.Overview.Source(link.FileId),
                }).ToList(),
                [KindColumn(), DirectoryColumn, StatusColumn(), DetailColumn("Link", 640), WhenColumn("Received")],
                ("\uE896", "No Received Links", "Share links people send you appear here when they arrive in an indexed folder, a note, or mail from a connected app."));
        var active = store.Overview.Outgoing.Count(link => link.Status == "active");
        return new("Links", $"{LoopFormat.Count(active)} active · {LoopFormat.Count(store.Overview.Outgoing.Count)} shared",
            store.Overview.Outgoing.Where(link => Matches(link.Title)).Select(link => new LoopRow(link.Id, LoopFormat.Extension(link.Path ?? ""), link.Title, link.Locator ?? FolderOf(link.Path ?? ""))
            {
                Kind = link.Shares, Directory = store.Overview.Directory(link.DirectoryId),
                Status = link.Status switch { "active" => link.Drifted ? ("Changed since", LoopParts.Busy, false) : ("Active", LoopLook.Lime, false), "expired" => ("Expired", LoopLook.Ink3, true), _ => ("Stopped", LoopLook.Ink3, true) },
                Detail = Short(link.Url), Strong = link.Status == "active", When = link is { Status: "active", ExpiresAt: not null } ? "Ends " + LoopFormat.Ago(link.ExpiresAt) : LoopFormat.Capitalized(LoopFormat.Ago(link.CreatedAt)),
                Copies = link.Url, Source = store.Overview.Source(link.FileId),
            }).ToList(),
            [KindColumn("Shares"), DirectoryColumn, StatusColumn(), DetailColumn("Link", 640), WhenColumn("Ends")],
            ("\uE71B", "No Shared Links", "Choose Share Link on any file, or press Ctrl+Shift+Enter on a suggestion, to make one."));
    }

    protected override void Open(LoopRow row) { if (row.Source != null) store.Select(row.Source.Id); }

    protected override IEnumerable<LoopMenu.Item> Menu(LoopRow row)
    {
        yield return new("Copy Link", () => LoopParts.Copy(row.Copies!), Glyph: "\uE8C8");
        yield return new("Open in Browser", () => SourceOpener.OpenWeb(row.Copies!), Glyph: "\uE774");
        if (store.Overview.Outgoing.FirstOrDefault(link => link.Id == row.Id) is { Status: "active" } link) yield return new("Stop Sharing", () => store.StopSharing(link), Glyph: "\uE711");
        if (row.Source is not { } source) yield break;
        yield return LoopMenu.Line;
        foreach (var item in LoopParts.SourceMenu(store, source)) yield return item;
    }
}

/// <summary>Links and files that may be wrong. Mirrors the review side of LoopActivityPage.</summary>
internal sealed class LoopProblemsPage(LoopStore store) : LoopListPage(store)
{
    protected override IEnumerable<FrameworkElement> Tools() => store.Overview.Dismissed > 0
        ? [LoopParts.Pill(LoopLook.Text($"Restore {LoopFormat.Count(store.Overview.Dismissed)} dismissed", 12.5), store.RestoreDismissed, "Restore dismissed")] : [];

    private IEnumerable<LoopReviewItem> Items => store.ReviewItems.Where(item => Matches(item.Path ?? store.Overview.DirectoryName(item.DirectoryId)));

    protected override Content Make()
    {
        var items = Items.ToList();
        UIElement? notice = null;
        if (store.HasMoreReview)
        {
            var more = LoopParts.Pill(LoopLook.Text(store.LoadingMore ? "Loading…" : "Load more", 12.5), store.LoadMoreReview, "Load more");
            more.IsEnabled = !store.LoadingMore;
            notice = LoopParts.Across(10, LoopLook.Text($"Showing {LoopFormat.Count(store.ReviewItems.Count())} of {LoopFormat.Count(store.ReviewCount)} items needing review.", 12.5, LoopLook.Ink2), more);
        }
        if (store.Focus != null) Chosen = store.Focus.Id;
        return new("Needs Review", store.ReviewCount == 0 ? "Everything looks fine" : $"{LoopFormat.Of(store.ReviewCount, "source")} with a possible problem",
            items.Select(item => new LoopRow(item.Id, item.Kind == "directory" ? null : LoopFormat.Extension(item.Path ?? ""), item.Path is { } path ? LoopFormat.Name(path) : store.Overview.DirectoryName(item.DirectoryId), item.Detail)
            {
                Kind = item.KindName, Directory = store.Overview.Directory(item.DirectoryId), Status = ("Needs review", LoopParts.Busy, false), Detail = item.ChangeLine ?? "—", Strong = item.ChangeLine != null, When = item.CitedIn, Source = store.Overview.Source(item.FileId),
            }).ToList(),
            [KindColumn("Problem") with { Width = 150 }, DirectoryColumn, StatusColumn(), DetailColumn("Change", 720), new("Cited in", 150, 640, row => { var text = LoopLook.Text(row.When, 12.5, LoopLook.Ink2); text.ToolTip = row.When.Length > 18 ? row.When : null; return text; })],
            ("\uE73E", store.SearchText.Trim().Length > 0 ? "No Matches" : "Nothing Needs Review", "Changed links, missing sources and files Lasso couldn’t fully read show up here."), notice);
    }

    protected override void Open(LoopRow row) { if (store.ReviewItems.FirstOrDefault(item => item.Id == row.Id) is { } item) store.ShowProblem(item); }

    protected override IEnumerable<LoopMenu.Item> Menu(LoopRow row)
    {
        yield return new("Dismiss", () => store.Dismiss([row.Id]), Glyph: "\uE73E");
        if (row.Source is not { } source) yield break;
        yield return LoopMenu.Line;
        foreach (var item in LoopParts.SourceMenu(store, source)) yield return item;
    }
}

/// <summary>What changed in the last two weeks, each opened in place to what is different inside it. Mirrors LoopChangeLog.</summary>
internal sealed class LoopChangesPage : LoopPage
{
    private const double Inset = 28, Chevron = 34, Time = 138, By = 178, Change = 138, Detail = 220;
    private readonly LoopStore store;
    private readonly LoopList list;
    private readonly LoopFeed feed = new();
    private readonly Border pill = new() { HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Top, Margin = new(0, 14, 0, 0) };
    private List<LoopEntry> shown = [];
    private string? chosen, expanded;
    private (string Id, UIElement View)? opened;
    private bool began;

    internal LoopChangesPage(LoopStore store)
    {
        this.store = store;
        Background = LoopLook.Page;
        list = new(item => { using var dark = LoopLook.As(true); return Line((LoopEntry)item); });
        Children.Add(list);
        Children.Add(pill);
        SizeChanged += (_, e) => { if (e.WidthChanged && Step(e.NewSize.Width) != Step(e.PreviousSize.Width)) { using var dark = LoopLook.As(true); Refresh(); } };
    }

    private static int Step(double width) => width - Inset * 2 >= 980 ? 2 : width - Inset * 2 >= 720 ? 1 : 0;
    private bool ShowsBy => Step(ActualWidth) >= 1;
    private bool ShowsDetail => Step(ActualWidth) == 2;

    private IEnumerable<LoopEntry> Entries => store.Overview.History.Where(entry =>
        (store.SearchText.Trim() is not { Length: > 0 } query || (entry.Path ?? store.Overview.DirectoryName(entry.DirectoryId)).Contains(query, StringComparison.CurrentCultureIgnoreCase))
        && (store.ChangesBy == null || LoopActivity.EditorId(entry) == store.ChangesBy));

    internal override void Refresh() => Show(false);

    private void Show(bool fromTop)
    {
        if (store.HasLoaded && !began) { feed.Begin(store.Overview.History); began = true; }
        LoopEntry? focus = null;
        if (store.ChangeFocus is { } asked && store.Overview.History.FirstOrDefault(entry => entry.Id == asked) is { } found) { feed.TakeIn(store.Overview.History); (chosen, expanded, focus, store.ChangeFocus) = (asked, asked, found, null); }
        shown = feed.Shown(Entries);
        var editor = store.Activity.Editors.FirstOrDefault(each => each.Id == store.ChangesBy);
        var rows = new List<object>();
        var title = LoopParts.Down(3, LoopLook.Text("Recent Changes", 22, weight: FontWeights.SemiBold), LoopLook.Text($"{LoopFormat.Of(shown.Count, "change")}{(editor == null ? "" : " by " + editor.Name)} · last two weeks", 12.5, LoopLook.Ink2));
        var tools = new List<FrameworkElement>();
        if (editor != null) tools.Add(LoopParts.Pill(LoopParts.Across(7, Faces.View(editor.Name, 16, editor.Id == "you"), LoopLook.Text(editor.Name, 12.5), Theme.Icon("\uE711", 9, LoopLook.Ink3)), () => { store.ChangesBy = null; store.Notify(); }, "List everyone’s changes", "List everyone’s changes"));
        tools.Add(LoopParts.Tool(HostSettings.Current.LoopCompact ? "\uE8C0" : "\uE8BF", () => { HostSettings.Current.LoopCompact ^= true; HostSettings.Current.Save(); using var dark = LoopLook.As(true); Refresh(); }, HostSettings.Current.LoopCompact ? "Show taller rows" : "Show shorter rows", 13));
        var heading = LoopParts.Row([], title, tools, 10);
        heading.Margin = new(Inset, 22, Inset, 14);
        rows.Add(heading);
        if (shown.Count == 0)
            rows.Add(new Border { Child = store.HasLoaded ? LoopParts.Empty("\uE823", store.SearchText.Trim().Length == 0 ? "No Changes" : "No Matches", "Edits, new files and removals from the last two weeks appear here.") : LoopParts.Loading("Reading your library…"), MinHeight = 280, Margin = new(Inset, 0, Inset, 0), Background = LoopLook.Panel, CornerRadius = new(14), BorderBrush = LoopLook.Line, BorderThickness = new(1) });
        else
        {
            var head = Columns(null, LoopLook.Text("Time", 12, LoopLook.Ink3, FontWeights.Medium), LoopLook.Text("By", 12, LoopLook.Ink3, FontWeights.Medium), LoopLook.Text("Change", 12, LoopLook.Ink3, FontWeights.Medium), LoopLook.Text("Source", 12, LoopLook.Ink3, FontWeights.Medium), LoopLook.Text("What changed", 12, LoopLook.Ink3, FontWeights.Medium));
            head.Height = 42;
            rows.Add(Framed(head, true));
            foreach (var entry in shown) { rows.Add(entry); if (entry.Id == expanded) rows.Add(Opened(entry)); }
            rows.Add(new Border { Height = 14, Margin = new(Inset, 0, Inset, 0), Background = LoopLook.Panel, BorderBrush = LoopLook.Line, BorderThickness = new(1, 0, 1, 1), CornerRadius = new(0, 0, 14, 14) });
        }
        if (store.Overview.HistoryTruncated) rows.Add(new Border { Child = LoopLook.Text("Only the latest changes are listed. Every file keeps its full history in Lasso.", 12.5, LoopLook.Ink2, wrap: true), Margin = new(Inset, 16, Inset, 0) });
        rows.Add(new Border { Height = 60 });
        list.Show(rows, fromTop);
        var waiting = feed.Waiting(Entries);
        pill.Child = null;
        if (waiting > 0)
        {
            var words = LoopParts.Pill(LoopParts.Across(7, Theme.Icon("\uE74A", 11, LoopLook.OnSky), LoopLook.Text(LoopFormat.Of(waiting, "new change"), 12.5, LoopLook.OnSky, FontWeights.SemiBold)), () => { feed.TakeIn(store.Overview.History); using var dark = LoopLook.As(true); Show(true); }, "Show new changes");
            (words.Background, words.MinHeight) = (LoopLook.Sky, 32);
            pill.Child = words;
        }
        if (focus != null) Dispatcher.BeginInvoke(() => list.Reveal(focus), global::System.Windows.Threading.DispatcherPriority.Loaded);
    }

    private UIElement Opened(LoopEntry entry)
    {
        if (opened is { } known && known.Id == entry.Id) return known.View;
        var frame = new Border { Child = new LoopChangeView(store, entry), Margin = new(Inset, 0, Inset, 0), Background = LoopLook.Raise, BorderBrush = LoopLook.Line, BorderThickness = new(1, 0, 1, 0), Padding = new(20, 4, 20, 20) };
        opened = (entry.Id, frame);
        return frame;
    }

    private static Border Framed(UIElement child, bool top) => new() { Child = child, Margin = new(Inset, 0, Inset, 0), Background = LoopLook.Panel, BorderBrush = LoopLook.Line, BorderThickness = new(1, 1, 1, 0), CornerRadius = top ? new(14, 14, 0, 0) : new() };

    private Grid Columns(FrameworkElement? chevron, FrameworkElement time, FrameworkElement by, FrameworkElement change, FrameworkElement source, FrameworkElement detail)
    {
        var row = new Grid { Margin = new(18, 0, 18, 0) };
        void Put(FrameworkElement? part, double? width) { row.ColumnDefinitions.Add(new() { Width = width is { } wide ? new(wide) : new(1, GridUnitType.Star) }); if (part == null) return; part.VerticalAlignment = VerticalAlignment.Center; SetColumn(part, row.ColumnDefinitions.Count - 1); row.Children.Add(part); }
        Put(chevron, Chevron);
        Put(time, Time);
        if (ShowsBy) Put(by, By);
        Put(change, Change);
        Put(source, null);
        if (ShowsDetail) Put(detail, Detail);
        return row;
    }

    internal static Brush Ink(ChangeWords.Tone tone) => tone switch { ChangeWords.Tone.Added => LoopLook.Lime, ChangeWords.Tone.Removed => LoopLook.Bad, ChangeWords.Tone.Moved => LoopLook.Rope, _ => LoopLook.Sky };

    private UIElement Line(LoopEntry entry)
    {
        var compact = HostSettings.Current.LoopCompact;
        var directory = store.Overview.DirectoryName(entry.DirectoryId);
        var who = ChangeWords.Who(entry.Actor, entry.Source);
        var status = ChangeWords.Status(entry.Change);
        var at = entry.At?.LocalDateTime;
        var time = LoopLook.Text(at is { } when ? $"{when.ToString("M", CultureInfo.CurrentCulture)}, {when.ToString("t", CultureInfo.CurrentCulture)}" : "Unknown", 12.5, LoopLook.Ink2);
        (time.ToolTip, time.Margin) = (LoopFormat.Capitalized(LoopFormat.Ago(entry.At)), new(0, 0, 8, 0));
        var name = entry.Path is { } path ? LoopFormat.Name(path) : directory;
        var title = LoopLook.Text(name, 13.5, weight: FontWeights.Medium);
        title.ToolTip = entry.Path;
        var under = entry.Path == null ? "Directory" : directory + (LoopFormat.Folder(entry.Path) is { Length: > 0 } folder ? " · " + folder : "");
        FrameworkElement icon = entry.Path == null ? Theme.Icon("\uE8B7", compact ? 15 : 19, LoopLook.Ink2) : TypeIcon.View(LoopFormat.Extension(entry.Path), compact ? 20 : 26);
        var chevron = Theme.Icon(expanded == entry.Id ? "\uE70D" : "\uE76C", 10, LoopLook.Ink3);
        chevron.HorizontalAlignment = HorizontalAlignment.Left;
        var detail = LoopLook.Text(ChangeWords.Detail(entry, directory) ?? "", 12.5, LoopLook.Ink2);
        detail.ToolTip = detail.Text.Length > 30 ? detail.Text : null;
        var row = Columns(chevron, time, LoopParts.Row([Faces.View(who.Name, compact ? 18 : 22, entry.Actor?.IsYou == true)], LoopLook.Text(entry.Actor?.IsYou == true ? Faces.Me : who.Name, 12.5)),
            LoopParts.Across(7, new Ellipse { Width = 7, Height = 7, Fill = Ink(status.Tone) }, LoopLook.Text(status.Title, 12.5)), LoopParts.Row([icon], compact ? title : LoopParts.Down(1, title, LoopLook.Text(under, 12, LoopLook.Ink3)), gap: 10), detail);
        row.Height = compact ? 44 : 60;
        var frame = Framed(row, false);
        var rest = expanded == entry.Id || chosen == entry.Id ? LoopLook.Raise : LoopLook.Panel;
        frame.Background = rest;
        var over = LoopLook.Raise;
        frame.MouseEnter += (_, _) => frame.Background = over;
        frame.MouseLeave += (_, _) => frame.Background = rest;
        frame.MouseLeftButtonDown += (_, e) =>
        {
            e.Handled = true;
            if (e.ClickCount == 2) { if (store.Overview.Source(entry.FileId) is { } source && store.FileOf(source) != null) store.Edit(source); return; }
            if (e.ClickCount > 2) return;
            chosen = entry.Id;
            Expand(expanded == entry.Id ? null : entry.Id);
        };
        frame.MouseRightButtonUp += (_, e) => { e.Handled = true; using var dark = LoopLook.As(true); if (store.Overview.Source(entry.FileId) is { } source) LoopMenu.Show(frame, LoopParts.SourceMenu(store, source).Prepend(LoopMenu.Line).Prepend(new("Show File", () => store.Select(source.Id), Glyph: "\uE8A0")), PlacementMode.MousePoint); };
        global::System.Windows.Automation.AutomationProperties.SetName(frame, $"{name}, {status.Title}, {time.Text}");
        return frame;
    }

    private void Expand(string? id)
    {
        expanded = id;
        if (id == null) opened = null;
        using var dark = LoopLook.As(true);
        Refresh();
    }

    internal override bool Press(Key key, ModifierKeys modifiers)
    {
        if (shown.Count == 0 || modifiers != ModifierKeys.None) return false;
        var at = shown.FindIndex(entry => entry.Id == chosen);
        switch (key)
        {
            case Key.Up or Key.Down:
                var next = shown[key == Key.Up ? at < 0 ? shown.Count - 1 : Math.Max(0, at - 1) : Math.Min(shown.Count - 1, at + 1)];
                chosen = next.Id;
                Expand(expanded != null ? next.Id : null);
                Dispatcher.BeginInvoke(() => list.Reveal(next), global::System.Windows.Threading.DispatcherPriority.Loaded);
                return true;
            case Key.Right or Key.Enter when at >= 0: Expand(chosen); return true;
            case Key.Left when expanded != null: Expand(null); return true;
            default: return false;
        }
    }
}

/// <summary>What is different inside one change. Mirrors LoopChangeDiffView.</summary>
internal sealed class LoopChangeView : StackPanel
{
    private const int ShortLength = 70;
    private readonly LoopStore store;
    private readonly LoopEntry entry;
    private readonly Border place = new();

    internal LoopChangeView(LoopStore store, LoopEntry entry)
    {
        (this.store, this.entry) = (store, entry);
        if (store.Overview.Source(entry.FileId) is { } source)
        {
            var actions = new List<UIElement> { LoopLook.Button("Show File", () => store.Select(source.Id), glyph: "\uE8A0") };
            if (store.FileOf(source) != null) actions.Add(LoopLook.Button("Open", () => store.Edit(source), glyph: "\uE8A7"));
            var row = LoopParts.Across(8, [.. actions]);
            (row.HorizontalAlignment, row.Margin) = (HorizontalAlignment.Right, new(0, 6, 0, 0));
            Children.Add(row);
        }
        Children.Add(place);
        if (store.KnownChange(entry.Id) is { } known) Draw(known);
        else { place.Child = new Border { Child = LoopParts.Loading("Reading this change…"), Height = 90 }; Load(); }
    }

    private async void Load()
    {
        try { var change = await store.Change(entry.Id, default); using var dark = LoopLook.As(true); Draw(change); }
        catch (Exception error) when (LassoApi.IsExpected(error)) { using var dark = LoopLook.As(true); place.Child = LoopParts.Banner(error is ApiException ? error.Message : "This change couldn’t be read.", LoopParts.Busy); }
    }

    private void Draw(LoopChange change)
    {
        var facts = new WrapPanel { Margin = new(0, 8, 0, 6) };
        foreach (var (title, value) in change.Facts())
        {
            var words = Selectable(value, 12.5, LoopLook.Ink);
            var fact = LoopParts.Down(3, LoopLook.Text(title, 11.5, LoopLook.Ink3), words);
            (fact.Width, fact.Margin) = (value.Length > 34 ? 440 : 210, new(0, 0, 18, 12));
            facts.Children.Add(fact);
        }
        place.Child = LoopParts.Down(4, facts, Body(change));
    }

    /// <summary>Words that can be selected and copied.</summary>
    internal static TextBox Selectable(string text, double size, Brush ink, FontFamily? font = null) => new() { Text = text, IsReadOnly = true, BorderThickness = new(0), Background = Brushes.Transparent, Foreground = ink, FontSize = size, FontFamily = font ?? Theme.Font, TextWrapping = TextWrapping.Wrap, Padding = new(0), Margin = new(-2, 0, 0, 0), IsTabStop = false, SelectionBrush = LoopLook.Sky, CaretBrush = Brushes.Transparent };

    internal static UIElement Body(LoopChange change)
    {
        var stack = new StackPanel();
        void Caption(string text, (int Added, int Removed)? counts = null)
        {
            var ends = new List<FrameworkElement>();
            if (counts is { } count) { ends.Add(LoopLook.Text("+" + LoopFormat.Count(count.Added), 12, LoopLook.Lime, FontWeights.SemiBold)); ends.Add(LoopLook.Text("−" + LoopFormat.Count(count.Removed), 12, LoopLook.Bad, FontWeights.SemiBold)); }
            if (change.Moved > 0) ends.Add(LoopLook.Text($"{LoopFormat.Count(change.Moved)} moved", 12, LoopLook.Ink3));
            var row = LoopParts.Row([], LoopLook.Text(text, 12.5, LoopLook.Ink2, FontWeights.Medium), ends);
            row.Margin = new(14, 10, 14, 10);
            stack.Children.Add(row);
        }
        void Note(string text) => stack.Children.Add(new Border { Child = LoopLook.Text(text, 12, LoopLook.Ink3, wrap: true), Padding = new(14, 9, 14, 10), BorderBrush = LoopLook.Line, BorderThickness = new(0, 1, 0, 0) });
        if (change.Hunks.Length > 0)
        {
            Caption(ChangeWords.Text(change.Lines.Added, change.Lines.Removed, "line"), (change.Lines.Added, change.Lines.Removed));
            stack.Children.Add(Lines(change.Hunks, change.IsCode));
            if (change.Lines.Truncated) Note("Only the start of this change is shown. The whole file is in its history.");
        }
        else if (change.Cells.Length + change.RowsAdded.Length + change.RowsRemoved.Length > 0)
        {
            Caption(change.TableSummary);
            foreach (var cell in change.Cells) stack.Children.Add(Value(cell, false));
            void Rows(string title, string[] keys, int total, Brush dot)
            {
                if (keys.Length == 0) return;
                var words = LoopLook.Text(string.Join(", ", keys.Select(ChangeWords.Row)) + (total > keys.Length ? $" and {LoopFormat.Count(total - keys.Length)} more" : ""), 12.5, LoopLook.Ink2, wrap: true);
                stack.Children.Add(new Border { Child = LoopParts.Row([new Ellipse { Width = 7, Height = 7, Fill = dot }, LoopLook.Text(title, 12.5, weight: FontWeights.Medium)], words), Padding = new(14, 9, 14, 10), BorderBrush = LoopLook.Line, BorderThickness = new(0, 1, 0, 0) });
            }
            Rows("Rows added", change.RowsAdded, change.Table.Added, LoopLook.Lime);
            Rows("Rows removed", change.RowsRemoved, change.Table.Removed, LoopLook.Bad);
        }
        else if (change.Fields.Length > 0)
        {
            Caption(LoopFormat.Of(change.Fields.Length, "field") + " changed");
            foreach (var field in change.Fields) stack.Children.Add(Value(field, true));
        }
        else if (change.Values.Length > 0)
        {
            Caption(ChangeWords.Values(change));
            var typed = change.Values.Where(value => !value.Recalculated).ToArray();
            var worked = change.Values.Where(value => value.Recalculated).ToArray();
            foreach (var value in typed.Length == 0 ? worked : typed) stack.Children.Add(Value(value, false));
            if (typed.Length > 0 && worked.Length > 0)
            {
                var inside = new StackPanel { Visibility = Visibility.Collapsed };
                var arrow = Theme.Icon("\uE76C", 9, LoopLook.Ink3);
                var fold = LoopLook.Clickable(LoopParts.Row([arrow], LoopLook.Text(ChangeWords.Fold(Math.Max(change.Recalculated, worked.Length), typed.Length), 12.5, LoopLook.Ink2)), () =>
                {
                    using var dark = LoopLook.As(true);
                    if (inside.Children.Count == 0) foreach (var value in worked) inside.Children.Add(Value(value, false));
                    inside.Visibility = inside.Visibility == Visibility.Visible ? Visibility.Collapsed : Visibility.Visible;
                    arrow.Text = inside.Visibility == Visibility.Visible ? "\uE70D" : "\uE76C";
                }, "Show the formula cells");
                (fold.Padding, fold.CornerRadius) = (new(14, 9, 14, 10), new(0));
                stack.Children.Add(fold);
                stack.Children.Add(inside);
            }
            if (change.ValueCount > change.Values.Length) Note($"And {LoopFormat.Count(change.ValueCount - change.Values.Length)} more. The file’s viewer tints every one.");
        }
        else if (change.Files.Length > 0)
        {
            Caption(LoopFormat.Of(change.FileCount, "file") + " recorded");
            foreach (var (kind, path, previous) in change.Files)
            {
                var name = LoopLook.Text(path + (previous == null ? "" : $"  from {previous}"), 12.5, LoopLook.Ink);
                name.ToolTip = path;
                var status = ChangeWords.Status(kind);
                stack.Children.Add(new Border { Child = LoopParts.Row([TypeIcon.View(LoopFormat.Extension(path), 18)], name, [LoopLook.Text(status.Title, 12, LoopChangesPage.Ink(status.Tone))]), Padding = new(14, 7, 14, 7), BorderBrush = LoopLook.Line, BorderThickness = new(0, 1, 0, 0) });
            }
            if (change.FileCount > change.Files.Length) Note($"And {LoopFormat.Count(change.FileCount - change.Files.Length)} more.");
        }
        else { var words = LoopLook.Text(ChangeWords.Nothing(change), 12.5, LoopLook.Ink2, wrap: true); words.Margin = new(14, 12, 14, 13); stack.Children.Add(words); }
        return new Border { Child = stack, Background = LoopLook.Panel, BorderBrush = LoopLook.Line, BorderThickness = new(1), CornerRadius = new(12), ClipToBounds = true };
    }

    /// <summary>Lines with their numbers, signs and the words that differ marked.</summary>
    internal static UIElement Lines(LoopChange.Line[][] hunks, bool code)
    {
        var widest = hunks.SelectMany(hunk => hunk).Max(line => Math.Max(line.Before ?? 0, line.After ?? 0));
        var gutter = widest.ToString(CultureInfo.InvariantCulture).Length * 8 + 16;
        var stack = new StackPanel();
        for (var i = 0; i < hunks.Length; i++)
        {
            if (i > 0) stack.Children.Add(new Border { Height = 18, Background = Theme.Solid(0x2E000000), Child = LoopLook.Text("⋯", 11, LoopLook.Ink3), Padding = new(gutter - 6, 0, 0, 0) });
            var marks = ChangeWords.Marks(hunks[i]);
            for (var j = 0; j < hunks[i].Length; j++) stack.Children.Add(Line(hunks[i][j], marks.GetValueOrDefault(j) ?? [], gutter, code));
        }
        return stack;
    }

    private static UIElement Line(LoopChange.Line line, List<(int Start, int Length)> marks, double gutter, bool code)
    {
        bool added = line.Kind == "add", removed = line.Kind == "remove";
        var ink = added ? LoopLook.Lime : LoopLook.Bad;
        var words = new TextBlock { FontFamily = code ? Theme.Mono : Theme.Font, FontSize = code ? 12 : 13, Foreground = added || removed ? LoopLook.Ink : LoopLook.Ink2, TextWrapping = TextWrapping.Wrap, Margin = new(2, 1, 12, 2) };
        var tint = Theme.Tint(((SolidColorBrush)ink).Color, added ? 0.26 : 0.4);
        var at = 0;
        foreach (var (start, length) in marks.Where(mark => mark.Start >= 0 && mark.Start + mark.Length <= line.Text.Length).OrderBy(mark => mark.Start))
        {
            if (start < at) continue;
            if (start > at) words.Inlines.Add(new Run(line.Text[at..start]));
            words.Inlines.Add(new Run(line.Text.Substring(start, length)) { Background = tint });
            at = start + length;
        }
        words.Inlines.Add(new Run(at < line.Text.Length ? line.Text[at..] : at == 0 ? " " : ""));
        TextBlock Number(int? value) => new() { Text = value?.ToString(CultureInfo.InvariantCulture) ?? "", Width = gutter, TextAlignment = TextAlignment.Right, Padding = new(0, 0, 8, 0), FontFamily = Theme.Mono, FontSize = 11, Foreground = LoopLook.Ink3, VerticalAlignment = VerticalAlignment.Top, Margin = new(0, 2, 0, 0) };
        var row = new DockPanel { Background = added ? Theme.Tint(((SolidColorBrush)LoopLook.Lime).Color, 0.085) : removed ? Theme.Tint(((SolidColorBrush)LoopLook.Bad).Color, 0.14) : Brushes.Transparent };
        if (gutter > 0) { row.Children.Add(Number(line.Before)); row.Children.Add(Number(line.After)); }
        row.Children.Add(new TextBlock { Text = added ? "+" : removed ? "−" : "", Width = 18, TextAlignment = TextAlignment.Center, Foreground = ink, FontFamily = Theme.Mono, FontSize = 12, VerticalAlignment = VerticalAlignment.Top, Margin = new(0, 1, 0, 0) });
        row.Children.Add(words);
        return row;
    }

    internal static UIElement Value(LoopChange.Value value, bool code)
    {
        var (word, dot) = value.Recalculated ? ("Recalculated", LoopLook.Ink3) : value.Kind switch { "added" => ("Added", LoopLook.Lime), "removed" => ("Removed", LoopLook.Bad), _ => ("Changed", LoopLook.Sky) };
        static bool Fits(string? text) => text == null || text.Length <= ShortLength && !text.Contains('\n');
        var isShort = Fits(value.Before) && Fits(value.After);
        var left = new List<FrameworkElement> { new Ellipse { Width = 7, Height = 7, Fill = dot, ToolTip = word } };
        if (value.Place != null) left.Add(LoopLook.Text(value.Place, 12.5, weight: FontWeights.SemiBold));
        UIElement? middle = value.Label == null ? null : LoopLook.Text(value.Label, 12.5, LoopLook.Ink2);
        var font = code ? Theme.Mono : null;
        Border Chip(string text, Brush ink, double depth) { var words = LoopLook.Text(text.Length == 0 ? "empty" : text, 12.5); if (font != null) words.FontFamily = font; words.MaxWidth = 260; words.ToolTip = text; return new() { Child = words, Background = Theme.Tint(((SolidColorBrush)ink).Color, depth), CornerRadius = new(5), Padding = new(6, 1, 6, 2) }; }
        var right = new List<FrameworkElement>();
        if (isShort)
        {
            if (value.Before != null) right.Add(Chip(value.Before, LoopLook.Bad, 0.16));
            if (value.Before != null && value.After != null) right.Add(LoopLook.Text("→", 12.5, LoopLook.Ink3));
            if (value.After != null) right.Add(Chip(value.After, LoopLook.Lime, 0.12));
        }
        else right.Add(LoopLook.Text(word, 12, LoopLook.Ink3));
        UIElement body = LoopParts.Row(left, middle as FrameworkElement ?? new Border(), right);
        if (!isShort)
        {
            var lines = new List<LoopChange.Line>();
            if (value.Before != null) lines.Add(new("remove", value.Before, null, null));
            if (value.After != null) lines.Add(new("add", value.After, null, null));
            var marks = ChangeWords.Marks(lines);
            var passages = new StackPanel();
            for (var i = 0; i < lines.Count; i++) passages.Children.Add(Line(lines[i], marks.GetValueOrDefault(i) ?? [], 0, code));
            body = LoopParts.Down(8, body, new Border { Child = passages, CornerRadius = new(8), ClipToBounds = true });
        }
        return new Border { Child = body, Padding = new(14, 8, 14, 9), BorderBrush = LoopLook.Line, BorderThickness = new(0, 1, 0, 0) };
    }
}
