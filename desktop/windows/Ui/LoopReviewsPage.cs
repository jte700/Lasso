using System;
using System.Collections.Generic;
using System.Linq;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using Lasso.Windows.Core;

namespace Lasso.Windows.Ui;

/// <summary>Review Changes: the reviews as an inbox, and beside it the open one with its files and notes. Mirrors LoopReviewPage.</summary>
internal sealed class LoopReviewsPage : LoopPage
{
    private const double ListWide = 320;
    private const int TabsUpTo = 3;
    internal static readonly (string Does, string Keys)[] Keys =
    [
        ("Next or previous review", "↑ ↓"), ("Next or previous file", "J K"), ("Mark the file viewed", "V"), ("Comment on the file", "C"), ("Approve", "E"), ("Snooze", "H"), ("Tick a review", "X"),
        ("Tick several", "Shift+↑ ↓"), ("Tick all", "Ctrl+A"), ("Undo", "Z"), ("Search", "/"),
    ];

    private readonly LoopStore store;
    private readonly Action<UIElement?> cover;
    private readonly LoopReviewDesk desk;
    private readonly LoopReviewBody body;
    private readonly LoopList list;
    private readonly TextBox search;
    private readonly Border listTop = new(), listEmpty = new(), bar = new(), toast = new() { VerticalAlignment = VerticalAlignment.Bottom, HorizontalAlignment = HorizontalAlignment.Center, Margin = new(0, 0, 0, 22) };
    private readonly ScrollViewer reading = new() { VerticalScrollBarVisibility = ScrollBarVisibility.Auto, HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled, Focusable = false };
    private readonly Border empty = new(), reply = new() { BorderThickness = new(0, 1, 0, 0) };
    private ReviewReplyBox? replyBox;
    private string? openFile, openReview;
    private bool allFiles, asksApprove, drawing;

    internal LoopReviewsPage(LoopStore store, Action<UIElement?> cover)
    {
        (this.store, this.cover) = (store, cover);
        desk = new(store);
        body = new(store, desk, Draw);
        list = new(item => Row((InboxItem)item));
        var (frame, box) = LoopParts.Field("Search", "", "\uE721");
        search = box;
        frame.ToolTip = "Search reviews by title, folder, file or person (/)";
        box.TextChanged += (_, _) => desk.SetSearch(box.Text);
        box.PreviewKeyDown += (_, e) =>
        {
            if (e.Key == Key.Escape) { if (box.Text.Length > 0) box.Clear(); else Focus(); }
            else if (e.Key is Key.Down or Key.Up) desk.Step(e.Key == Key.Down ? 1 : -1, false);
            else if (e.Key == Key.Enter) Focus();
            else return;
            e.Handled = true;
        };
        (Focusable, FocusVisualStyle, Background) = (true, null, LoopLook.Page);
        ColumnDefinitions.Add(new() { Width = new(ListWide) });
        ColumnDefinitions.Add(new());
        Border sort = null!;
        sort = LoopParts.Tool("\uE8CB", () => LoopMenu.Show(sort, new[] { (InboxSort.Newest, "Newest first"), (InboxSort.Oldest, "Oldest first"), (InboxSort.Priority, "Priority") }.Select(each => new LoopMenu.Item(each.Item2, () => desk.SetSort(each.Item1), Ticked: desk.Sort == each.Item1))), "Sort", 13);
        var left = new DockPanel();
        var head = new Border { Child = LoopParts.Row([], frame, [sort, LoopParts.Tool("\uE710", () => store.Inbox.Compose(desk.Item?.DirectoryId, null), "New Review", 14)], 6), Padding = new(12, 12, 10, 8) };
        DockPanel.SetDock(head, Dock.Top);
        DockPanel.SetDock(listTop, Dock.Top);
        left.Children.Add(head);
        left.Children.Add(listTop);
        left.Children.Add(new Grid { Children = { list, listEmpty } });
        Children.Add(new Border { Child = left, BorderBrush = LoopLook.Line, BorderThickness = new(0, 0, 1, 0) });
        var right = new DockPanel();
        DockPanel.SetDock(bar, Dock.Top);
        DockPanel.SetDock(reply, Dock.Bottom);
        reply.BorderBrush = LoopLook.Line;
        right.Children.Add(bar);
        right.Children.Add(reply);
        right.Children.Add(reading);
        var side = new Grid { Children = { right, empty, toast } };
        SetColumn(side, 1);
        Children.Add(side);
        reading.Style = null;
        desk.Changed += Draw;
        desk.ApproveAsked += () => { asksApprove = true; Draw(); };
        desk.ComposeAsked += () => replyBox?.Begin();
        desk.SearchAsked += () => { search.Focus(); search.SelectAll(); };
        store.Inbox.Changed += Draft;
    }

    internal override void Refresh() { desk.Sync(); Draft(); }
    internal override void Leave() { asksApprove = false; desk.CloseSnooze(); }

