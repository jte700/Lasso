using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Effects;
using Lasso.Windows.Assist;
using Lasso.Windows.Core;

namespace Lasso.Windows.Ui;

/// <summary>Every file Lasso has read, or one directory's, with a search bar over the foot. Mirrors LoopSourcesPage.</summary>
internal sealed class LoopSourcesPage : LoopListPage
{
    private readonly Action addDirectories;
    private readonly LoopSearchBar search;
    private LoopUse use;
    private LoopRank? rank;
    private string? section;

    internal LoopSourcesPage(LoopStore store, Action addDirectories) : base(store)
    {
        this.addDirectories = addDirectories;
        search = new(store, () => { using var dark = LoopLook.As(true); Refresh(); });
        Children.Add(search);
    }

    internal void OpenSearch() => search.Open();
    internal override void Leave() => search.Fold();

    internal override void Refresh()
    {
        if (section != store.Section) { var first = section == null; section = store.Section; (use, rank, Chosen) = (LoopUse.All, null, null); if (!first) { store.Chips = []; list.Scroll?.ScrollToTop(); } }
        if (store.Selected != null) Chosen = store.Selected;
        search.Prompt = store.DirectoryId == null ? "Search sources" : "Search this directory";
        base.Refresh();
        search.Draw();
    }

    internal override bool Press(Key key, ModifierKeys modifiers)
    {
        if (key is Key.F or Key.OemQuestion or Key.Divide && modifiers == ModifierKeys.None) { OpenSearch(); return true; }
        return base.Press(key, modifiers);
    }

    private void Again() { using var dark = LoopLook.As(true); Refresh(); }
    private void Rank(bool byUse) { rank = LoopRank.After(rank, byUse); list.Scroll?.ScrollToTop(); Again(); }
    private string? Arrow(bool byUse) => rank?.ByUse == byUse ? rank.MostFirst ? "↓" : "↑" : null;

    // MARK: The head

    protected override IEnumerable<UIElement> Above()
    {
        var directory = store.Overview.Directory(store.DirectoryId);
        var summary = new LoopSummary(store.Overview, store.DirectoryId);
        var name = LoopLook.Text(directory?.Name ?? "Sources", 40, weight: FontWeights.SemiBold);
        var files = LoopFormat.Of(summary.Total, "file");
        var kinds = summary.Kinds.Count(kind => kind.Value > 0);
        var under = !store.HasLoaded ? store.Problem == null ? "Reading your library…" : "Waiting for Lasso’s library…"
            : directory == null && store.Overview.Directories.Count == 0 ? "No directories yet"
            : files + (directory == null ? store.Overview.Directories.Count == 1 ? " in 1 directory" : $" across {LoopFormat.Count(store.Overview.Directories.Count)} directories" : "") + (kinds > 1 ? $" · {kinds} kinds" : "") + (store.Problem != null ? " · showing the last copy" : "");
        var place = directory == null ? null : LoopLook.Text(directory.Place(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile)), 12.5, LoopLook.Ink3);
        if (place != null) place.ToolTip = directory!.IsApp ? null : directory.RootPath;
        yield return new Border { Child = LoopParts.Down(4, name, LoopLook.Text(under, 14, LoopLook.Ink2), place), Margin = new(Inset, 30, Inset, 18) };
        if (directory?.Issue is { Length: > 0 } issue)
            yield return new Border { Child = LoopParts.Banner(issue, LoopParts.Busy, LoopLook.Button("Try Again", () => store.RetryDirectory(directory.Id))), Margin = new(Inset, 0, Inset, 16) };

