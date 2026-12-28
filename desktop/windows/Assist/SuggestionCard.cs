using System;
using System.Collections.Generic;
using System.Linq;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Documents;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Effects;
using System.Windows.Shapes;
using Lasso.Windows.Core;
using Lasso.Windows.Ui;

namespace Lasso.Windows.Assist;

/// <summary>Everything the card shows at one moment.</summary>
internal sealed record CardState
{
    public CardPopup Popup { get; init; } = CardPopup.Suggestions;
    public IReadOnlyList<Suggestion> Rows { get; init; } = [];
    public int Selected { get; init; }
    public WordChoice? Words { get; init; }
    public string? StepBackName { get; init; }
    public string? ReturnFocusName { get; init; }
    public bool Focused { get; init; }
    public bool Browsing { get; init; }
    public string? ScopeTitle { get; init; }
    public string Message { get; init; } = "";
    public string Detail { get; init; } = "";
    public InsertionMode Insertion { get; init; }
    public DocumentPreview? Preview { get; init; }

    public Suggestion? Current => Selected >= 0 && Selected < Rows.Count ? Rows[Selected] : null;
}

/// <summary>
/// The suggestions at the caret: the list on the left, the highlighted row's source on the right,
/// and the keys that work now along the bottom.
/// </summary>
internal sealed class SuggestionCard : FloatingPanel
{
    private const double CardWidth = 760, ListWidth = 366, BodyHeight = 384, NavHeight = 32, RowHeight = 72, FooterHeight = 50, Shadow = 14, PointerHeight = 12;
    private const int VisibleRows = 4;
    private readonly PreviewPane preview;
    private readonly Border surface = new() { CornerRadius = new(12), BorderThickness = new(1), SnapsToDevicePixels = true };
    private readonly Border shade = new() { CornerRadius = new(12), Effect = new DropShadowEffect { BlurRadius = 18, ShadowDepth = 3, Direction = 270, Opacity = 0.32 } };
    private readonly Path pointer = new() { StrokeThickness = 1, HorizontalAlignment = HorizontalAlignment.Left };
    private readonly Grid root = new();
    private CardState state = new();
    private Rect caret;
    private double listOffset;

    internal event Action<int>? RowChosen;
    internal event Action? Inserted, InsertedPlain, Shared, SourceOpened, SteppedBack, AllSourcesAsked, ReturnedFromTable, WordsOpened, WordsClosed, Dismissed;
    internal event Action<int>? AnswerChosen;

    internal SuggestionCard(LassoApi api)
    {
        preview = new(api);
        preview.ReturnRequested += () => ReturnedFromTable?.Invoke();
        root.Margin = new(Shadow);
        root.Children.Add(shade);
        root.Children.Add(surface);
        root.Children.Add(pointer);
        Content = root;
        Theme.Changed += () => { if (IsVisible) Present(state, caret); };
        System.Windows.Automation.AutomationProperties.SetName(this, "Lasso suggestions");
    }

    internal CardState State => state;
    /// <summary>The card itself on screen, in pixels, without its shadow.</summary>
    internal Rect Frame { get; private set; }

    internal void Present(CardState next, Rect at)
    {
        if (!ReferenceEquals(next.Rows, state.Rows)) listOffset = 0;
        state = next;
        surface.Background = shade.Background = Theme.Surface;
        surface.BorderBrush = Theme.Outline;
        surface.Child = next.Popup switch
        {
            CardPopup.Message => Message(),
            CardPopup.ConfirmShare => Question(),
            _ => Body(),
        };
        if (next.Popup != CardPopup.Suggestions) preview.Clear();
        Place(at);
        if (!IsVisible) Show();
    }