    /// <summary>Opens New Review when something asked for one, such as a file's menu.</summary>
    private void Draft()
    {
        if (store.Inbox.Draft is not { } draft || store.Section != LoopStore.Reviews) return;
        store.Inbox.Composed();
        using var dark = LoopLook.As(true);
        cover(new LoopNewReview(store, desk, draft.Directory, draft.Path, () => { cover(null); Focus(); }));
    }

    // MARK: Keys

    internal override bool Press(Key key, ModifierKeys modifiers)
    {
        var shift = modifiers == ModifierKeys.Shift;
        if (modifiers == ModifierKeys.Control)
        {
            if (key == Key.A) desk.PickAll();
            else if (key == Key.Z) return desk.UndoToast();
            else return false;
            return true;
        }
        if (modifiers != ModifierKeys.None && !(shift && key is Key.Up or Key.Down)) return false;
        if (desk.Snoozing is { } menu)
        {
            if (key is Key.Up or Key.Down) desk.Light(key == Key.Down ? 1 : -1);
            else if (key == Key.Enter) desk.ChooseSnooze(menu.Lit);
            else if (key is >= Key.D1 and <= Key.D9) desk.ChooseSnooze(key - Key.D1);
            else if (key is >= Key.NumPad1 and <= Key.NumPad9) desk.ChooseSnooze(key - Key.NumPad1);
            else if (key is Key.Escape or Key.H) desk.CloseSnooze();
            else return false;
            return true;
        }
        if (asksApprove && key is Key.Escape or Key.Enter && asksApprove)
        {
            asksApprove = false;
            if (key == Key.Enter) desk.NextUnviewed();
            Draw();
            return true;
        }
        switch (key)
        {
            case Key.Up: desk.Step(-1, shift); break;
            case Key.Down: desk.Step(1, shift); break;
            case Key.J: desk.StepFile(1); break;
            case Key.K: desk.StepFile(-1); break;
            case Key.V: desk.ToggleViewed(); break;
            case Key.C: desk.AskCompose(); break;
            case Key.X: if (desk.Item is { } item) desk.Pick(item.Id); break;
            case Key.E: desk.AskApprove(); break;
            case Key.H: desk.AskSnooze(true); break;
            case Key.Z: return desk.UndoToast();
            case Key.Oem2 or Key.Divide: desk.AskSearch(); break;
            case Key.Escape: if (desk.Picked.Count == 0) return false; desk.Unpick(); break;
            default: return false;
        }
        return true;
    }

    // MARK: Drawing

    private void Draw()
    {
        if (drawing) return;
        drawing = true;
        try
        {
            using var dark = LoopLook.As(true);
            if (desk.Snoozing == null) ShutSnoozes();
            var reviewChanged = openReview != desk.Item?.Id;
            if (reviewChanged) (openReview, allFiles, asksApprove) = (desk.Item?.Id, false, false);
            if (desk.Review?.Unviewed == 0) asksApprove = false;
            if (search.Text != desk.Search) search.Text = desk.Search;
            DrawList(reviewChanged);
            DrawDetail(reviewChanged);
            DrawToast();
        }
        finally { drawing = false; }
    }

    private void DrawList(bool moved)
    {
        var rows = desk.List;
        listTop.Child = desk.Picked.Count > 0 ? PickedBar(rows) : TabBar();
        list.Show(rows);
        if (moved && rows.FirstOrDefault(row => row.Id == desk.Item?.Id) is { } open) Dispatcher.BeginInvoke(() => list.Reveal(open), System.Windows.Threading.DispatcherPriority.Loaded);
        listEmpty.Child = rows.Count > 0 ? null : !desk.HasLoaded ? desk.ListProblem == null ? LoopParts.Loading("Reading reviews…") : LoopParts.Empty("\uE7BA", "Reviews Couldn’t Load", desk.ListProblem, LoopLook.Button("Try Again", store.Inbox.Refresh))
            : desk.Search.Trim().Length > 0 ? LoopParts.Empty("\uE721", "No reviews match", $"Nothing under {desk.Tab} holds “{desk.Search.Trim()}”.")
            : desk.Tab switch
            {
                InboxTab.Snoozed => LoopParts.Empty("\uE823", "Nothing snoozed", "Snooze a review (H) to put it out of sight until later."),
                InboxTab.Approved => LoopParts.Empty("\uE73E", "Nothing approved yet", "Reviews you approve are kept here, with Undo."),
                _ => LoopParts.Empty("\uE73E", "Nothing to review", "Files someone edits in your folders wait here until you approve them."),
            };
    }

