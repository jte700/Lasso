using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Shapes;
using System.Windows.Threading;
using Lasso.Windows.Assist;
using Lasso.Windows.Core;

namespace Lasso.Windows.Ui;

/// <summary>
/// The Loop's sidebar: search, the pages, and every directory with its folders and files unfolding
/// under it and what is happening in each. Mirrors LoopSidebar.
/// </summary>
internal sealed class LoopSidebar : DockPanel
{
    private abstract record Row(string Key);
    private sealed record Search() : Row("search");
    private sealed record PageRow(string Section, string Title, string Glyph, string? Help) : Row(Section);
    private sealed record Heading(string Title) : Row("heading:" + Title);
    private sealed record Filter() : Row("filter");
    private sealed record Words(string Text) : Row("words:" + Text);
    private sealed record Folder(LoopDirectory Directory, bool Open, bool Turns, bool Work) : Row(LoopStore.DirectoryPrefix + Directory.Id);
    private sealed record Inner(string Fold, string Name, string Path, int Depth) : Row(Fold) { public string Directory { get; init; } = ""; }
    private sealed record FileRow(LoopSource Source, int Depth) : Row("file:" + Source.Id);
    private sealed record ChipRow(ReviewMark Mark, LoopSource Source, int Depth) : Row("chip:" + Mark.Item.Id + ":" + Source.Id);

    private static readonly PageRow[] Pages =
    [
        new(LoopStore.Changes, "Recent Changes", "\uE81C", "Every save in your directories, and who made it."),
        new(LoopStore.Reviews, "Review Changes", "\uE8F2", "Edits waiting for approval, and reviews asked of people."),
        new(LoopStore.Review, "Needs Review", "\uE7BA", "Figures and passages you cited that have changed in their source since."),
        new(LoopStore.Links, "Links", "\uE71B", "The links you shared and received, and the version each shows."),
        new(LoopStore.Network, "Network", "\uE968", "Which files cite, name and link to each other."),
    ];

    private readonly LassoHost host;
    private readonly LoopStore store;
    private readonly LoopList list;
    private readonly LoopNotices notices;
    private readonly TextBox filter, search;
    private readonly Border filterFrame, searchFrame, account = new(), foot = new();
    private readonly DispatcherTimer clock = new() { Interval = TimeSpan.FromSeconds(30) }, signing = new() { Interval = TimeSpan.FromSeconds(1.5) };
    private List<Row> rows = [];
    private readonly LoopReviewPeek peek;
    private ReviewMarks marks = ReviewMarks.Empty;
    private JsonElement person;
    private DateTimeOffset asked;
    private string? accountProblem;

    internal LoopSidebar(LassoHost host, LoopStore store, LoopNotices notices)
    {
        (this.host, this.store, this.notices) = (host, store, notices);
        peek = new(store, this);
        Background = LoopParts.Sidebar;
        (filterFrame, filter) = LoopParts.Field("Filter directories…", glyph: "\uE721", size: 12.5);
        filterFrame.Margin = new(12, 0, 12, 6);
        filter.TextChanged += (_, _) => Refresh();
        (searchFrame, search) = LoopParts.Field("Search", glyph: "\uE721", size: 13.5);
        searchFrame.Margin = new(8, 0, 8, 2);
        search.TextChanged += (_, _) => store.SearchFor(search.Text);
        search.PreviewKeyDown += (_, e) => { if (e.Key == Key.Escape) { e.Handled = true; search.Text = ""; list!.Focus(); } };
        list = new(Build) { Focusable = true, FocusVisualStyle = null, Padding = new(0, 8, 0, 20) };
        AutomationProperties.SetName(list, "The Loop’s sidebar");
        list.KeyDown += Pressed;
        clock.Tick += (_, _) => Refresh();
        signing.Tick += (_, _) => CheckSigning();
        Loaded += (_, _) => { clock.Start(); LoadAccount(true); };
        Unloaded += (_, _) => { clock.Stop(); signing.Stop(); };
        SetDock(foot, Dock.Bottom);
        SetDock(account, Dock.Bottom);
        Children.Add(foot);
        Children.Add(account);
        Children.Add(list);
        store.Changed += Refresh;
        store.SelectionChanged += Refresh;
        ShowAccount();
        Refresh();
    }