        var wide = Inside >= 900;
        var kind = HostSettings.Current.LoopKind;
        UIElement Count(string title, string glyph, int count, bool warns)
        {
            var number = new Border { Child = LoopLook.Text(LoopFormat.Count(count), 11.5, warns ? LoopParts.Busy : LoopLook.Ink, FontWeights.SemiBold), Background = LoopLook.Lift, CornerRadius = new(9), Padding = new(7, 1, 7, 2) };
            return LoopParts.Across(7, Theme.Icon(glyph, 12, LoopLook.Ink2), wide ? LoopLook.Text(title, 12.5, weight: FontWeights.Medium) : null, number);
        }
        var left = new List<FrameworkElement>
        {
            LoopParts.Choices([(directory == null ? "All sources" : "All files", use == LoopUse.All, () => Turn(LoopUse.All)), ("In use", use == LoopUse.Used, () => Turn(LoopUse.Used)), ("Shared", use == LoopUse.Shared, () => Turn(LoopUse.Shared))]),
            LoopParts.MenuButton(kind == null ? "Filter" : LoopLists.KindTitle(kind), () => LoopLists.Kinds.Where(each => each.Kind == null || each.Kind == kind || summary.Kinds.GetValueOrDefault(each.Kind) > 0)
                .Select(each => new LoopMenu.Item($"{each.Title} · {LoopFormat.Count(each.Kind == null ? summary.Total : summary.Kinds.GetValueOrDefault(each.Kind))}", () => { HostSettings.Current.LoopKind = each.Kind; HostSettings.Current.Save(); Again(); }, each.Kind == kind)), kind == null ? "Show one type of file" : $"Showing {LoopLists.KindTitle(kind).ToLowerInvariant()}", kind != null, "\uE71C"),
            LoopParts.Pill(Count("Edited", "\uE70F", summary.ChangedThisWeek, false), () => store.Go(LoopStore.Changes), "Edited", summary.EditedHelp),
            LoopParts.Pill(Count("Active links", "\uE71B", summary.ActiveLinks, summary.Drifted + summary.Expiring > 0), () => store.Go(LoopStore.Links), "Active links", summary.LinksHelp),
        };
        var right = new List<FrameworkElement>();
        if (directory is { IsApp: false, Available: true, Offline: false }) right.Add(LoopParts.Tool("\uE838", () => SourceOpener.OpenFolder(directory.RootPath), "Show in File Explorer"));
        var add = LoopLook.Button("Add directory", addDirectories, true, "\uE710");
        add.ToolTip = "Choose folders for Lasso to read; their files appear here";
        right.Add(add);
        yield return new Border { Child = LoopParts.Row(left, null, right, 10), Margin = new(Inset, 0, Inset, 0) };
    }

    private void Turn(LoopUse next) { use = next; list.Scroll?.ScrollToTop(); Again(); }

    // MARK: The list

    protected override Content Make()
    {
        var files = store.Listed(use);
        var count = files.Count;
        if (rank != null) files = rank.Ranked(files);
        var most = Math.Max(1, files.Count == 0 ? 1 : files.Max(file => file.Activity));
        var recent = store.Activity;
        var directory = store.DirectoryId;
        var rows = files.Select(file => new LoopRow(file.Id, file.Extension, file.Name, FolderOf(file.Path))
        {
            Kind = LoopLists.KindName(file.Kind), Directory = store.Overview.Directory(file.DirectoryId), Source = file, When = LoopFormat.Capitalized(LoopFormat.Ago(file.ModifiedAt)), Status = StatusOf(file, recent),
        }).ToList();
        var columns = new List<LoopColumn> { KindColumn() };
        if (directory == null) columns.Add(DirectoryColumn);
        columns.Add(StatusColumn(126));
        columns.Add(new("Usage", 150, 640, row => Usage(row.Source!, most), () => Rank(true), LoopRank.Help(rank, true), Arrow(true)));
        columns.Add(new("Last edited", 116, 0, row => { var text = LoopLook.Text(row.When, 12.5, LoopLook.Ink2); text.ToolTip = LoopFormat.Full(row.Source!.ModifiedAt); return text; }, () => Rank(false), LoopRank.Help(rank, false), Arrow(false)));
        var kind = HostSettings.Current.LoopKind;
        var empty = !store.HasLoaded ? ("\uE895", "Gathering Your Sources", store.Problem ?? "The Loop is reading Lasso’s library.")
            : !store.FilesIn(directory).Any() ? ("\uE8B7", "No Files Yet", "Add a directory and its files appear here once Lasso has read them.")
            : store.Chips.Count > 0 ? ("\uE721", "No Matches", $"No file here has {string.Join(" and ", store.Chips.Select(chip => $"“{chip}”"))} in its name, folder, directory or kind. Remove a filter from the search bar to see more.")
            : use == LoopUse.Used ? ("\uE721", "No Matches", "Nothing here has been used yet. A file counts once you Tab it into your writing, open it or share it.")
            : use == LoopUse.Shared ? ("\uE721", "No Matches", "Nothing here is shared with a working link.")
            : ("\uE721", "No Matches", $"There are no {LoopLists.KindTitle(kind).ToLowerInvariant()} here. Choose All Kinds from Filter to see every file.");
        return new(use switch { LoopUse.Used => "In use", LoopUse.Shared => "Shared", _ => directory == null ? "All sources" : "All files" },
            rank?.Caption(count) ?? LoopFormat.Of(count, "file") + " · sorted by last edited", rows, columns, empty,
            store.Overview.Truncated ? LoopLook.Text($"Your library is very large; The Loop lists the first {LoopFormat.Count(store.Overview.Sources.Count)} files.", 12.5, LoopLook.Ink2, wrap: true) : null);
    }

    private (string, Brush, bool) StatusOf(LoopSource file, LoopActivity activity)
    {
        if (activity.WaitingFiles.Contains(file.Id) || store.Flagged.Contains(file.Id)) return ("Needs review", LoopParts.Busy, false);
        if (store.Overview.Directory(file.DirectoryId)?.Offline == true) return ("Offline", LoopLook.Ink3, true);
        if (file.ActiveShares > 0) return ("Shared", LoopLook.Sky, false);
        return file.Counts.Total > 0 ? ("In use", LoopLook.Lime, false) : ("Not used", LoopLook.Ink3, true);
    }

    /// <summary>How much a file is used, against the most used one listed.</summary>
    internal static UIElement Usage(LoopSource source, double most = 0)
    {
        var uses = source.Counts.Total;
        var part = most <= 0 ? uses == 0 ? 0 : 1 : Math.Clamp(source.Activity / most, 0, 1);
        var meter = new Border { Width = 42, Height = 5, CornerRadius = new(2.5), Background = LoopLook.Lift, Child = new Border { Width = uses == 0 ? 0 : Math.Max(4, 42 * part), HorizontalAlignment = HorizontalAlignment.Left, CornerRadius = new(2.5), Background = LoopLook.Lime } };
        var row = LoopParts.Across(9, meter, LoopLook.Text(uses == 0 ? "None" : LoopFormat.Of(uses, "use"), 12.5, uses == 0 ? LoopLook.Ink3 : LoopLook.Ink2));
        row.ToolTip = source.Counts.Summary + (source.LastUsedAt == null ? "" : $" · last {LoopFormat.Ago(source.LastUsedAt)}");
        row.HorizontalAlignment = HorizontalAlignment.Left;
        return row;
    }

    protected override IEnumerable<FrameworkElement> Ends(LoopRow row)
    {
        if (row.Source is not { Size: > 0 } source) return [];
        var share = LoopParts.Tool("\uE71B", () => store.AskShare(source), "Share a link to this file", 13);
        share.MouseLeftButtonUp += (_, e) => e.Handled = true;
        return [share];
    }

    protected override void Open(LoopRow row) => store.Select(row.Id);
}