    internal void Place(Rect at)
    {
        caret = at;
        var scale = ScaleAt(at);
        var (width, height) = state.Popup switch
        {
            CardPopup.Message => (Math.Clamp(Measured(surface.Child).Width, 200, 460), Measured(surface.Child).Height),
            CardPopup.ConfirmShare => (ListWidth, Measured(surface.Child).Height),
            _ => (state.Rows.Count == 0 ? ListWidth : CardWidth, state.Rows.Count == 0 ? NavHeight + 52 + FooterHeight : BodyHeight),
        };
        width = Math.Ceiling(width) + 2;
        height = Math.Ceiling(height) + 2;
        var area = WorkArea(at);
        var place = CardPlacement.Beside(at.Left, at.Top, at.Bottom, width * scale, (height + PointerHeight) * scale, area.Left, area.Top, area.Right, area.Bottom, scale);
        var under = place.PointerAtTop;
        surface.Margin = shade.Margin = new(0, under ? PointerHeight : 0, 0, under ? 0 : PointerHeight);
        pointer.VerticalAlignment = under ? VerticalAlignment.Top : VerticalAlignment.Bottom;
        pointer.Data = Geometry.Parse(under ? "M 0,13 L 9,2 Q 10.5,0 12,2 L 21,13" : "M 0,0 L 9,11 Q 10.5,13 12,11 L 21,0");
        pointer.Fill = Theme.Surface;
        pointer.Stroke = Theme.Outline;
        pointer.Margin = new(place.PointerX / scale - 10.5, 0, 0, 0);
        Width = width + Shadow * 2;
        Height = height + PointerHeight + Shadow * 2;
        PlaceAt(place.Left - Shadow * scale, place.Top - Shadow * scale, new(Width * scale, Height * scale));
        Frame = new(place.Left, place.Top, width * scale, (height + PointerHeight) * scale);
    }

    private static Size Measured(UIElement element) { element.Measure(new(460, double.PositiveInfinity)); return element.DesiredSize; }

    internal void Conceal() { if (!IsVisible) return; Hide(); preview.Clear(); listOffset = 0; }

    // MARK: Messages and the share question

    private UIElement Message()
    {
        var stack = new StackPanel { Margin = new(16, 11, 16, 12) };
        stack.Children.Add(Theme.Text(state.Message, 13, weight: FontWeights.SemiBold, wrap: true));
        if (state.Detail.Length > 0) { var detail = Theme.Text(state.Detail, 12, Theme.Secondary, wrap: true); detail.Margin = new(0, 2, 0, 0); stack.Children.Add(detail); }
        stack.MouseLeftButtonUp += (_, _) => Dismissed?.Invoke();
        System.Windows.Automation.AutomationProperties.SetLiveSetting(stack, System.Windows.Automation.AutomationLiveSetting.Polite);
        return stack;
    }

    private UIElement Question()
    {
        var stack = new StackPanel { Margin = new(8) };
        var title = Theme.Text("Insert as plain text or a share link?", 12.5, weight: FontWeights.SemiBold);
        title.Margin = new(10, 6, 10, 8);
        stack.Children.Add(title);
        foreach (var (text, index) in new[] { "Plain text", "Share link…" }.Select((text, index) => (text, index)))
        {
            var label = Theme.Text(text, 13);
            label.Margin = new(10, 7, 10, 8);
            var row = Theme.Clickable(label, () => AnswerChosen?.Invoke(index));
            if (index == state.Selected) row.Background = Theme.Tint(((SolidColorBrush)Theme.Accent).Color, 0.16);
            stack.Children.Add(row);
        }
        var hints = Hints(("↑ ↓", "Move"), ("Enter", "Choose"), ("Esc", "Cancel"));
        hints.Margin = new(10, 10, 10, 4);
        stack.Children.Add(hints);
        return stack;
    }

    private static StackPanel Hints(params (string Key, string Text)[] hints) => Hints(hints.Select(hint => (hint.Key, hint.Text, (Action?)null)));

    /// <summary>Keys and what they do. A hint with an action does it when clicked, too.</summary>
    private static StackPanel Hints(IEnumerable<(string Key, string Text, Action? Action)> hints)
    {
        var row = new StackPanel { Orientation = Orientation.Horizontal };
        foreach (var (key, text, action) in hints)
        {
            var label = Theme.Text(text, 11.5, Theme.Secondary);
            label.VerticalAlignment = VerticalAlignment.Center;
            label.Margin = new(2, 0, 4, 0);
            var pair = new StackPanel { Orientation = Orientation.Horizontal, Margin = new(3, 2, 3, 2), Children = { Theme.Keycap(key), label } };
            var hint = action == null ? new Border { Child = pair } : Theme.Clickable(pair, action, $"{text} ({key})");
            hint.VerticalAlignment = VerticalAlignment.Center;
            hint.Margin = new(0, 0, 4, 0);
            row.Children.Add(hint);
        }
        return row;
    }