    /// <summary>Puts the caret in the search box the pages without one of their own share.</summary>
    internal void FocusSearch() { if (searchFrame.IsVisible) { search.Focus(); search.SelectAll(); } }

    private static bool Open(string title) => !HostSettings.Current.CollapsedSections.Contains("loop:" + title);

    internal void Refresh()
    {
        var next = new List<Row> { new Search(), new PageRow(LoopStore.Sources, "Sources", "\uE81E", "Every file in your directories"), new Heading("Activity") };
        if (Open("Activity")) next.AddRange(Pages);
        marks = new(store.Inbox.Items);
        var directories = store.Folders(false).Concat(store.Folders(true)).ToArray();
        var query = filter.Text.Trim();
        var shown = directories.Where(directory => query.Length == 0 || directory.Name.Contains(query, StringComparison.CurrentCultureIgnoreCase) || directory.RootPath.Contains(query, StringComparison.CurrentCultureIgnoreCase)).ToArray();
        var hour = DateTimeOffset.Now.AddHours(-1);
        var pinned = shown.Where(directory => !directory.IsApp && store.IsPinned(directory.Id)).ToArray();
        var active = shown.Where(directory => !directory.IsApp && !store.IsPinned(directory.Id) && Last(directory) > hour).ToArray();
        void Group(string title, IEnumerable<LoopDirectory> group, bool always = false)
        {
            var listed = group.ToArray();
            if (listed.Length == 0 && !always) return;
            next.Add(new Heading(title));
            if (!Open(title)) return;
            if (always && directories.Length > 10) next.Add(new Filter());
            foreach (var directory in listed) Unfold(next, directory, title == "Active");
            if (always && store.HasLoaded && !directories.Any(directory => !directory.IsApp)) next.Add(new Words("No work directories yet."));
            else if (always && query.Length > 0 && shown.Length == 0) next.Add(new Words("No matching directories."));
        }
        Group("Pinned", pinned);
        Group("Active", active);
        Group("Directories", shown.Where(directory => !directory.IsApp).Except(pinned).Except(active), true);
        Group("Connected apps", shown.Where(directory => directory.IsApp));
        rows = next;
        peek.Close();
        list.Show(rows);
        ShowFoot();
    }

    private void Unfold(List<Row> into, LoopDirectory directory, bool work)
    {
        var turns = directory.FileCount > 0 || store.FilesIn(directory.Id).Any();
        var open = turns && store.IsOpen(LoopStore.FolderKey(directory.Id));
        into.Add(new Folder(directory, open, turns, work));
        if (!open) return;
        foreach (var row in store.Tree(directory.Id).Rows(path => store.IsOpen(LoopStore.FolderKey(directory.Id, path))))
        {
            if (row.File is not { } file) { into.Add(new Inner(LoopStore.FolderKey(directory.Id, row.Path), row.Name, row.Path, row.Depth + 1) { Directory = directory.Id }); continue; }
            into.Add(new FileRow(file, row.Depth + 1));
            into.AddRange(marks.At(directory.Id, file.Path).Select(mark => new ChipRow(mark, file, row.Depth + 1)));
        }
    }

    private DateTimeOffset? Last(LoopDirectory directory) => store.Activity.Latest.GetValueOrDefault(directory.Id)?.At ?? directory.LastEditedAt;

    /// <summary>The row that is marked: the file when it is unfolded here, or else its page.</summary>
    private string Marked => store.Selected is { } id && rows.Any(row => row is FileRow file && file.Source.Id == id) ? "file:" + id : store.Section;

    // MARK: Rows