/// <summary>The bar over the foot of the sources, whose words become filters. Mirrors LoopSearchBar.</summary>
internal sealed class LoopSearchBar : StackPanel
{
    private readonly LoopStore store;
    private readonly Action filtered;
    private readonly Border panel = new() { Visibility = Visibility.Collapsed, Background = Theme.Solid(0xFA151513), BorderBrush = LoopLook.Line, BorderThickness = new(1), CornerRadius = new(16), Padding = new(6), Margin = new(0, 0, 0, 8) };
    private readonly WrapPanel chips = new() { VerticalAlignment = VerticalAlignment.Center };
    private readonly TextBox box;
    private readonly TextBlock hint = LoopLook.Text("", 13.5, LoopLook.Ink3);
    private readonly Border bar;
    private IReadOnlyList<string> terms = [];
    private (LoopOverview Of, string? Directory)? known;
    private List<(string Label, LoopLists.RowKind Kind)> rows = [];
    private int at;
    private bool open;

    internal string Prompt { set => hint.Text = value; }

    internal LoopSearchBar(LoopStore store, Action filtered)
    {
        (this.store, this.filtered) = (store, filtered);
        (VerticalAlignment, HorizontalAlignment, MaxWidth, Margin) = (VerticalAlignment.Bottom, HorizontalAlignment.Stretch, 576, new(24, 0, 24, 18));
        box = new() { Background = Brushes.Transparent, BorderThickness = new(0), Foreground = LoopLook.Ink, CaretBrush = LoopLook.Ink, FontSize = 13.5, FontFamily = Theme.Font, MinWidth = 90, VerticalAlignment = VerticalAlignment.Center, SelectionBrush = LoopLook.Sky };
        global::System.Windows.Automation.AutomationProperties.SetName(box, "Search sources");
        hint.IsHitTestVisible = false;
        hint.Margin = new(3, 0, 0, 0);
        var typing = new Grid { Children = { hint, box }, VerticalAlignment = VerticalAlignment.Center };
        var inside = LoopParts.Row([Theme.Icon("\uE721", 15, LoopLook.Ink2), chips], typing, [LoopLook.Text("F", 11.5, LoopLook.Ink3)], 8);
        bar = new() { Child = inside, MinHeight = 56, CornerRadius = new(18), Background = Theme.Solid(0xF5151513), BorderBrush = LoopLook.Line, BorderThickness = new(1), Padding = new(18, 6, 18, 6), Cursor = Cursors.IBeam, Effect = null };
        Children.Add(panel);
        Children.Add(bar);
        bar.MouseLeftButtonDown += (_, e) => { e.Handled = true; Open(); };
        box.TextChanged += (_, _) => { at = 0; hint.Visibility = box.Text.Length == 0 && store.Chips.Count == 0 ? Visibility.Visible : Visibility.Collapsed; if (open) List(); };
        box.GotKeyboardFocus += (_, _) => { if (open) return; open = true; List(); };
        box.PreviewKeyDown += Pressed;
        IsKeyboardFocusWithinChanged += (_, e) => { if (!(bool)e.NewValue) Fold(); };
    }

