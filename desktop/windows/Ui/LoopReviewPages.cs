using System;
using System.Collections.Generic;
using System.Linq;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using Lasso.Windows.Assist;
using Lasso.Windows.Core;

namespace Lasso.Windows.Ui;

/// <summary>
/// A PDF, Word file or deck under review as its own pages: changed passages washed, notes pinned where they
/// belong, and any words that are dragged over ready for a note or a new wording. Mirrors LoopReviewCanvas.
/// </summary>
internal sealed class LoopReviewPages : Grid, IDisposable
{
    internal const double Tall = 560;
    private readonly LoopStore store;
    private readonly Action<ReviewPlace, string, string?> send;
    private readonly Action<string?> chose;
    private readonly Border over = new() { HorizontalAlignment = HorizontalAlignment.Left, VerticalAlignment = VerticalAlignment.Top };
    private readonly System.Threading.CancellationTokenSource closing = new();
    private PageView? pages;
    private ReviewFileView file;
    private (int Page, int First, int Last)? picked;
    private (int Page, int Word, Point At, bool Dragged)? press;
    private readonly Dictionary<string, (int Page, Rect Box)?> found = [];

    /// <summary>The passage whose notes are open below: a part's id, or "thread:" and a conversation's.</summary>
    internal string? Chosen { get; set; }
    internal string? Waiting { get; private set; }
    private bool Slides => LoopFormat.Extension(file.Path) == "pptx";
    private string PageName => Slides ? "Slide" : "Page";

    internal LoopReviewPages(LoopStore store, string directoryId, ReviewFileView file, Action<ReviewPlace, string, string?> send, Action<string?> chose)
    {
        (this.store, this.file, this.send, this.chose) = (store, file, send, chose);
        Height = Tall;
        Children.Add(LoopParts.Loading(Slides ? "Reading the slides…" : "Reading the file…"));
        ClipToBounds = true;
        Load(directoryId);
    }

    public void Dispose() { closing.Cancel(); pages?.Dispose(); }

    private async void Load(string directoryId)
    {
        try
        {
            string objectId, version;
            if (file.Parts.FirstOrDefault(part => part.VersionId != null) is { } part) (objectId, version) = (part.ObjectId, part.VersionId!);
            else if (file.Source(directoryId, store.Overview) is { } source && await store.ShareTarget(source, closing.Token) is { VersionId: { } made } target) (objectId, version) = (target.ObjectId, made);
            else throw new ApiException(422, "Lasso has no pages for this file yet.");
            using (LoopLook.As(true)) pages = new((number, token) => PagePicture.Load(store.Api, objectId, version, null, number, LoopFormat.Extension(file.Path) != "pdf", token));
            string? problem = null;
            pages.Failed += message => problem = message;
            pages.Overlay += Draw;
            pages.Pressed += Pressed;
            pages.Dragged += Dragged;
            pages.Released += Released;
            pages.Loaded2 += () => found.Clear();
            pages.Scroll.ScrollChanged += (_, _) => Float();
            var first = await pages.Open(1);
            if (closing.IsCancellationRequested) return;
            if (first == null) throw new ApiException(422, problem ?? "These pages couldn’t be drawn.");
            Children.Clear();
            Children.Add(pages.Scroll);
            Children.Add(over);
        }
        catch (Exception error) when (LassoApi.IsExpected(error))
        {
            if (closing.IsCancellationRequested) return;
            using var dark = LoopLook.As(true);
            Height = 150;
            Children.Clear();
            Children.Add(LoopParts.Empty("\uE8A5", "No Pages to Show", (error is ApiException ? error.Message : "These pages couldn’t be drawn.") + " Its changes are listed below."));
        }
    }

    internal void Update(ReviewFileView next)
    {
        file = next;
        found.Clear();
        // The conversation a new note began is the one to open, once the server has answered with it.
        if (Waiting is { } words && file.Threads.LastOrDefault(thread => thread.ObjectId == null && thread.Spot != null && (thread.Current == words || thread.Highlighted == words)) is { } made) { Waiting = null; Chosen = "thread:" + made.Id; }
        pages?.InvalidateVisual();
    }

    // MARK: Marks

    private sealed record Mark(string Id, int? Page, ReviewSpot? Box, string? Words, bool Changed, int Open, bool Closed);
    private IEnumerable<Mark> Marks()
    {
        var changed = file.Values.Select(value => value.ObjectId).OfType<string>().ToHashSet();
        foreach (var part in file.Parts)
        {
            var threads = file.Threads.Where(thread => thread.ObjectId == part.ObjectId).ToArray();
            if (!changed.Contains(part.ObjectId) && threads.Length == 0 && part.ObjectId != Chosen) continue;
            var open = threads.Count(thread => !thread.IsClosed);
            yield return new(part.ObjectId, part.Spot?.Page, part.Spot, part.Value, changed.Contains(part.ObjectId), open, open == 0 && threads.Length > 0);
        }
        foreach (var thread in file.Threads.Where(thread => thread is { ObjectId: null, Spot: not null }))
            yield return new("thread:" + thread.Id, thread.Spot!.Page, thread.Spot, thread.Current, false, thread.IsClosed ? 0 : 1, thread.IsClosed);
    }