    private UIElement Build(object item) => (Row)item switch
    {
        Search => SearchRow(),
        PageRow page => Line(page, Theme.Icon(page.Glyph, 15, LoopParts.Rest), page.Title, 0, null, _ => { if (page.Section == LoopStore.Changes) store.ChangesBy = null; store.Go(page.Section); }, Cues(page), page.Help),
        Heading heading => HeadingRow(heading.Title),
        Filter => Detached(filterFrame),
        Words words => new Border { Child = LoopLook.Text(words.Text, 13, LoopParts.Dim), Padding = new(15, 6, 8, 6) },
        Folder folder => DirectoryRow(folder),
        Inner inner => Line(inner, Theme.Icon(store.IsOpen(inner.Fold) ? "\uE838" : "\uE8B7", 14, LoopParts.Rest), inner.Name, inner.Depth, store.IsOpen(inner.Fold), _ => store.Toggle(inner.Fold), store.IsOpen(inner.Fold) || LoopReviewPeek.Dots(marks.At(inner.Directory, inner.Path)) is not { } dots ? [] : [dots], inner.Path),
        ChipRow chip => peek.Chip(chip.Mark, 8 + 7 + chip.Depth * 16 + 19),
        FileRow file => FileLine(file),
        _ => new Border(),
    };

    private static UIElement Detached(FrameworkElement element) { if (element.Parent is Border old) old.Child = null; return element; }

    private UIElement SearchRow()
    {
        if (!store.ShowsSources) return Detached(searchFrame);
        if (search.Text.Length > 0) search.Text = "";
        return Line(new Search(), Theme.Icon("\uE721", 15, LoopParts.Rest), "Search", 0, null, _ => store.AskSearch(), [], "Search the sources (Ctrl+F)");
    }

    private Border Line(Row row, FrameworkElement icon, string title, int depth, bool? open, Action<bool> click, IEnumerable<FrameworkElement> cues, string? help)
    {
        var chosen = row.Key == Marked;
        icon.Width = 18;
        var left = new List<FrameworkElement>();
        if (row is not (Search or PageRow)) left.Add(Chevron(open));
        left.Add(icon);
        var name = LoopLook.Text(title, 13.5, chosen ? Brushes.White : LoopParts.Rest);
        var face = new Border { Child = LoopParts.Row(left, name, cues, 7), Padding = new(7 + depth * 16, 0, 8, 0), Height = 32 };
        return Pressable(face, chosen, click, title, help);
    }

    private static FrameworkElement Chevron(bool? open)
    {
        var mark = Theme.Icon(open == true ? "\uE70D" : "\uE76C", 9, LoopParts.Quiet);
        mark.Width = 12;
        mark.Visibility = open == null ? Visibility.Hidden : Visibility.Visible;
        return mark;
    }

    private Border Pressable(UIElement face, bool chosen, Action<bool> click, string name, string? help)
    {
        Brush rest = chosen ? Theme.Solid(0x1AFFFFFF) : Brushes.Transparent, over = chosen ? rest : Theme.Solid(0x0FFFFFFF);
        var area = new Border { Child = face, Background = rest, CornerRadius = new(8), Margin = new(8, 0, 8, 1), ToolTip = help };
        AutomationProperties.SetName(area, name);
        if (chosen) AutomationProperties.SetItemStatus(area, "Selected");
        area.MouseEnter += (_, _) => area.Background = over;
        area.MouseLeave += (_, _) => area.Background = rest;
        area.MouseLeftButtonDown += (_, e) => { e.Handled = true; list.Focus(); click(e.ClickCount == 2); };
        return area;
    }

    private UIElement HeadingRow(string title)
    {
        var open = Open(title);
        var words = LoopParts.Across(6, LoopLook.Text(title, 13, LoopParts.Quiet), Theme.Icon(open ? "\uE70D" : "\uE76C", 8, LoopParts.Quiet));
        var fold = Theme.Clickable(words, () =>
        {
            var folded = HostSettings.Current.CollapsedSections;
            if (!folded.Remove("loop:" + title)) folded.Add("loop:" + title);
            HostSettings.Current.Save();
            Refresh();
        }, open ? $"Fold {title} away" : $"Show {title}");
        fold.HorizontalAlignment = HorizontalAlignment.Left;
        var tools = new List<FrameworkElement>();
        if (title == "Directories")
        {
            var order = HostSettings.Current.LoopDirectoryOrder;
            Border sort = null!;
            sort = LoopParts.Tool("\uE8CB", () => LoopMenu.Show(sort, Enum.GetValues<LoopOrder>().Select(each => new LoopMenu.Item(each.Title(), () => { HostSettings.Current.LoopDirectoryOrder = each; HostSettings.Current.Save(); Refresh(); }, each == order)).Prepend(new("Sort Directories By", Heading: true))), "Sort Directories By " + order.Title(), 13);
            tools.Add(sort);
            tools.Add(LoopParts.Tool("\uE710", host.AddDirectories, "Add a directory", 12));
        }
        var row = LoopParts.Row([fold], null, tools, 0);
        (row.Margin, row.Height) = (new(12, 8, 8, 2), 28);
        return row;
    }