    private UIElement TabBar()
    {
        var tabs = new[] { InboxTab.Open, InboxTab.Snoozed, InboxTab.Approved }.Select(tab => { var count = desk.All.Count(item => item.Tab == tab); return (count > 0 ? $"{tab} {LoopFormat.Count(count)}" : tab.ToString(), desk.Tab == tab, (Action)(() => desk.SetTab(tab))); }).ToArray();
        return new Border { Child = LoopParts.Choices(tabs), Padding = new(12, 2, 12, 10) };
    }

    private UIElement PickedBar(List<InboxItem> rows)
    {
        var tick = new CheckBox { IsChecked = desk.Picked.Count >= rows.Count ? true : null, IsThreeState = false, VerticalAlignment = VerticalAlignment.Center, Focusable = false, ToolTip = "Tick all" };
        tick.Click += (_, _) => desk.PickAll();
        var tools = new List<FrameworkElement> { LoopParts.Tool("\uE711", desk.Unpick, "Untick all (Esc)", 11) };
        if (desk.Tab != InboxTab.Approved) { tools.Insert(0, SnoozeButton(true)); tools.Insert(1, LoopLook.Button("Approve", () => _ = desk.Approve(desk.Acted), true)); }
        return new Border { Child = LoopParts.Row([tick], LoopLook.Text($"{LoopFormat.Count(desk.Picked.Count)} ticked", 12.5, weight: FontWeights.Medium), tools, 6), Padding = new(16, 2, 10, 8) };
    }

    private Border Row(InboxItem item)
    {
        bool open = item.Id == desk.Item?.Id, picked = desk.Picked.Contains(item.Id);
        var face = item.From.FirstOrDefault() is { } from ? ReviewNotes.Face(from, 26) : Faces.View("?", 26);
        var tick = new CheckBox { IsChecked = picked, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center, Focusable = false, ToolTip = "Tick this review (X)" };
        tick.Click += (_, e) => { e.Handled = true; desk.Pick(item.Id); };
        var lead = new Grid { Width = 28, Height = 28, Background = Brushes.Transparent, VerticalAlignment = VerticalAlignment.Top, Children = { face, tick } };
        void Turn(bool over) { var ticks = over || desk.Picked.Count > 0; tick.Visibility = ticks ? Visibility.Visible : Visibility.Hidden; face.Visibility = ticks ? Visibility.Hidden : Visibility.Visible; }
        Turn(false);
        var age = LoopLook.Text(Inbox.Age(item.Tab == InboxTab.Approved ? item.ApprovedAt ?? item.At : item.At, DateTimeOffset.Now), 11.5, LoopLook.Ink3);
        TextBlock Line(string text, double size, Brush ink, FontWeight? weight = null) { var line = LoopLook.Text(text, size, ink, weight); line.TextTrimming = TextTrimming.CharacterEllipsis; return line; }
        var marks = new List<UIElement?> { item.IsRequest ? PriorityMark(item.Priority) : LoopLook.Text("edits", 11.5, LoopLook.Ink3), item.Number is { } number ? LoopLook.Text($"#{number}", 11.5, LoopLook.Ink3) : null,
            item.OpenThreads > 0 ? LoopParts.Across(3, Theme.Icon("\uE90A", 10, LoopLook.Ink3), LoopLook.Text(LoopFormat.Count(item.OpenThreads), 11.5, LoopLook.Ink3)) : null };
        if (item.State == "approved") marks.Add(LoopParts.Tag("Approved", LoopParts.Done));
        else if (item.Snoozed) marks.Add(LoopParts.Tag(Inbox.Until(item.SnoozedUntil, DateTime.Now), LoopLook.Rope));
        else if (item.Viewed is { } viewed) marks.Add(LoopLook.Text($"{viewed}/{item.Files}", 11.5, LoopLook.Ink3));
        var people = item.Reviewers.Length == 0 ? Array.Empty<FrameworkElement>() : [(FrameworkElement)LoopParts.Across(-4, [.. item.Reviewers.Take(3).Select(person => (UIElement)Faces.View(person.Name, 16))])];
        var words = LoopParts.Down(2, LoopParts.Row([], Line(item.FromWords, 12.5, LoopLook.Ink2, FontWeights.Medium), [age]), Line(item.Title, 13.5, LoopLook.Ink, FontWeights.SemiBold), Line(item.Preview, 12, LoopLook.Ink3), LoopParts.Row([LoopParts.Across(8, [.. marks])], null, people));
        var row = new Border { Child = LoopParts.Row([lead], words, gap: 10), Padding = new(12, 10, 14, 11), Background = open || picked ? LoopLook.Press : Brushes.Transparent, BorderBrush = open ? LoopLook.Sky : LoopLook.Line, BorderThickness = open ? new(2, 0, 0, 1) : new(0, 0, 0, 1) };
        lead.VerticalAlignment = VerticalAlignment.Top;
        System.Windows.Automation.AutomationProperties.SetName(row, $"{item.FromWords}, {item.Title}");
        row.MouseEnter += (_, _) => { Turn(true); if (!open && !picked) row.Background = LoopLook.Hover; };
        row.MouseLeave += (_, _) => { Turn(false); if (!open && !picked) row.Background = Brushes.Transparent; };
        row.MouseLeftButtonDown += (_, e) => { if (e.OriginalSource is DependencyObject hit && tick.IsAncestorOf(hit)) return; Focus(); desk.Click(item.Id, Keyboard.Modifiers.HasFlag(ModifierKeys.Control), Keyboard.Modifiers.HasFlag(ModifierKeys.Shift)); e.Handled = true; };
        return row;
    }