    /// <summary>Where a mark is on a page: its box when its reader gave one, and otherwise where its words are.</summary>
    private Rect? BoxOn(Mark mark, int number)
    {
        if (mark.Box is { HasBox: true } box) return box.Page == number ? new(box.X!.Value, box.Y, box.Width, box.Height) : null;
        if (mark.Page is { } own && own != number || mark.Words == null) return null;
        var key = mark.Id + "|" + number;
        if (found.TryGetValue(key, out var known)) return known?.Box;
        Rect? place = null;
        if (pages?.Page(number) is { } page && PageWords.Find(page.Words, mark.Words) is { } range)
            foreach (var bar in PageWords.Bars(page.Words[range.First..(range.Last + 1)]))
            {
                var line = new Rect(bar.X, bar.Y, bar.Width, bar.Height);
                place = place is { } so ? Rect.Union(so, line) : line;
            }
        found[key] = place is { } made ? (number, made) : null;
        return place;
    }

    private static Rect On(Rect box, Rect page) => new(page.X + box.X * page.Width, page.Y + box.Y * page.Height, Math.Max(1, box.Width * page.Width), Math.Max(1, box.Height * page.Height));
    private static Rect Pin(Rect shape) => new(shape.Right - 9, shape.Y - 11, 20, 20);

    private void Draw(DrawingContext drawing, int number, Rect rect)
    {
        foreach (var mark in Marks())
        {
            if (BoxOn(mark, number) is not { } box) continue;
            var shape = On(box, rect);
            shape.Inflate(2, 1);
            var chosen = mark.Id == Chosen;
            drawing.DrawRectangle(Theme.Solid(chosen ? 0x598EC5F4u : mark.Changed ? 0x3DC6E83Au : 0x24F5B942), chosen ? new(LoopLook.Sky, 1.5) : null, shape);
            if (mark.Open == 0 && !mark.Closed) continue;
            var pin = Pin(shape);
            drawing.DrawEllipse(mark.Open > 0 ? LoopLook.Sky : Theme.Solid(0xFF8A8A82), new(Brushes.White, 1.5), new(pin.X + 10, pin.Y + 10), 10, 10);
            var count = new FormattedText(mark.Open > 0 ? mark.Open.ToString(System.Globalization.CultureInfo.CurrentCulture) : "✓", System.Globalization.CultureInfo.CurrentCulture, FlowDirection.LeftToRight, new Typeface(Theme.Font, FontStyles.Normal, FontWeights.Bold, FontStretches.Normal), 11, mark.Open > 0 ? LoopLook.OnSky : Brushes.White, VisualTreeHelper.GetDpi(this).PixelsPerDip);
            drawing.DrawText(count, new(pin.X + 10 - count.Width / 2, pin.Y + 10 - count.Height / 2));
        }
        if (picked is not { } range || range.Page != number || pages?.Page(number) is not { } page) return;
        foreach (var bar in PageWords.Bars(page.Words[range.First..(range.Last + 1)])) drawing.DrawRectangle(Theme.Solid(0x668EC5F4), null, On(new(bar.X, bar.Y, bar.Width, bar.Height), rect));
    }

    // MARK: Highlighting words

    private void Pressed(int number, Point at, int clicks)
    {
        over.Child = null;
        picked = null;
        press = null;
        if (pages?.Page(number) is { Words.Length: > 0 } page && PageWords.Nearest(page.Words, at.X, at.Y) is { } word)
        {
            press = (number, word, at, clicks >= 2);
            if (clicks >= 2)
            {
                int first = word, last = word;
                if (clicks >= 3)
                {
                    while (first > 0 && PageWords.SameLine(page.Words[first - 1], page.Words[word])) first--;
                    while (last + 1 < page.Words.Length && PageWords.SameLine(page.Words[last + 1], page.Words[word])) last++;
                }
                picked = (number, first, last);
            }
        }
        else press = (number, -1, at, false);
        pages?.InvalidateVisual();
    }

    private void Dragged(int number, Point at)
    {
        if (press is not { Word: >= 0 } start || number != start.Page || pages?.Page(number) is not { Words.Length: > 0 } page || PageWords.Nearest(page.Words, at.X, at.Y) is not { } word) return;
        if (!start.Dragged && word == start.Word && Math.Abs(at.X - start.At.X) < 0.008) return;
        press = start with { Dragged = true };
        picked = (number, Math.Min(word, start.Word), Math.Max(word, start.Word));
        pages.InvalidateVisual();
    }