    // MARK: The list and its source

    private UIElement Body()
    {
        var layout = new DockPanel();
        var footer = Footer();
        DockPanel.SetDock(footer, Dock.Bottom);
        layout.Children.Add(footer);
        var list = new DockPanel { Width = state.Rows.Count == 0 ? double.NaN : ListWidth };
        var nav = Navigation();
        DockPanel.SetDock(nav, Dock.Top);
        list.Children.Add(nav);
        list.Children.Add(state.Rows.Count == 0 ? Empty() : Rows());
        DockPanel.SetDock(list, Dock.Left);
        layout.Children.Add(list);
        if (state.Rows.Count > 0) layout.Children.Add(Source());
        return layout;
    }

    private static UIElement Empty()
    {
        var text = Theme.Text("No matching indexed source", 12.5, Theme.Secondary);
        text.Margin = new(16, 14, 16, 14);
        return text;
    }

    /// <summary>Says what Home and End do now, and does it when clicked.</summary>
    private UIElement Navigation()
    {
        var row = new DockPanel { Height = NavHeight, Margin = new(8, 0, 10, 0), LastChildFill = true };
        if (state.Rows.Count > 1)
        {
            var counter = Theme.Text($"↑↓  {state.Selected + 1} of {state.Rows.Count}", 11, Theme.Tertiary);
            counter.VerticalAlignment = VerticalAlignment.Center;
            DockPanel.SetDock(counter, Dock.Right);
            row.Children.Add(counter);
        }
        var (text, key, action) = state switch
        {
            { Words: not null } => ("Choose the words to insert", "Home", (Action?)(() => WordsClosed?.Invoke())),
            { Browsing: true } => ("Arrow keys move between cells", "Home", () => ReturnedFromTable?.Invoke()),
            { Focused: true } => ("‹ " + (state.StepBackName ?? "All sources"), "Home", () => (state.StepBackName == null ? AllSourcesAsked : SteppedBack)?.Invoke()),
            { ReturnFocusName: { } name } => ("Dive into " + name + " ›", "End", null),
            _ when state.Current?.Narrowable == true => ("Dive into " + state.Current.Label + " ›", "End", null),
            _ when state.Current?.TableNavigable == true => ("Dive into cells ›", "End", null),
            _ => ("All sources", null, null),
        };
        var content = new StackPanel { Orientation = Orientation.Horizontal, Margin = new(6, 3, 6, 3) };
        var label = Theme.Text(text, 11.5, Theme.Secondary, FontWeights.Medium);
        label.MaxWidth = 210;
        label.VerticalAlignment = VerticalAlignment.Center;
        content.Children.Add(label);
        if (key != null) { var cap = Theme.Keycap(key); cap.Height = 18; cap.Margin = new(8, 0, 0, 0); content.Children.Add(cap); }
        UIElement lead = action == null ? content : Theme.Clickable(content, action);
        ((FrameworkElement)lead).HorizontalAlignment = HorizontalAlignment.Left;
        ((FrameworkElement)lead).VerticalAlignment = VerticalAlignment.Center;
        row.Children.Add(lead);
        return row;
    }

    private UIElement Rows()
    {
        var stack = new StackPanel { Margin = new(8, 0, 8, 0) };
        for (var i = 0; i < state.Rows.Count; i++) stack.Children.Add(Row(i));
        var scroll = new ScrollViewer { Content = stack, VerticalScrollBarVisibility = ScrollBarVisibility.Hidden, Focusable = false, Height = RowHeight * VisibleRows };
        // The highlighted row is always whole, and the list moves no more than it takes to show it.
        listOffset = Math.Clamp(listOffset, Math.Max(0, (state.Selected - VisibleRows + 1) * RowHeight), state.Selected * RowHeight);
        scroll.Loaded += (_, _) => scroll.ScrollToVerticalOffset(listOffset);
        scroll.ScrollChanged += (_, e) => { if (e.VerticalChange != 0) listOffset = e.VerticalOffset; };
        System.Windows.Automation.AutomationProperties.SetName(scroll, "Sources");
        return scroll;
    }