    internal static UIElement PriorityMark(string? priority) => priority switch
    {
        "high" => LoopParts.Tag("High", LoopLook.Bad), "low" => LoopParts.Tag("Low", LoopLook.Ink3), _ => LoopParts.Tag("Medium", LoopLook.Rope),
    };

    private Border SnoozeButton(bool picked)
    {
        Border button = null!;
        button = LoopLook.Button(!picked && desk.Item?.Snoozed == true ? "Snoozed" : "Snooze", () => { desk.AskSnooze(picked); }, glyph: "\uE823");
        button.ToolTip = "Put it out of sight until later (H)";
        if (desk.Snoozing is { } menu && menu.FromPicked == picked || desk.Snoozing != null && desk.Picked.Count == 0 && !picked) button.Loaded += (_, _) => ShowSnoozes(button);
        return button;
    }

    private System.Windows.Controls.Primitives.Popup? snoozes;
    private void ShutSnoozes() { var old = snoozes; snoozes = null; if (old != null) old.IsOpen = false; }
    private void ShowSnoozes(UIElement under)
    {
        ShutSnoozes();
        if (desk.Snoozing is not { } menu) return;
        using var dark = LoopLook.As(true);
        var rows = new StackPanel { MinWidth = 230 };
        void Add(int index, string title, string when)
        {
            var row = LoopLook.Clickable(LoopParts.Row([], LoopLook.Text(title, 13), [LoopLook.Text(when, 12, LoopLook.Ink3), LoopLook.Text((index + 1).ToString(System.Globalization.CultureInfo.InvariantCulture), 11, LoopLook.Ink3)], 12), () => desk.ChooseSnooze(index), title, index == menu.Lit);
            (row.Padding, row.CornerRadius, row.ToolTip) = (new(10, 6, 10, 7), new(7), null);
            rows.Children.Add(row);
        }
        for (var index = 0; index < menu.Choices.Count; index++) Add(index, menu.Choices[index].Title, menu.Choices[index].When);
        if (menu.OffersUndo) { rows.Children.Add(LoopLook.Rule()); Add(menu.Choices.Count, "Unsnooze", ""); }
        var shown = snoozes = new() { PlacementTarget = under, Placement = System.Windows.Controls.Primitives.PlacementMode.Bottom, VerticalOffset = 4, AllowsTransparency = true, StaysOpen = false, Child = new Border { Child = rows, Background = LoopLook.Panel, BorderBrush = LoopLook.Line, BorderThickness = new(1), CornerRadius = new(11), Padding = new(5) } };
        shown.Closed += (_, _) => { if (snoozes == shown) { snoozes = null; if (desk.Snoozing == menu) desk.CloseSnooze(); } };
        shown.IsOpen = true;
    }

    private void DrawToast()
    {
        var problem = desk.Problem;
        if (problem == null && desk.Toast == null) { toast.Child = null; return; }
        var words = LoopLook.Text(problem ?? desk.Toast!.Words, 13, wrap: true);
        words.MaxWidth = 420;
        var undo = problem == null && desk.Toast?.Undo != null ? LoopLook.Button("Undo", () => desk.UndoToast()) : null;
        if (undo != null) undo.ToolTip = "Undo (Z)";
        toast.Child = new Border { Child = LoopParts.Across(14, problem != null ? Theme.Icon("\uE7BA", 14, LoopLook.Bad) : null, words, undo, problem != null ? LoopParts.Tool("\uE711", () => desk.Trouble(null), "Dismiss", 10) : null), Background = LoopLook.Lift, BorderBrush = LoopLook.Line, BorderThickness = new(1), CornerRadius = new(12), Padding = new(16, 9, 12, 10) };
    }

    // MARK: The open review

