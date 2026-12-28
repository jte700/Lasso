using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using Lasso.Windows.Assist;
using Lasso.Windows.Core;

namespace Lasso.Windows.Ui;

/// <summary>What changed in one file of a review, with the notes where they hang. Mirrors LoopReviewBodies, LoopReviewWholeFile and LoopReviewParts.</summary>
internal sealed class LoopReviewBody : IDisposable
{
    private const double FileTall = 520;
    private const int PartsFirst = 40, PartsMore = 120, FewLeft = 250;
    private readonly LoopStore store;
    private readonly LoopReviewDesk desk;
    private readonly Action redraw;
    private LoopReviewPages? pages;
    private LoopFileView? whole;
    private string? held;
    private bool values, previews = true;
    private string filter = "";
    private int limit = PartsFirst;
    private Border? partsFrame;
    private StackPanel? partsRows;
    private TextBlock? partsCount;
    private ReviewFileView? file;

    internal ReviewNotes Notes { get; }

    internal LoopReviewBody(LoopStore store, LoopReviewDesk desk, Action redraw)
    {
        (this.store, this.desk, this.redraw) = (store, desk, redraw);
        Notes = new(store, desk, redraw);
    }

    /// <summary>Lets go of the open file, before another one is shown.</summary>
    internal void Forget()
    {
        pages?.Dispose();
        whole?.Dispose();
        (pages, whole, held, partsFrame, partsRows, partsCount, file, values, previews, filter, limit) = (null, null, null, null, null, null, null, false, true, "", PartsFirst);
        Notes.Forget();
    }
    public void Dispose() => Forget();

    /// <summary>Loses its old place, so it can be shown in a new one.</summary>
    private static T Free<T>(T element) where T : FrameworkElement
    {
        if (element.Parent is Panel panel) panel.Children.Remove(element); else if (element.Parent is Decorator frame) frame.Child = null;
        return element;
    }

    internal UIElement Draw(ReviewFileView view, string directoryId)
    {
        file = view;
        var key = $"{view.Path}|{view.ContentHash}|{view.ShowsPages}";
        if (held != key) { pages?.Dispose(); whole?.Dispose(); (pages, whole, held) = (null, null, key); }
        var stack = new StackPanel();
        var hung = new HashSet<string>();
        if (view.HasLines && view.Hunks.Length > 0) Lines(stack, view, hung);
        else if (view.HasSheet && view.Sheets.Length > 0) Sheets(stack, view, hung);
        else if (view.ShowsPages && view.Change != "removed") Pages(stack, view, directoryId, hung);
        else if (view.Parts.Length > 0) Parts(stack, view, directoryId, hung);
        else if (view.Values.Length > 0) Values(stack, view, hung);
        else Whole(stack, view, directoryId);
        // What hangs on the file, and what lost its place.
        var place = new ReviewPlace(view.Path, "file");
        if (Notes.Pinned(view, view.Threads.Where(thread => !hung.Contains(thread.Id)), place) is { } rest) stack.Children.Add(rest);
        return stack;
    }

    private void Hang(Panel into, ReviewFileView view, IEnumerable<ReviewThread> threads, ReviewPlace? place, HashSet<string> hung)
    {
        var here = threads.Where(thread => hung.Add(thread.Id)).ToArray();
        if (Notes.Pinned(view, here, place) is { } pinned) into.Children.Add(pinned);
    }

    private static UIElement Note(string text, bool below = false)
    {
        var words = LoopLook.Text(text, 12.5, LoopLook.Ink3, wrap: true);
        words.Margin = new(28, below ? 10 : 12, 28, 12);
        return words;
    }

    // MARK: Lines