    private static StackPanel Dot(int count, Brush color, string help)
    {
        var dot = LoopParts.Across(4, new Ellipse { Width = 6, Height = 6, Fill = color }, LoopLook.Text(LoopFormat.Count(count), 12.5, LoopParts.Dim));
        dot.ToolTip = help;
        return dot;
    }

    private static TextBlock Aged(DateTimeOffset? date) => LoopLook.Text(date == null ? "" : LoopFormat.Age(date), 12.5, LoopParts.Dim);

    private IEnumerable<FrameworkElement> Cues(PageRow page)
    {
        var activity = store.Activity;
        switch (page.Section)
        {
            case LoopStore.Sources when store.Overview.Sources.Count > 0:
                yield return LoopLook.Text(LoopFormat.Count(store.Overview.Sources.Count), 12.5, LoopParts.Dim);
                break;
            case LoopStore.Changes when activity.Newest != null:
                var age = Aged(activity.Newest);
                age.ToolTip = $"{LoopFormat.Of(store.Overview.History.Count, "change")} in the last two weeks, the latest {LoopFormat.Ago(activity.Newest)}";
                yield return age;
                break;
            case LoopStore.Reviews when store.Inbox.Waiting > 0:
                foreach (var face in ReviewFaces(null)) yield return face;
                yield return Dot(store.Inbox.Waiting, LoopLook.Sky, store.Inbox.Waiting == 1 ? "1 review waits to be approved" : $"{store.Inbox.Waiting} reviews wait to be approved");
                break;
            case LoopStore.Review when store.ReviewCount > 0:
                yield return Dot(store.ReviewCount, LoopParts.Busy, store.ReviewCount == 1 ? "1 item needs review" : $"{store.ReviewCount} items need review");
                break;
            case LoopStore.Links:
                var (working, drifted) = activity.AllLinks;
                var words = LoopActivity.LinkWords(working, drifted, store.Overview.Received.Count);
                if (working > 0) yield return Dot(working, LoopParts.Done, words);
                if (drifted > 0) yield return Dot(drifted, LoopParts.Busy, words);
                if (working + drifted == 0 && store.Overview.Received.Count > 0) yield return LoopLook.Text(LoopFormat.Count(store.Overview.Received.Count), 12.5, LoopParts.Dim);
                break;
        }
    }

    private IEnumerable<FrameworkElement> ReviewFaces(string? directory)
    {
        var names = store.Inbox.Items.Where(item => item.IsWaiting && (directory == null || item.DirectoryId == directory))
            .SelectMany(item => item.IsRequest ? item.Reviewers.Select(person => (person.Name, You: false)) : item.From.Select(actor => (Name: actor.Shown, You: actor.IsMe))).Distinct().Take(3).ToArray();
        if (names.Length == 0) yield break;
        var stack = new StackPanel { Orientation = Orientation.Horizontal, ToolTip = string.Join(", ", names.Select(name => name.Name)) };
        foreach (var (name, you) in names) { var face = Faces.View(name, 15, you); if (stack.Children.Count > 0) face.Margin = new(-4, 0, 0, 0); stack.Children.Add(face); }
        yield return stack;
    }