    private void DrawDetail(bool moved)
    {
        if (desk.Item is not { } item)
        {
            (bar.Child, reading.Content, reply.Child, openFile, replyBox) = (null, null, null, null, null);
            body.Forget();
            var newReview = LoopLook.Button("New Review", () => store.Inbox.Compose(null, null), true, "\uE710");
            empty.Child = !desk.HasLoaded ? null : desk.All.Count == 0 ? LoopParts.Empty("\uE73E", "Nothing to review", "Files someone edits in your folders wait here until you approve them. To ask someone to look at files, choose New Review.", newReview)
                : LoopParts.Empty("\uE8F4", "No review open", "Its files open here, with the comments on them. ↑ and ↓ move between reviews, J and K between files, and E approves.");
            return;
        }
        if (desk.Review is not { } review) { (bar.Child, reading.Content, reply.Child) = (Bar(item, null), null, null); empty.Child = LoopParts.Loading("Opening the review…"); return; }
        empty.Child = null;
        bar.Child = Bar(item, review);
        var file = desk.File;
        var fileMoved = moved || openFile != file?.Path;
        if (fileMoved) { body.Forget(); openFile = file?.Path; }
        var at = fileMoved && !moved ? Math.Min(reading.VerticalOffset, FilesTop) : moved ? 0 : reading.VerticalOffset;
        reading.Content = Page(item, review, file);
        reading.ScrollToVerticalOffset(at);
        var view = file == null ? null : desk.Files.GetValueOrDefault(file.Path);
        if (file == null || view == null) { (reply.Child, replyBox) = (null, null); return; }
        if (replyBox?.Path != view.Path) reply.Child = replyBox = new(view, desk);
        else replyBox.Update(view);
    }

    private FrameworkElement? filesRow;
    private double FilesTop => filesRow != null && reading.Content is Visual root && filesRow.IsDescendantOf(root) ? filesRow.TransformToAncestor(root).Transform(new(0, 0)).Y : 0;

    private UIElement Bar(InboxItem item, Review? review)
    {
        var rows = desk.List;
        var at = rows.FindIndex(each => each.Id == item.Id);
        FrameworkElement Step(string glyph, int by, string help) { var tool = LoopParts.Tool(glyph, () => desk.Step(by, false), help, 11); tool.IsEnabled = by < 0 ? at > 0 : at >= 0 && at < rows.Count - 1; tool.Opacity = tool.IsEnabled ? 1 : 0.35; return tool; }
        var left = new List<FrameworkElement> { Step("\uE70E", -1, "Previous review (↑)"), Step("\uE70D", 1, "Next review (↓)") };
        if (item.Reviewers.Length > 0)
        {
            var people = LoopParts.Across(6, [.. item.Reviewers.Take(4).Select(person => (UIElement)Faces.View(person.Name, 20)), LoopLook.Text(ReviewWords.ReviewerNames(item.Reviewers), 12.5, LoopLook.Ink2)]);
            people.ToolTip = string.Join("\n", item.Reviewers.Select(person => person.Name == person.Email ? person.Email : $"{person.Name} <{person.Email}>"));
            left.Add(people);
        }
        else if (!item.IsRequest) left.Add(LoopLook.Button("Ask people to review", () => store.Inbox.Compose(item.DirectoryId, null), glyph: "\uE8FA"));
        var right = new List<FrameworkElement>();
        if (item.State == "open")
        {
            right.Add(SnoozeButton(false));
            var approve = LoopLook.Button(desk.Approving ? "Approving…" : "Approve", desk.AskApprove, true, "\uE73E");
            approve.ToolTip = item.IsRequest ? "Approve these files (E)" : "Approve everything changed here since it was last approved (E)";
            approve.IsEnabled = !desk.Approving && review is { ApprovalId: null, Files.Length: > 0 };
            approve.Opacity = approve.IsEnabled ? 1 : 0.5;
            right.Add(approve);
        }
        UIElement content = LoopParts.Row(left, null, right);
        if (asksApprove && review != null)
            content = LoopParts.Down(10, content, LoopParts.Banner(ReviewWords.NotViewed(review.Unviewed), LoopLook.Rope, LoopLook.Button("Show next file", () => { asksApprove = false; desk.NextUnviewed(); Draw(); }), LoopLook.Button("Approve anyway", () => { asksApprove = false; desk.ApproveOpen(); }, true), LoopParts.Tool("\uE711", () => { asksApprove = false; Draw(); }, "Cancel", 10)));
        return new Border { Child = content, Padding = new(16, 11, 16, 11), BorderBrush = LoopLook.Line, BorderThickness = new(0, 0, 0, 1) };
    }