    private void Lines(StackPanel stack, ReviewFileView view, HashSet<string> hung)
    {
        foreach (var hunk in view.Hunks)
        {
            var title = LoopLook.Text(view.HunkTitle(hunk), 11.5, LoopLook.Ink3);
            if (view.Code) title.FontFamily = Theme.Mono;
            stack.Children.Add(new Border { Child = title, Background = Theme.Solid(0x2E000000), Padding = new(28, 5, 20, 6) });
            var drawn = (StackPanel)LoopChangeView.Lines([hunk], view.Code);
            var rows = drawn.Children.OfType<UIElement>().ToArray();
            drawn.Children.Clear();
            for (var index = 0; index < hunk.Length; index++)
            {
                var line = hunk[index];
                if (line.After is not { } number) { stack.Children.Add(rows[index]); continue; }
                var place = new ReviewPlace(view.Path, "line", $"Line {number}", line.Text, Line: number, Text: line.Text);
                var tools = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right, VerticalAlignment = VerticalAlignment.Top, Margin = new(0, 0, 14, 0), Visibility = Visibility.Hidden };
                if (view.Writable) tools.Children.Add(Small("Suggest edit", "\uE70F", () => Notes.Compose(place with { SuggestFirst = true })));
                tools.Children.Add(Small("Comment on line", "\uE90A", () => Notes.Compose(place)));
                var row = new Grid { Background = desk.Flashed == LoopReviewDesk.FlashKey(view.Path, number) ? Theme.Tint(Color.FromRgb(0x8E, 0xC5, 0xF4), 0.28) : Brushes.Transparent, Children = { rows[index], tools } };
                row.MouseEnter += (_, _) => tools.Visibility = Visibility.Visible;
                row.MouseLeave += (_, _) => tools.Visibility = Visibility.Hidden;
                stack.Children.Add(row);
                Hang(stack, view, view.Threads.Where(thread => thread.Line == number && thread.AnchorKind == "line"), place, hung);
            }
        }
        if (view.Lines.Truncated) stack.Children.Add(Note("Only the first changes are shown. Open the file to see the rest."));
    }

    private static Border Small(string title, string glyph, Action action)
    {
        var button = LoopLook.Clickable(LoopParts.Across(5, Theme.Icon(glyph, 10, LoopLook.Sky), LoopLook.Text(title, 11.5, weight: FontWeights.Medium)), action, title);
        (button.Padding, button.CornerRadius, button.Margin) = (new(8, 1, 8, 2), new(8), new(4, 0, 0, 0));
        return new() { Child = button, Background = LoopLook.Lift, CornerRadius = new(8), Margin = new(4, 0, 0, 0) };
    }

    // MARK: Sheets

    private void Sheets(StackPanel stack, ReviewFileView view, HashSet<string> hung)
    {
        foreach (var (name, hunks) in view.Sheets)
        {
            if (!view.Csv || view.Sheets.Length > 1) { var title = LoopLook.Text(name, 13, weight: FontWeights.SemiBold); title.Margin = new(28, 14, 20, 8); stack.Children.Add(title); }
            foreach (var hunk in hunks)
            {
                var grid = new Grid { HorizontalAlignment = HorizontalAlignment.Left, Margin = new(28, 0, 20, 0) };
                grid.ColumnDefinitions.Add(new() { Width = new(46) });
                foreach (var _ in hunk.Columns) grid.ColumnDefinitions.Add(new() { Width = GridLength.Auto, MinWidth = 76, MaxWidth = 260 });
                void Put(UIElement cell, int row, int column) { Grid.SetRow(cell, row); Grid.SetColumn(cell, column); grid.Children.Add(cell); }
                Border Head(string text) => new() { Child = LoopLook.Text(text, 11, LoopLook.Ink3), Padding = new(8, 3, 8, 4), BorderBrush = LoopLook.Line, BorderThickness = new(0, 0, 1, 1) };
                grid.RowDefinitions.Add(new() { Height = GridLength.Auto });
                Put(Head(""), 0, 0);
                for (var index = 0; index < hunk.Columns.Length; index++) Put(Head(hunk.Columns[index].Letter), 0, index + 1);
                foreach (var row in hunk.Rows)
                {
                    grid.RowDefinitions.Add(new() { Height = GridLength.Auto });
                    var at = grid.RowDefinitions.Count - 1;
                    Put(Head(row.Number.ToString(CultureInfo.InvariantCulture)), at, 0);
                    for (var index = 0; index < Math.Min(row.Cells.Length, hunk.Columns.Length); index++)
                    {
                        var (cell, column) = (row.Cells[index], hunk.Columns[index].Index);
                        var place = view.CellPlace(name, row.Number, column, cell.Value);
                        Put(CellView(view, name, row, cell, column, place), at, index + 1);
                    }
                    var threads = view.Threads.Where(thread => thread.Row == row.Number && (view.Csv || thread.Sheet == name) && hunk.Columns.Any(column => column.Index == thread.Column)).ToArray();
                    var asked = hunk.Columns.Select(column => view.CellPlace(name, row.Number, column.Index, null).Key).FirstOrDefault(key => key == Notes.Composing?.Key || desk.Asking.Contains(key));
                    var below = new StackPanel();
                    if (threads.Length > 0 || asked != null) Hang(below, view, threads, asked == null ? null : asked == Notes.Composing?.Key ? Notes.Composing : PlaceFor(view, name, row.Number, hunk, asked), hung);
                    if (below.Children.Count == 0) continue;
                    grid.RowDefinitions.Add(new() { Height = GridLength.Auto });
                    Put(below, grid.RowDefinitions.Count - 1, 0);
                    Grid.SetColumnSpan(below, hunk.Columns.Length + 1);
                    below.MinWidth = 420;
                }
                stack.Children.Add(new ScrollViewer { Content = grid, HorizontalScrollBarVisibility = ScrollBarVisibility.Auto, VerticalScrollBarVisibility = ScrollBarVisibility.Disabled, Focusable = false, Margin = new(0, 0, 0, 14) });
            }
        }
        stack.Children.Add(Note("Double-click a cell to comment on it or suggest a value."));
        if (view.SheetTruncated) stack.Children.Add(Note("Only the first changes are shown. Open the file to see the rest."));
    }

    private static ReviewPlace? PlaceFor(ReviewFileView view, string sheet, int row, ReviewFileView.Hunk hunk, string key) => hunk.Columns.Select(column => view.CellPlace(sheet, row, column.Index, null)).FirstOrDefault(place => place.Key == key);

    private Border CellView(ReviewFileView view, string sheet, ReviewFileView.Row row, ReviewFileView.Cell cell, int column, ReviewPlace place)
    {
        bool added = row.Kind == "add", removed = row.Kind == "remove", heading = row.Kind == "heading";
        var parts = new List<UIElement?>();
        if (cell.Changed && !string.IsNullOrEmpty(cell.Before)) { var old = LoopLook.Text(cell.Before, 11.5, LoopLook.Bad); old.TextDecorations = TextDecorations.Strikethrough; old.TextTrimming = TextTrimming.CharacterEllipsis; parts.Add(old); }
        var now = LoopLook.Text(cell.Value, 12.5, heading ? LoopLook.Ink2 : LoopLook.Ink, heading ? FontWeights.SemiBold : null);
        now.TextTrimming = TextTrimming.CharacterEllipsis;
        parts.Add(cell.Recalculated ? LoopParts.Across(5, now, LoopLook.Text("ƒ", 11, LoopLook.Ink3)) : now);
        var lit = desk.Flashed == LoopReviewDesk.FlashKey(view.Path, sheet, row.Number, column) || Notes.Composing?.Key == place.Key;
        var box = new Border
        {
            Child = LoopParts.Down(0, [.. parts]), Padding = new(8, 4, 8, 5), BorderBrush = lit ? LoopLook.Sky : LoopLook.Line, BorderThickness = lit ? new(1) : new(0, 0, 1, 1),
            Background = lit ? Theme.Tint(Color.FromRgb(0x8E, 0xC5, 0xF4), 0.24) : added ? Theme.Tint(((SolidColorBrush)LoopLook.Lime).Color, 0.10) : removed ? Theme.Tint(((SolidColorBrush)LoopLook.Bad).Color, 0.14) : cell.Changed && !cell.Recalculated ? Theme.Tint(((SolidColorBrush)LoopLook.Lime).Color, 0.10) : Brushes.Transparent,
            ToolTip = cell.Recalculated ? "A formula: its value changed because the cells it works from did" : cell.Value.Length > 24 ? cell.Value : null,
        };
        if (!removed) box.MouseLeftButtonDown += (_, e) => { if (e.ClickCount == 2) { e.Handled = true; Notes.Compose(cell.Recalculated ? place with { Suggestable = false } : place); } };
        return box;
    }

    // MARK: Values and passages

    private void Values(StackPanel stack, ReviewFileView view, HashSet<string> hung)
    {
        foreach (var value in view.Values)
        {
            var place = new ReviewPlace(view.Path, "value", value.Label, value.After, Value: value.After, Place: value.Place, ObjectId: value.ObjectId) { Title = value.Place ?? value.Label, Suggestable = !value.Recalculated };
            var shown = LoopChangeView.Value(new(value.Kind, value.Label, value.Place, value.Before, value.After, value.Recalculated), view.Code);
            var comment = Small("Comment", "\uE90A", () => Notes.Compose(place));
            (comment.HorizontalAlignment, comment.VerticalAlignment, comment.Visibility, comment.Margin) = (HorizontalAlignment.Right, VerticalAlignment.Top, Visibility.Hidden, new(0, 4, 14, 0));
            var row = new Grid { Background = Brushes.Transparent, Children = { shown, comment } };
            if (value.Kind != "removed") { row.MouseEnter += (_, _) => comment.Visibility = Visibility.Visible; row.MouseLeave += (_, _) => comment.Visibility = Visibility.Hidden; }
            stack.Children.Add(row);
            Hang(stack, view, view.Threads.Where(thread => value.ObjectId != null && thread.ObjectId == value.ObjectId || thread.ObjectId == null && thread.Spot == null && value.Place != null && thread.PositionPlace == value.Place), place, hung);
        }
        if (view.ValueCount > view.Values.Length) stack.Children.Add(Note($"And {LoopFormat.Count(view.ValueCount - view.Values.Length)} more."));
    }

    // MARK: Pages with notes on them

    private void Pages(StackPanel stack, ReviewFileView view, string directoryId, HashSet<string> hung)
    {
        if (pages == null) pages = new(store, directoryId, view, desk.Send, _ => redraw()); else { Free(pages); pages.Update(view); }
        var kind = LoopFormat.Extension(view.Path) switch { "pdf" => "PDF", "pptx" => "deck", _ => "document" };
        stack.Children.Add(Note(view.Writable ? $"Highlight any words on the page to suggest an edit. Accepting it writes the change into the {kind}." : "Highlight words on the page to leave a note on them."));
        stack.Children.Add(pages);
        if (pages.Waiting != null) stack.Children.Add(ReviewNotes.Working("Adding your note…"));
        if (pages.Chosen is { } chosen)
        {
            if (view.Parts.FirstOrDefault(part => part.ObjectId == chosen) is { } part)
            {
                var place = part.At(view.Path) with { Suggestable = part.Editable && view.Writable };
                var words = LoopLook.Text(part.Value ?? part.Label ?? "", 13, LoopLook.Ink, wrap: true);
                words.MaxHeight = 90;
                var strip = LoopParts.Down(8, LoopLook.Text(part.Place ?? part.Label ?? "This passage", 12, LoopLook.Ink3, FontWeights.Medium), words,
                    LoopParts.Across(6, place.Suggestable && part.Value != null ? LoopLook.Button("Suggest edit", () => Notes.Compose(place with { SuggestFirst = true }), glyph: "\uE70F") : null, LoopLook.Button("Comment", () => Notes.Compose(place with { Suggestable = false }), glyph: "\uE90A")));
                stack.Children.Add(new Border { Child = strip, Padding = new(28, 14, 24, 14) });
                Hang(stack, view, view.Threads.Where(thread => thread.ObjectId == chosen), place, hung);
            }
            else Hang(stack, view, view.Threads.Where(thread => "thread:" + thread.Id == chosen), null, hung);
        }
        if (view.Values.Length == 0) return;
        var fold = LoopLook.Clickable(LoopParts.Across(7, Theme.Icon(values ? "\uE70D" : "\uE76C", 9, LoopLook.Ink3), LoopLook.Text(LoopFormat.Of(Math.Max(view.ValueCount, view.Values.Length), "change"), 13, LoopLook.Ink2, FontWeights.Medium)), () => { values = !values; redraw(); }, values ? "Hide what changed" : "Show what changed");
        (fold.Padding, fold.CornerRadius) = (new(28, 10, 24, 11), new(0));
        stack.Children.Add(fold);
        if (values) Values(stack, view, hung);
    }

    // MARK: Values the file's reader found, such as a drawing's

    private void Parts(StackPanel stack, ReviewFileView view, string directoryId, HashSet<string> hung)
    {
        var source = view.Source(directoryId, store.Overview);
        if (previews && source != null) Preview(stack, source, 340);
        if (partsFrame == null)
        {
            var (frame, box) = LoopParts.Field("Find a value", filter, "\uE721");
            box.TextChanged += (_, _) => { using var dark = LoopLook.As(true); (filter, limit) = (box.Text, PartsFirst); FillParts([]); };
            partsFrame = frame;
            partsFrame.Width = 320;
            partsCount = LoopLook.Text("", 12, LoopLook.Ink3);
            partsRows = new();
        }
        var said = LoopLook.Text(view.Writable ? "Double-click a value, or choose Suggest edit, to change it. Accepting writes it into the file. Values worked out from the geometry take notes only." : "Leave a note on a value.", 13, LoopLook.Ink3, wrap: true);
        var top = LoopParts.Row([], said, source == null ? [] : [LoopLook.Button(previews ? "Hide preview" : "Show preview", () => { previews = !previews; redraw(); }, glyph: previews ? "\uED1A" : "\uE7B3")]);
        stack.Children.Add(new Border { Child = LoopParts.Down(10, top, LoopParts.Across(10, Free(partsFrame), Free(partsCount!))), Padding = new(28, 14, 28, 14) });
        stack.Children.Add(Free(partsRows!));
        FillParts(hung);
    }

    private void FillParts(HashSet<string> hung)
    {
        if (partsRows is not { } rows || partsCount == null || file is not { } view) return;
        var changed = view.Values.Select(value => value.ObjectId).OfType<string>().ToHashSet();
        var first = view.Threads.Select(thread => thread.ObjectId).OfType<string>().Concat(changed).ToHashSet();
        var found = ReviewPart.Matching(view.Parts, filter, first);
        partsCount.Text = filter.Length == 0 ? LoopFormat.Of(view.Parts.Length, "value") : $"{LoopFormat.Count(found.Count)} of {LoopFormat.Count(view.Parts.Length)}";
        rows.Children.Clear();
        foreach (var part in found.Take(limit))
        {
            var place = part.At(view.Path) with { Suggestable = part.Editable && view.Writable };
            var edits = place.Suggestable && part.Value != null;
            var tools = LoopParts.Across(4, edits ? Small("Suggest edit", "\uE70F", () => Notes.Compose(place with { SuggestFirst = true })) : null, Small("Comment", "\uE90A", () => Notes.Compose(place with { Suggestable = false })));
            tools.Opacity = 0;
            var name = LoopLook.Text(part.Label ?? part.Place ?? "", 13);
            var where = LoopLook.Text(part.Place ?? "", 11.5, LoopLook.Ink3);
            name.TextTrimming = where.TextTrimming = TextTrimming.CharacterEllipsis;
            var value = LoopLook.Text(part.Value ?? "", 13, LoopLook.Ink, FontWeights.Medium);
            (value.MaxWidth, value.TextTrimming, value.ToolTip) = (280, TextTrimming.CharacterEllipsis, part.Value);
            var right = new List<FrameworkElement>();
            if (changed.Contains(part.ObjectId)) right.Add(LoopParts.Tag("Changed", LoopLook.Lime));
            if (view.Writable && !part.Editable) right.Add(LoopParts.Tag("Notes only", LoopLook.Ink3));
            right.Add(value);
            right.Add(tools);
            var row = new Border { Child = LoopParts.Row([], LoopParts.Down(1, name, part.Place != null && part.Label != null ? where : null), right), Padding = new(28, 7, 20, 8), Background = Brushes.Transparent, BorderBrush = LoopLook.Line, BorderThickness = new(0, 0, 0, 1) };
            row.MouseEnter += (_, _) => { tools.Opacity = 1; row.Background = LoopLook.Hover; };
            row.MouseLeave += (_, _) => { tools.Opacity = 0; row.Background = Brushes.Transparent; };
            row.MouseLeftButtonDown += (_, e) => { if (e.ClickCount == 2) { e.Handled = true; Notes.Compose(place with { SuggestFirst = edits }); } };
            rows.Children.Add(row);
            Hang(rows, view, view.Threads.Where(thread => thread.ObjectId == part.ObjectId), place, hung);
        }
        // Notes on values past those shown still count as hung: they are in the list, further down.
        foreach (var part in found.Skip(limit)) foreach (var thread in view.Threads.Where(thread => thread.ObjectId == part.ObjectId)) hung.Add(thread.Id);
        if (found.Count == 0) rows.Children.Add(Note("No value matches."));
        if (found.Count <= limit) return;
        var left = found.Count - limit;
        var more = LoopParts.Across(8, LoopLook.Button($"Show {LoopFormat.Count(Math.Min(PartsMore, left))} more ({LoopFormat.Count(left)} left)", () => More(PartsMore)), left <= FewLeft ? LoopLook.Button($"Show all {LoopFormat.Count(found.Count)}", () => More(left)) : null);
        more.Margin = new(28, 8, 20, 10);
        rows.Children.Add(more);
        void More(int count) { using var dark = LoopLook.As(true); limit += count; FillParts([]); }
    }

    // MARK: The whole file

    private bool Preview(StackPanel stack, LoopSource source, double height)
    {
        if (store.FileOf(source) is not { } path || !System.IO.File.Exists(path)) return false;
        if (whole == null) whole = new(store, source, path, null); else Free(whole);
        stack.Children.Add(new Border { Child = whole, Height = height, BorderBrush = LoopLook.Line, BorderThickness = new(0, 1, 0, 1), ClipToBounds = true });
        return true;
    }

    private void Whole(StackPanel stack, ReviewFileView view, string directoryId)
    {
        var says = view.Change switch
        {
            "unchanged" or "review" => "No one has edited this file. Comment on it below to ask for a change.",
            "removed" => "Removed from the folder. Lasso keeps its last version.",
            "renamed" or "moved" => "Only its name or place changed.",
            _ => view.Kind == "file" ? "Lasso doesn’t read inside this kind of file, so there is nothing to show line by line." : "Nothing Lasso reads in this file changed.",
        };
        stack.Children.Add(Note(says));
        if (view.Source(directoryId, store.Overview) is { } source) Preview(stack, source, FileTall);
        if (!view.Writable && view.Change != "removed") stack.Children.Add(Note("Lasso doesn’t write this kind of file. A suggestion here is made in its own app.", true));
    }
}