    private UIElement DirectoryRow(Folder row)
    {
        var directory = row.Directory;
        var chosen = Marked == row.Key;
        var key = LoopStore.FolderKey(directory.Id);
        var latest = store.Activity.Latest.GetValueOrDefault(directory.Id);
        var live = LoopActivity.IsLive(latest?.At);
        var waiting = store.Inbox.In(directory.Id).ToArray();
        var chevron = Chevron(row.Turns ? row.Open : null);
        var turn = new Border { Child = chevron, Background = Brushes.Transparent, Padding = new(0, 8, 0, 8) };
        if (row.Turns) turn.MouseLeftButtonDown += (_, e) => { e.Handled = true; store.Toggle(key); };
        var left = new List<FrameworkElement> { turn, LoopParts.Monogram(directory) };
        (string Text, Brush Ink, string Help)? status = !directory.Active ? ("Paused", LoopParts.Dim, "Lasso is not reading this directory") : directory.Offline ? ("Away", LoopParts.Dim, "Its drive is not connected")
            : live ? ("Changing", LoopParts.Busy, "Changed in the last ten minutes") : waiting.Length > 0 ? ("Review", LoopParts.Reviewing, "Edits wait for approval") : null;
        if (status is { } state) { var words = LoopLook.Text(state.Text, 13.5, state.Ink); words.ToolTip = state.Help; left.Add(words); }

        var cues = new List<FrameworkElement>();
        if (directory.Issue is { } issue) { var sign = Theme.Icon("\uE7BA", 12, LoopParts.Busy); sign.ToolTip = issue; cues.Add(sign); }
        if (store.Activity.Waiting.GetValueOrDefault(directory.Id) is > 0 and var count) cues.Add(Dot(count, LoopParts.Busy, count == 1 ? "1 item needs review" : $"{count} items need review"));
        if (store.Activity.Links.TryGetValue(directory.Id, out var links) && links.Working + links.Drifted > 0) { var sign = Theme.Icon("\uE71B", 12, links.Drifted > 0 ? LoopParts.Busy : LoopParts.Dim); sign.ToolTip = LoopActivity.LinkWords(links.Working, links.Drifted, 0); cues.Add(sign); }
        if (!row.Open && LoopReviewPeek.Dots(marks.At(directory.Id)) is { } dots) cues.Add(dots);
        if (Last(directory) is { } last) cues.Add(Aged(last));

        var face = new StackPanel { Children = { new Border { Child = LoopParts.Row(left, LoopLook.Text(directory.Name, 13.5, chosen ? Brushes.White : LoopParts.Rest), cues, 6), Height = 32 } } };
        if (!row.Open && (chosen || row.Work && live) && store.Activity.Preview(directory.Id) is { } entry) face.Children.Add(Preview(entry, directory, live));
        var home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        var area = Pressable(new Border { Child = face, Padding = new(7, 0, 8, 0) }, chosen, twice =>
        {
            if (twice) { if (directory.Available && !directory.Offline && !directory.IsApp) SourceOpener.OpenFolder(directory.RootPath); return; }
            if (chosen) { if (row.Turns) store.Toggle(key); return; }
            store.Go(row.Key);
            if (!row.Open && row.Turns) store.Toggle(key);
        }, directory.Name, $"{directory.Place(home)} · {LoopFormat.Of(directory.FileCount, "file")}");
        area.ContextMenuOpening += (_, _) => area.ContextMenu = LoopMenu.Make(LoopParts.DirectoryMenu(store, directory));
        area.ContextMenu = LoopMenu.Make([]);
        return area;
    }

    private UIElement Preview(LoopEntry entry, LoopDirectory directory, bool live)
    {
        var who = ChangeWords.Who(entry.Actor, entry.Source);
        var name = LoopLook.Text(entry.Path is { } path ? LoopFormat.Name(path) : directory.Name, 12, LoopLook.Ink2);
        name.TextTrimming = TextTrimming.CharacterEllipsis;
        var row = LoopParts.Row([Faces.View(LoopActivity.EditorName(entry, Faces.Me), 14, entry.Actor?.IsYou == true)], name, [LoopLook.Text(entry.ValueCaption(directory.Name) ?? ChangeWords.Status(entry.Change).Title, 11, LoopParts.Dim)], 5);
        var area = Theme.Clickable(row, () => { store.ChangesBy = null; store.ChangeFocus = entry.Id; store.Go(LoopStore.Changes); }, $"{who.Name}, {LoopFormat.Ago(entry.At)}. Show this change");
        (area.Margin, area.Padding) = (new(38, 0, 0, 5), new(4, 2, 4, 3));
        return area;
    }