    private UIElement Page(InboxItem item, Review review, ReviewFile? file)
    {
        var title = LoopLook.Text(item.IsRequest ? item.Title : review.Name, 22, weight: FontWeights.SemiBold, wrap: true);
        var facts = new List<UIElement?>
        {
            review.Number is { } number ? LoopLook.Text($"#{number}", 12.5, LoopLook.Ink3) : LoopLook.Text("Edits since last approved", 12.5, LoopLook.Ink3), item.IsRequest ? PriorityMark(review.Priority) : null,
            review.Saves > 0 ? LoopLook.Text(ReviewWords.Saves(review.Saves), 12.5, LoopLook.Ink3) : null, item.OpenThreads > 0 ? LoopLook.Text(LoopFormat.Of(item.OpenThreads, "open conversation"), 12.5, LoopLook.Ink3) : null,
            item.State == "approved" ? LoopParts.Tag("Approved", LoopParts.Done) : item.Snoozed ? LoopParts.Tag(Inbox.Until(item.SnoozedUntil, DateTime.Now), LoopLook.Rope) : null,
        };
        var viewable = review.Viewable.Count();
        if (viewable > 0)
            facts.Add(LoopParts.Across(7, new ProgressBar { Width = 64, Height = 4, Maximum = viewable, Value = review.ViewedCount, Foreground = LoopParts.Done, Background = LoopLook.Raise, BorderThickness = new(0) }, LoopLook.Text($"{review.ViewedCount}/{viewable} viewed", 12.5, LoopLook.Ink3)));
        var wrapped = new WrapPanel();
        foreach (var fact in facts.OfType<FrameworkElement>()) { fact.Margin = new(0, 0, 14, 4); fact.VerticalAlignment = VerticalAlignment.Center; wrapped.Children.Add(fact); }

        var who = review.RequestedBy ?? review.People.FirstOrDefault();
        var face = who == null ? Faces.View("?", 28) : ReviewNotes.Face(who, 28);
        var name = LoopParts.Across(8, LoopLook.Text(review.RequestId != null ? who?.Shown ?? "Someone" : review.People.Length > 0 ? ReviewWords.Names(review.People) : "No one", 13, weight: FontWeights.SemiBold),
            LoopLook.Text(review.RequestId != null ? "asked for this review" : "edited", 12.5, LoopLook.Ink3), LoopLook.Text(ReviewWords.Ago(item.At, DateTime.Now), 12.5, LoopLook.Ink3));
        var said = LoopLook.Text(LoopFormat.Capitalized(ReviewWords.Action(review, DateTime.Now) ?? ReviewWords.Headline(review, DateTime.Now)), 13.5, LoopLook.Ink2, wrap: true);
        var message = LoopParts.Row([face], LoopParts.Down(4, name, said, string.IsNullOrWhiteSpace(review.Note) ? null : LoopChangeView.Selectable(review.Note, 13.5, LoopLook.Ink)), gap: 12);
        face.VerticalAlignment = VerticalAlignment.Top;
        var top = LoopParts.Down(14, LoopParts.Down(8, title, wrapped), message);
        if (review.ApprovalId != null)
        {
            var (lead, detail) = ReviewWords.Approved(review);
            top.Children.Add(Notice("\uE73E", LoopParts.Done, $"{lead} {detail}".Trim(), desk.UndoApproval));
        }
        if (desk.Reverted is { } reverted) top.Children.Add(Notice("\uE7A7", LoopLook.Sky, $"The edits to {LoopFormat.Name(reverted.Path)} were taken out", desk.UndoRevert));
        top.Margin = new(28, 22, 28, 18);
        var stack = new StackPanel { Children = { top } };
        if (file == null)
        {
            var nothing = LoopLook.Text(item.State == "approved" || review.ApprovalId != null ? "Everything here has been looked at and approved." : "Nothing here waits for review.", 13, LoopLook.Ink3, wrap: true);
            nothing.Margin = new(28, 8, 28, 20);
            stack.Children.Add(nothing);
            return stack;
        }
        filesRow = (FrameworkElement)FileTabs(review, file);
        stack.Children.Add(filesRow);
        if (allFiles) stack.Children.Add(FileList(review, file));
        if (review.MoreFiles > 0) { var more = LoopLook.Text(ReviewWords.Unlisted(review.Files.Length, review.MoreFiles), 12, LoopLook.Ink3, wrap: true); more.Margin = new(28, 8, 28, 0); stack.Children.Add(more); }
        var view = desk.Files.GetValueOrDefault(file.Path);
        stack.Children.Add(FileHead(review, file, view));
        if (view == null) { var loading = (FrameworkElement)LoopParts.Loading("Reading the file…"); loading.Margin = new(0, 40, 0, 40); stack.Children.Add(loading); }
        else stack.Children.Add(body.Draw(view, review.DirectoryId));
        stack.Children.Add(new Border { Height = 28 });
        return stack;
    }

    private static UIElement Notice(string glyph, Brush ink, string words, Action undo)
    {
        var button = LoopLook.Button("Undo", undo);
        return new Border { Child = LoopParts.Row([Theme.Icon(glyph, 14, ink)], LoopLook.Text(words, 13, wrap: true), [button]), Background = Theme.Tint(((SolidColorBrush)ink).Color, 0.10), CornerRadius = new(10), Padding = new(14, 7, 8, 8) };
    }