    private UIElement Row(int index)
    {
        var suggestion = state.Rows[index];
        var selected = index == state.Selected;
        var color = Of(HostSettings.Current.ColorOf(suggestion.ProjectId));
        var layout = new Grid { Height = RowHeight - 4 };
        layout.ColumnDefinitions.Add(new() { Width = new(46) });
        layout.ColumnDefinitions.Add(new());
        layout.Children.Add(FileIcons.View(suggestion.Path, 30));
        var lines = new StackPanel { VerticalAlignment = VerticalAlignment.Center, Margin = new(0, 0, 10, 0) };
        Grid.SetColumn(lines, 1);

        var top = new DockPanel();
        var words = selected ? state.Words : null;
        if (words == null && suggestion.Detail.Length > 0 && suggestion.Detail != suggestion.Label)
        {
            var detail = Theme.Text(suggestion.Detail, 11.5, suggestion.DetailDescribesSource ? Theme.Tertiary : Theme.Secondary);
            detail.MaxWidth = 130;
            detail.Margin = new(8, 0, 0, 0);
            detail.VerticalAlignment = VerticalAlignment.Center;
            DockPanel.SetDock(detail, Dock.Right);
            top.Children.Add(detail);
        }
        top.Children.Add(words == null ? Theme.Text(suggestion.Label.ReplaceLineEndings(" "), 12.5, weight: FontWeights.SemiBold) : Words(words, color));
        lines.Children.Add(top);

        var place = string.Join(" · ", new[] { suggestion.RankingReason, System.IO.Path.GetFileName(suggestion.Path), suggestion.Location }.Where(part => !string.IsNullOrEmpty(part)));
        var under = new DockPanel { Margin = new(0, 3, 0, 0) };
        if (selected && words == null && suggestion.OffersWords)
        {
            var hint = Theme.Clickable(Theme.Text("Choose words", 11, Theme.Solid(color)), () => WordsOpened?.Invoke(), "End opens the line to choose its words");
            DockPanel.SetDock(hint, Dock.Right);
            under.Children.Add(hint);
        }
        under.Children.Add(Theme.Text(place, 11.5, Theme.Secondary));
        lines.Children.Add(under);
        layout.Children.Add(lines);

        var row = new Border { Child = layout, CornerRadius = new(8), Margin = new(0, 2, 0, 2), BorderThickness = new(1), Cursor = Cursors.Hand,
            Background = selected ? Theme.Tint(color, 0.16) : Brushes.Transparent, BorderBrush = selected ? Theme.Tint(color, 0.45) : Brushes.Transparent };
        row.MouseEnter += (_, _) => { if (!selected) row.Background = Theme.Hover; };
        row.MouseLeave += (_, _) => { if (!selected) row.Background = Brushes.Transparent; };
        row.MouseLeftButtonDown += (_, e) =>
        {
            e.Handled = true;
            if (e.ClickCount == 2) Inserted?.Invoke(); else if (!selected) RowChosen?.Invoke(index);
        };
        System.Windows.Automation.AutomationProperties.SetName(row, $"{suggestion.Label}, {suggestion.Detail}, {place}");
        return row;
    }

    private static TextBlock Words(WordChoice words, Color color)
    {
        var text = new TextBlock { FontFamily = Theme.Font, FontSize = 12.5, Foreground = Theme.Tertiary, TextWrapping = TextWrapping.Wrap, MaxHeight = 36 };
        var chosen = words.ChosenRange;
        // Words far along a long line are brought into view with a little of what leads to them.
        var from = 0;
        if (chosen is { } far && far.Start > 60) from = words.Text.LastIndexOf(' ', far.Start - 30) + 1;
        if (from > 0) text.Inlines.Add(new Run("… "));
        void Add(int start, int end, bool inside)
        {
            if (end <= start) return;
            var run = new Run(words.Text[start..end].ReplaceLineEndings(" "));
            if (inside) { run.Foreground = Theme.Label; run.FontWeight = FontWeights.SemiBold; run.Background = Theme.Tint(color, 0.30); }
            text.Inlines.Add(run);
        }
        if (chosen is not { } range) { Add(from, words.Text.Length, false); return text; }
        Add(from, range.Start, false);
        Add(Math.Max(from, range.Start), range.End, true);
        Add(range.End, words.Text.Length, false);
        return text;
    }

    internal static Color Of(FolderColor color) => Color.FromRgb(color.R, color.G, color.B);