    internal void Open() { open = true; box.Focus(); List(); }
    internal void Fold() { open = false; panel.Visibility = Visibility.Collapsed; }

    internal void Draw()
    {
        using var dark = LoopLook.As(true);
        chips.Children.Clear();
        foreach (var chip in store.Chips)
        {
            var pill = LoopParts.Pill(LoopParts.Across(6, LoopLook.Text(chip, 12.5, weight: FontWeights.Medium), Theme.Icon("\uE711", 8, LoopLook.Ink2)), () => { store.Chips = store.Chips.Where(each => each != chip).ToList(); filtered(); }, "Remove " + chip);
            (pill.Background, pill.Margin) = (LoopLook.Lift, new(0, 2, 6, 2));
            chips.Children.Add(pill);
        }
        hint.Visibility = box.Text.Length == 0 && store.Chips.Count == 0 ? Visibility.Visible : Visibility.Collapsed;
    }

    /// <summary>Directories, then kinds with the most files first, then files with the latest edited first.</summary>
    private IReadOnlyList<string> Terms()
    {
        if (known is { } last && ReferenceEquals(last.Of, store.Overview) && last.Directory == store.DirectoryId) return terms;
        known = (store.Overview, store.DirectoryId);
        var files = store.FilesIn(store.DirectoryId).ToList();
        return terms = (store.DirectoryId == null ? store.Overview.Directories.Select(directory => directory.Name) : [])
            .Concat(files.GroupBy(file => LoopLists.KindName(file.Kind)).OrderByDescending(group => group.Count()).ThenBy(group => group.Key).Select(group => group.Key))
            .Concat(LoopOrder.LastEdited.Sorted(files).Select(file => file.Name)).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
    }

    private void List()
    {
        using var dark = LoopLook.As(true);
        rows = LoopLists.SearchRows(box.Text, store.Chips, HostSettings.Current.LoopRecents, Terms());
        at = Math.Clamp(at, 0, Math.Max(0, rows.Count - 1));
        var stack = new StackPanel();
        if (rows.Count == 0)
        {
            var words = LoopLook.Text("Type part of a file’s name, a directory or a kind of file, then press Return to filter by it.", 12.5, LoopLook.Ink2, wrap: true);
            words.Margin = new(12, 10, 12, 11);
            stack.Children.Add(words);
        }
        for (var i = 0; i < rows.Count; i++)
        {
            var (label, kind) = rows[i];
            var glyph = kind switch { LoopLists.RowKind.Query => "\uE721", LoopLists.RowKind.Recent => "\uE81C", _ => "\uE71C" };
            // The panel must not take the keyboard from the box, or it would close before the click lands.
            var row = new Border { Child = LoopParts.Row([Theme.Icon(glyph, 13, LoopLook.Ink2)], LoopLook.Text(kind == LoopLists.RowKind.Query ? $"Filter by “{label}”" : label, 13.5), i == at ? [LoopLook.Text("Enter", 11.5, LoopLook.Ink3)] : null, 12), Height = 40, Padding = new(12, 0, 12, 0), CornerRadius = new(10), Background = i == at ? LoopLook.Press : Brushes.Transparent };
            var index = i;
            row.MouseEnter += (_, _) => { if (at == index) return; at = index; List(); };
            row.MouseLeftButtonDown += (_, e) => { e.Handled = true; Add(label); };
            stack.Children.Add(row);
        }
        panel.Child = stack;
        panel.Visibility = open ? Visibility.Visible : Visibility.Collapsed;
    }

    private void Add(string term)
    {
        store.Chips = LoopLists.Adding(store.Chips, term);
        HostSettings.Current.LoopRecents = LoopLists.Remembering(HostSettings.Current.LoopRecents, term);
        HostSettings.Current.Save();
        box.Text = "";
        filtered();
        if (open) List();
    }

    private void Pressed(object sender, KeyEventArgs e)
    {
        if (e.Key is Key.Up or Key.Down) { at = Math.Clamp(at + (e.Key == Key.Up ? -1 : 1), 0, Math.Max(0, rows.Count - 1)); List(); }
        else if (e.Key == Key.Enter && rows.Count > 0) Add(rows[at].Label);
        else if (e.Key == Key.Back && box.Text.Length == 0 && store.Chips.Count > 0) { store.Chips = store.Chips.SkipLast(1).ToList(); filtered(); List(); }
        else if (e.Key == Key.Escape) { if (box.Text.Length > 0) box.Text = ""; else { Fold(); Keyboard.ClearFocus(); } }
        else return;
        e.Handled = true;
    }
}