    private UIElement FileTabs(Review review, ReviewFile open)
    {
        var files = desk.Ordered;
        var row = new StackPanel { Orientation = Orientation.Horizontal };
        foreach (var file in files)
        {
            var chosen = file.Path == open.Path;
            var name = LoopLook.Text(file.Name, 12.5, file.Viewed && !chosen ? LoopLook.Ink3 : LoopLook.Ink, FontWeights.Medium);
            (name.MaxWidth, name.TextTrimming) = (190, TextTrimming.CharacterEllipsis);
            var tab = LoopLook.Clickable(LoopParts.Across(7, TypeIcon.View(LoopFormat.Extension(file.Path), 15), name, file.OpenThreads > 0 ? LoopParts.Tag(LoopFormat.Count(file.OpenThreads), LoopLook.Sky, "Open conversations") : file.Viewed ? Theme.Icon("\uE73E", 10, LoopParts.Done) : null), () => desk.Show(file.Path), file.Path, chosen);
            (tab.Padding, tab.CornerRadius, tab.Margin) = (new(11, 5, 11, 6), new(8), new(0, 0, 4, 0));
            row.Children.Add(tab);
            if (chosen) tab.Loaded += (_, _) => tab.BringIntoView();
        }
        var scroll = new ScrollViewer { Content = row, HorizontalScrollBarVisibility = ScrollBarVisibility.Hidden, VerticalScrollBarVisibility = ScrollBarVisibility.Disabled, Focusable = false };
        var all = files.Count > TabsUpTo ? new FrameworkElement[] { LoopLook.Button(allFiles ? "Hide list" : $"All {LoopFormat.Count(files.Count)} files", () => { allFiles = !allFiles; Draw(); }) } : [];
        return new Border { Child = LoopParts.Row([], scroll, all), Padding = new(24, 8, 24, 8), BorderBrush = LoopLook.Line, BorderThickness = new(0, 1, 0, 1) };
    }

    private UIElement FileList(Review review, ReviewFile open)
    {
        var stack = new StackPanel { Margin = new(18, 6, 18, 10) };
        foreach (var group in ReviewFile.Groups)
        {
            var members = review.Files.Where(file => file.Group == group).ToArray();
            if (members.Length == 0) continue;
            var title = LoopLook.Text($"{group} · {LoopFormat.Count(members.Length)}", 11.5, LoopLook.Ink3, FontWeights.Medium);
            title.Margin = new(10, 10, 10, 4);
            stack.Children.Add(title);
            foreach (var file in members)
            {
                var name = LoopLook.Text(file.Path, 12.5);
                name.TextTrimming = TextTrimming.CharacterEllipsis;
                var right = new List<FrameworkElement>();
                if (file.Editors.Length > 0) right.Add((FrameworkElement)ReviewNotes.Stack(file.Editors, 16));
                if (file.Comments > 0) right.Add(LoopParts.Across(3, Theme.Icon("\uE90A", 10, LoopLook.Ink3), LoopLook.Text(LoopFormat.Count(file.Comments), 11.5, LoopLook.Ink3)));
                right.Add(LoopLook.Text(ReviewWords.Change(file.Change), 11.5, LoopLook.Ink3));
                var row = LoopLook.Clickable(LoopParts.Row([TypeIcon.View(LoopFormat.Extension(file.Path), 15)], name, right), () => desk.Show(file.Path), file.Path, file.Path == open.Path);
                (row.Padding, row.CornerRadius) = (new(10, 5, 10, 6), new(7));
                stack.Children.Add(row);
            }
        }
        return stack;
    }

    private UIElement FileHead(Review review, ReviewFile file, ReviewFileView? view)
    {
        var name = LoopLook.Text(file.Name, 14, weight: FontWeights.SemiBold);
        (name.TextTrimming, name.ToolTip) = (TextTrimming.CharacterEllipsis, file.Path);
        var under = string.Join(" · ", new[] { LoopFormat.Folder(file.Path), ReviewWords.Change(file.Change), ReviewWords.EditedBy(file.Editors) }.Where(part => !string.IsNullOrEmpty(part)));
        var place = LoopLook.Text(under, 12, LoopLook.Ink3);
        place.TextTrimming = TextTrimming.CharacterEllipsis;
        var right = new List<FrameworkElement>();
        if (view is { HasLines: true } && view.Lines.Added + view.Lines.Removed > 0) right.Add(LoopParts.Across(6, LoopLook.Text($"+{LoopFormat.Count(view.Lines.Added)}", 12, LoopLook.Lime), LoopLook.Text($"−{LoopFormat.Count(view.Lines.Removed)}", 12, LoopLook.Bad)));
        else if (view is { HasSheet: true, Sheets.Length: > 0 }) right.Add(LoopLook.Text(ReviewWords.SheetCounts(view.Counts), 12, LoopLook.Ink3));
        else if (view is { Values.Length: > 0 }) right.Add(LoopLook.Text(LoopFormat.Of(Math.Max(view.ValueCount, view.Values.Length), "change"), 12, LoopLook.Ink3));
        if (file.Change == "edited" && review.ApprovalId == null)
        {
            var revert = LoopLook.Button(desk.Reverting ? "Reverting…" : "Revert", () => desk.Revert(file));
            (revert.ToolTip, revert.IsEnabled) = ("The edits since the folder was last approved are taken out. You can undo this.", !desk.Reverting);
            right.Add(revert);
        }
        if (file.Change != "removed")
        {
            var viewed = new CheckBox { IsChecked = file.Viewed, Content = LoopLook.Text("Viewed", 12.5, LoopLook.Ink2), VerticalContentAlignment = VerticalAlignment.Center, Focusable = false, ToolTip = "Mark this file viewed (V)" };
            viewed.Click += (_, _) => desk.SetViewed(file, viewed.IsChecked == true);
            right.Add(viewed);
        }
        return new Border { Child = LoopParts.Row([TypeIcon.View(LoopFormat.Extension(file.Path), 22)], LoopParts.Down(1, name, under.Length > 0 ? place : null), right, 10), Padding = new(28, 13, 24, 13) };
    }
}