    private UIElement Source()
    {
        var suggestion = state.Current!;
        var side = new DockPanel { Margin = new(18, 0, 17, 10) };
        var name = Theme.Text(state.Preview?.Filename is { Length: > 0 } file ? file : System.IO.Path.GetFileName(suggestion.Path), 13, weight: FontWeights.SemiBold);
        var where = Theme.Text(state.Preview?.Location is { Length: > 0 } location ? location : suggestion.Location, 11.5, Theme.Secondary);
        var title = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
        title.Children.Add(name);
        title.Children.Add(where);
        var head = new DockPanel { Height = 56 };
        head.Children.Add(title);
        DockPanel.SetDock(head, Dock.Top);
        side.Children.Add(head);
        var foot = SourceButtons(suggestion);
        DockPanel.SetDock(foot, Dock.Bottom);
        side.Children.Add(foot);
        // One pane is moved from drawing to drawing, so a slide or video under the pointer is not started over.
        if (preview.Parent is DockPanel old) old.Children.Remove(preview);
        side.Children.Add(preview);
        if (!ReferenceEquals(shown.Preview, state.Preview) || shown.Row != suggestion || shown.Browsing != state.Browsing || preview.Child == null)
        {
            shown = (state.Preview, suggestion, state.Browsing);
            preview.Show(suggestion, state.Preview, Of(HostSettings.Current.ColorOf(suggestion.ProjectId)), BodyHeight - FooterHeight - 66 - SourceButtonsHeight, state.Browsing);
        }
        return new Border { BorderBrush = Theme.Line, BorderThickness = new(1, 0, 0, 0), Child = side };
    }
    private (DocumentPreview? Preview, Suggestion? Row, bool Browsing) shown;
    private const double SourceButtonsHeight = 42;

    /// <summary>Opens the source or shares it, under its preview. Code has no share link, so Open file takes the whole row.</summary>
    private FrameworkElement SourceButtons(Suggestion suggestion)
    {
        Border Button(string glyph, string label, string help, bool prominent, Action action)
        {
            var button = Theme.Pill(label, action, prominent, glyph);
            button.ToolTip = help;
            return button;
        }
        var shares = suggestion.IsShareable;
        var row = new System.Windows.Controls.Primitives.UniformGrid { Rows = 1, Columns = shares ? 2 : 1, Height = SourceButtonsHeight - 8, Margin = new(0, 8, 0, 0) };
        var open = Button("\uE8A7", "Open file", "Open file (F4)", true, () => SourceOpened?.Invoke());
        row.Children.Add(open);
        if (shares)
        {
            open.Margin = new(0, 0, 4, 0);
            var share = Button("\uE71B", "Share link…", "Share link (Ctrl+Shift+Enter)", false, () => Shared?.Invoke());
            share.Margin = new(4, 0, 0, 0);
            row.Children.Add(share);
        }
        return row;
    }

    private UIElement Footer()
    {
        var hints = new List<(string, string, Action?)>();
        if (state.Rows.Count > 0)
        {
            var shares = state.Current?.IsShareable == true;
            hints.Add(("Tab", state.Insertion == InsertionMode.Ask && shares ? "Text or link…" : state.Insertion == InsertionMode.Share && shares ? "Share…" : "Insert", () => Inserted?.Invoke()));
            if (state.Insertion != InsertionMode.Plain) hints.Add(("Ctrl+Enter", "Insert", () => InsertedPlain?.Invoke()));
            if (!state.Browsing && state.Rows.Count > 1) hints.Add(("↑ ↓", "Choose", null));
            if (shares) hints.Add(("Ctrl+Shift+Enter", "Share…", () => Shared?.Invoke()));
        }
        if (state.ScopeTitle != null) hints.Add(("Alt+`", state.ScopeTitle, null));
        hints.Add(("Esc", state.Browsing || state.Words != null ? "Back" : "Dismiss",
            state.Words != null ? () => WordsClosed?.Invoke() : state.Browsing ? () => ReturnedFromTable?.Invoke() : () => Dismissed?.Invoke()));
        var row = Hints(hints);
        row.Margin = new(12, 0, 8, 0);
        row.VerticalAlignment = VerticalAlignment.Center;
        return new Border { Height = FooterHeight, BorderBrush = Theme.Line, BorderThickness = new(0, 1, 0, 0), Child = row };
    }
}