    private void Released()
    {
        if (press is not { } start) return;
        press = null;
        if (picked != null) { Float(); return; }
        if (pages?.RectOf(start.Page) is not { } rect) return;
        // A plain click opens the notes pinned under it, or the passage clicked on.
        var at = new Point(rect.X + start.At.X * rect.Width, rect.Y + start.At.Y * rect.Height);
        var hit = Marks().Select(mark => (mark.Id, Box: BoxOn(mark, start.Page))).Where(mark => mark.Box != null).Select(mark => (mark.Id, Shape: On(mark.Box!.Value, rect)))
            .Where(mark => mark.Shape.Contains(at) || Pin(mark.Shape).Contains(at)).OrderBy(mark => mark.Shape.Width * mark.Shape.Height).Select(mark => mark.Id).FirstOrDefault()
            ?? file.Parts.Where(part => part.Spot?.Page == start.Page && part.Spot.Contains(start.At.X, start.At.Y)).OrderBy(part => part.Spot!.Width * part.Spot.Height).FirstOrDefault()?.ObjectId;
        Chosen = hit;
        pages.InvalidateVisual();
        chose(hit);
    }

    private void Dismiss() { picked = null; over.Child = null; pages?.InvalidateVisual(); }

    /// <summary>Puts the bar, or the box it opens into, beside the highlighted words.</summary>
    private void Float()
    {
        if (press != null || picked is not { } range || pages?.Page(range.Page) is not { } page || pages.RectOf(range.Page) is not { } rect) return;
        var words = page.Words[range.First..(range.Last + 1)];
        double left = words.Min(word => word.X), top = words.Min(word => word.Y), right = words.Max(word => word.X + word.Width), bottom = words.Max(word => word.Y + word.Height);
        var shape = On(new(left, top, right - left, bottom - top), rect);
        shape.Offset(0, -pages.Scroll.VerticalOffset);
        if (over.Child == null) { using var dark = LoopLook.As(true); over.Child = Bar(); }
        over.Measure(new(ActualWidth, ActualHeight));
        var size = over.DesiredSize;
        size = new(size.Width - over.Margin.Left, size.Height - over.Margin.Top);
        var below = shape.Bottom + 8;
        var above = shape.Y - size.Height - 8;
        var isCard = over.Child is Border { Tag: "card" };
        var y = isCard ? below + size.Height <= ActualHeight - 8 ? below : Math.Max(8, above) : above >= 8 ? above : below;
        over.Margin = new(Math.Clamp(shape.X + shape.Width / 2 - size.Width / 2, 12, Math.Max(12, ActualWidth - size.Width - 24)), Math.Clamp(y, 8, Math.Max(8, ActualHeight - size.Height - 8)), 0, 0);
    }

    private UIElement Bar()
    {
        var parts = new List<UIElement?>();
        if (file.Writable) parts.Add(Choice("Suggest edit", "\uE70F", true));
        parts.Add(Choice("Comment", "\uE90A", false));
        parts.Add(LoopParts.Tool("\uE711", Dismiss, "Clear the highlight", 9));
        return new Border { Child = LoopParts.Across(2, [.. parts]), Background = LoopLook.Panel, BorderBrush = LoopLook.Line, BorderThickness = new(1), CornerRadius = new(12), Padding = new(4) };
        Border Choice(string title, string glyph, bool suggests)
        {
            var button = LoopLook.Clickable(LoopParts.Across(6, Theme.Icon(glyph, 12, LoopLook.Sky), LoopLook.Text(title, 12.5, weight: FontWeights.Medium)), () => Card(suggests), title);
            (button.Padding, button.CornerRadius) = (new(10, 4, 10, 5), new(9));
            return button;
        }
    }

    private void Card(bool suggests)
    {
        if (picked is not { } range || pages?.Page(range.Page) is not { } page) return;
        var covered = page.Words[range.First..(range.Last + 1)];
        if (ReviewHighlight.Words(string.Join(' ', covered.Select(word => word.Text))) is not { } words) { Dismiss(); return; }
        double left = covered.Min(word => word.X), top = covered.Min(word => word.Y), right = covered.Max(word => word.X + word.Width), bottom = covered.Max(word => word.Y + word.Height);
        ReviewPlace place;
        var part = ReviewPart.Holding(words, range.Page, (left + right) / 2, (top + bottom) / 2, file.Parts);
        if (part != null) place = part.At(file.Path, words);
        else
        {
            var where = $"{PageName} {range.Page}";
            object spot = Slides ? new { slide = range.Page } : LoopFormat.Extension(file.Path) == "pdf" ? new { page = range.Page, bbox = new { x = left, y = top, width = right - left, height = bottom - top } } : new { page = range.Page };
            place = new(file.Path, "value", words, words, Value: words, Place: where, Highlighted: words) { Title = $"{where} · “{words}”", Spot = spot };
        }
        place = place with { SuggestFirst = suggests, Suggestable = place.Suggestable && file.Writable };
        using var dark = LoopLook.As(true);
        // A place that asks for a note first must not open on the new wording.
        var asked = suggests ? file : file with { Writable = false };
        var box = new ReviewComposer(place, asked, false, (text, after) =>
        {
            if (part != null) Chosen = part.ObjectId; else Waiting = words;
            Dismiss();
            send(place, text, after);
            chose(Chosen);
        }, Dismiss, card: true);
        over.Child = new Border { Tag = "card", Child = box, Width = Math.Clamp(ActualWidth - 32, 280, 400), Background = LoopLook.Panel, BorderBrush = LoopLook.Line, BorderThickness = new(1), CornerRadius = new(14), Padding = new(14) };
        over.UpdateLayout();
        Float();
    }
}