    private UIElement FileLine(FileRow row)
    {
        var source = row.Source;
        var cues = new List<FrameworkElement>();
        if (store.Activity.WaitingFiles.Contains(source.Id)) cues.Add(new Ellipse { Width = 6, Height = 6, Fill = LoopParts.Busy, ToolTip = "Needs review" });
        if (source.ActiveShares > 0) { var link = Theme.Icon("\uE71B", 11, LoopParts.Dim); link.ToolTip = "Shared with a working link"; cues.Add(link); }
        if (store.Activity.RecentChange(source.Id) is { } change)
        {
            var face = Faces.View(LoopActivity.EditorName(change, Faces.Me), 14, change.Actor?.IsYou == true);
            face.ToolTip = $"{LoopActivity.EditorName(change, Faces.Me)}, {LoopFormat.Ago(change.At)}";
            cues.Add(face);
            cues.Add(Aged(change.At));
        }
        var area = Line(row, TypeIcon.View(source.Extension), source.Name, row.Depth, null, twice => { if (twice) store.Edit(source); else store.ShowFromOutline(source.Id); }, cues, source.Path);
        area.ContextMenu = LoopMenu.Make([]);
        area.ContextMenuOpening += (_, _) => area.ContextMenu = LoopMenu.Make(LoopParts.SourceMenu(store, source));
        DragsFile(area, store, source);
        return area;
    }

    /// <summary>A file's row can be dragged out into a folder, a message or another app.</summary>
    internal static void DragsFile(FrameworkElement row, LoopStore store, LoopSource source)
    {
        Point? from = null;
        row.PreviewMouseLeftButtonDown += (_, e) => from = e.GetPosition(row);
        row.PreviewMouseMove += (_, e) =>
        {
            if (from is not { } start || e.LeftButton != MouseButtonState.Pressed) { from = null; return; }
            var moved = e.GetPosition(row) - start;
            if (Math.Abs(moved.X) < SystemParameters.MinimumHorizontalDragDistance && Math.Abs(moved.Y) < SystemParameters.MinimumVerticalDragDistance) return;
            from = null;
            if (store.FileOf(source) is { } file) DragDrop.DoDragDrop(row, new DataObject(DataFormats.FileDrop, new[] { file }), DragDropEffects.Copy);
        };
    }

    // MARK: Keys

    private void Pressed(object sender, KeyEventArgs e)
    {
        var stops = rows.Where(row => row is PageRow or Folder or FileRow).ToList();
        var at = stops.FindIndex(row => row.Key == Marked);
        switch (e.Key)
        {
            case Key.Up or Key.Down:
                e.Handled = true;
                var to = Math.Clamp(at + (e.Key == Key.Down ? 1 : -1), 0, stops.Count - 1);
                if (to == at || stops.Count == 0) return;
                if (stops[to] is FileRow next) store.ShowFromOutline(next.Source.Id); else store.Go(stops[to].Key);
                if (rows.FirstOrDefault(row => row.Key == Marked) is { } shown) list.Reveal(shown);
                list.Focus();
                break;
            case Key.Left or Key.Right when at >= 0 && stops[at] is Folder { Turns: true } folder && folder.Open != (e.Key == Key.Right):
                e.Handled = true;
                store.Toggle(LoopStore.FolderKey(folder.Directory.Id));
                break;
            case Key.Left when at >= 0 && stops[at] is FileRow file:
                e.Handled = true;
                if (store.IsOpen(LoopStore.FolderKey(file.Source.DirectoryId, file.Source.Folder))) store.Toggle(LoopStore.FolderKey(file.Source.DirectoryId, file.Source.Folder));
                break;
            case Key.Enter when at >= 0 && stops[at] is FileRow opened:
                e.Handled = true;
                store.Edit(opened.Source);
                break;
        }
    }

    // MARK: Account and foot