/// <summary>The box at the foot of a file, for a comment on it or something to ask the AI. Mirrors LoopReviewReplyBox.</summary>
internal sealed class ReviewReplyBox : Border
{
    private readonly LoopReviewDesk desk;
    private readonly TextBox words;
    private readonly Border frame, modes = new(), sending = new();
    private readonly TextBlock hint, prompt;
    private ReviewFileView file;
    private bool asks;
    internal string Path => file.Path;

    internal ReviewReplyBox(ReviewFileView file, LoopReviewDesk desk)
    {
        (this.file, this.desk) = (file, desk);
        (frame, words) = LoopParts.Field("", wraps: true);
        (words.MinHeight, words.MaxHeight) = (22, 150);
        // The grey words change with what the box does, so they are drawn here and not by the field.
        prompt = LoopLook.Text("", 13, LoopLook.Ink3);
        (prompt.IsHitTestVisible, prompt.Margin) = (false, new(2, 0, 0, 0));
        ((Grid)frame.Child).Children.Add(prompt);
        hint = LoopLook.Text("", 12, LoopLook.Ink3);
        words.TextChanged += (_, _) => { if (!asks && words.Text.StartsWith('\\')) { asks = true; words.Text = words.Text[1..]; words.CaretIndex = words.Text.Length; } Tell(); };
        words.PreviewKeyDown += (_, e) =>
        {
            if (e.Key == Key.Enter && Keyboard.Modifiers.HasFlag(ModifierKeys.Control)) Send();
            else if (e.Key == Key.Escape) { if (asks && words.Text.Length == 0) { asks = false; Tell(); } else MoveFocus(new(FocusNavigationDirection.Previous)); Keyboard.ClearFocus(); }
            else return;
            e.Handled = true;
        };
        words.GotKeyboardFocus += (_, _) => Tell();
        Child = LoopParts.Down(8, frame, LoopParts.Row([modes, hint], null, [sending]));
        (Padding, Background) = (new(24, 12, 24, 12), LoopLook.Page);
        Tell();
    }

    internal void Update(ReviewFileView next) { file = next; Tell(); }
    internal void Begin() { asks = false; Tell(); words.Focus(); }
    private ReviewPlace Place => new(file.Path, "file");

    private void Tell()
    {
        using var dark = LoopLook.As(true);
        var name = LoopFormat.Name(file.Path);
        prompt.Text = !asks ? $"Comment on {name}" : file.Writable ? $"Ask ChatGPT to change {name}" : $"Ask ChatGPT for a suggestion on {name}";
        prompt.Visibility = words.Text.Length == 0 ? Visibility.Visible : Visibility.Collapsed;
        System.Windows.Automation.AutomationProperties.SetName(words, prompt.Text);
        hint.Text = !asks ? "On the whole file" : file.Writable ? "ChatGPT makes the change and says so here" : "ChatGPT writes a suggestion here";
        modes.Child = LoopParts.Choices([("Comment", !asks, () => { asks = false; Tell(); words.Focus(); }), ("Ask ChatGPT", asks, () => { asks = true; Tell(); words.Focus(); })]);
        var ready = ReviewWords.HasWords(words.Text) && !(asks && desk.Asking.Contains(Place.Key));
        var button = LoopLook.Button(asks ? "Ask ChatGPT" : "Comment", Send, true);
        (button.ToolTip, button.Opacity) = ("Send (Ctrl+Enter)", ready ? 1 : 0.45);
        sending.Child = button;
    }

    private void Send()
    {
        var text = words.Text.Trim();
        if (!ReviewWords.HasWords(text) || asks && desk.Asking.Contains(Place.Key)) return;
        words.Clear();
        if (asks) desk.Ask(Place, text); else _ = Say(text);
        async System.Threading.Tasks.Task Say(string said) { if (!await desk.Comment(Place, said, null) && words.Text.Length == 0) words.Text = said; }
    }
}