    private void ShowFoot()
    {
        var problem = store.Problem != null;
        var status = problem ? store.HasLoaded ? "Couldn’t refresh: showing the last copy. Click to try again." : "Waiting for Lasso’s library" : store.HasLoaded ? "Up to date. Click to read the library again." : "Reading your library…";
        var row = new System.Windows.Controls.Primitives.UniformGrid { Rows = 1, Height = 44, Margin = new(8, 0, 8, 0) };
        foreach (var tool in new[] { LoopParts.Tool("\uE713", () => host.OpenSettings(), "Open Lasso’s Settings", 16), LoopParts.Tool("\uE8F4", host.AddDirectories, "Add a directory", 16), LoopParts.Tool("\uE72C", store.Reload, status, 15, problem ? LoopParts.Busy : null), notices.Bell(16) }) row.Children.Add(tool);
        foot.Child = row;
    }

    private async void LoadAccount(bool check)
    {
        try
        {
            person = await store.Api.GetAsync("api/account" + (check ? "?check=1" : ""));
            if (person.Bool("signedIn") == true && signing.IsEnabled) { signing.Stop(); Window.GetWindow(this)?.Activate(); }
            else if (signing.IsEnabled && person.Bool("signingIn") != true) signing.Stop();
        }
        catch (Exception error) when (LassoApi.IsExpected(error)) { }
        ShowAccount();
    }

    private void CheckSigning()
    {
        if (DateTimeOffset.Now - asked > TimeSpan.FromMinutes(15)) { signing.Stop(); ShowAccount(); }
        else LoadAccount(false);
    }

    private async void SignIn()
    {
        accountProblem = null;
        try
        {
            var page = (await store.Api.PostAsync("api/account/sign-in", new { deviceName = Environment.MachineName })).Str("url");
            if (Uri.TryCreate(page, UriKind.Absolute, out var url) && (url.Scheme == "https" || url.IsLoopback) && SourceOpener.OpenWeb(page!)) { asked = DateTimeOffset.Now; signing.Start(); }
            else accountProblem = "Lasso couldn’t start signing in.";
        }
        catch (Exception error) when (LassoApi.IsExpected(error)) { accountProblem = error is ApiException ? error.Message : "Lasso couldn’t start signing in."; }
        ShowAccount();
    }

    private async void SignOut()
    {
        try { person = await store.Api.PostAsync("api/account/sign-out"); ShowAccount(); }
        catch (Exception error) when (LassoApi.IsExpected(error)) { LoadAccount(false); }
    }

    private void ShowAccount()
    {
        var signedIn = person.Bool("signedIn") == true;
        var user = person.Get("user");
        string name = user.Str("name")?.Trim() ?? "", email = user.Str("email") ?? "";
        var title = signing.IsEnabled ? "Signing in…" : signedIn ? name.Length > 0 ? name : email : "Sign in to Lasso";
        var detail = accountProblem ?? (signing.IsEnabled ? "Finish in your browser" : signedIn && name.Length > 0 ? email : null);
        var lines = LoopParts.Down(0, LoopLook.Text(title, 13, LoopParts.Rest, FontWeights.Medium), detail == null ? null : LoopLook.Text(detail, 11.5, accountProblem == null ? LoopParts.Dim : LoopParts.Busy));
        var face = signedIn ? Faces.View(name.Length > 0 ? name : email, 26, you: true) : new Border { Width = 26, Height = 26, CornerRadius = new(13), Background = LoopLook.Raise, Child = Theme.Icon("\uE77B", 13, LoopParts.Dim) };
        var row = LoopParts.Row([face], lines, signing.IsEnabled ? [LoopLook.Clickable(LoopLook.Text("Cancel", 12, LoopParts.Dim), () => { signing.Stop(); ShowAccount(); }, "Cancel signing in")] : null, 9);
        Border area = null!;
        area = LoopLook.Clickable(row, () =>
        {
            if (signing.IsEnabled) return;
            if (!signedIn) { SignIn(); return; }
            LoopMenu.Show(area, [new("Manage Account…", () => { if (person.Str("site") is { } site) SourceOpener.OpenWeb(site.TrimEnd('/') + "/account/"); }), LoopMenu.Line, new("Sign Out", SignOut)], System.Windows.Controls.Primitives.PlacementMode.Top);
        }, signedIn ? email : "Sign in to your Lasso account in your browser");
        (area.Padding, area.Margin, area.Height) = (new(7, 0, 7, 0), new(8, 6, 8, 0), 42);
        account.Child = area;
    }
}
