using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using Lasso.Windows.Core;
using Lasso.Windows.Ui;

namespace Lasso.Windows.Assist;

/// <summary>The words chosen from a document, ready to be planned into the text.</summary>
internal sealed record PassagePick(string Body, string? Citation, bool Quoted, double? VideoTime, PassageTrigger? Replacing);

/// <summary>A passage's whole document, to highlight the exact words from. Mirrors PassagePickerView and its bodies.</summary>
internal sealed class PassagePicker(LassoApi api) : PickerFrame(api, new(700, 620))
{
    private readonly TextBlock citation = Theme.Text("", 11, Theme.Secondary);
    private PassageDocument? document;
    private PassageBody? body;
    private Border? insert, link;
    private Action<PassagePick>? inserted, linked;

    internal void Open(Suggestion row, string typed, Rect caret, Action<PassagePick> insertPick, Action<PassagePick> linkPick, Action cancelled)
    {
        (inserted, linked) = (insertPick, linkPick);
        document = null;
        body = null;
        Open(row, caret, cancelled);
        _ = Load(typed);
    }

    private async Task Load(string typed)
    {
        var token = Loading.Token;
        try
        {
            var query = $"version={LassoApi.Escape(Row.VersionId)}&snapshot={LassoApi.Escape(Row.SnapshotId)}&typed={LassoApi.Escape(typed.Length > 2000 ? typed[^2000..] : typed)}";
            var opened = PassageDocument.Parse(await Api.GetAsync($"api/dependency-objects/{LassoApi.Escape(Row.PassageObjectId)}/passages?{query}", token));
            if (token.IsCancellationRequested) return;
            if (opened is not { Unavailable: null }) { Body.Content = Note(opened?.Unavailable ?? "This source could not be opened."); return; }
            document = opened;
            Title.Text = opened.Name;
            body = opened.Kind switch
            {
                "pdf" => new PdfBody(opened, Accent, new((page, cancel) => PagePicture.Load(Api, Row.PassageObjectId!, Row.VersionId, Row.SnapshotId, page, false, cancel))),
                "slides" => new SlidesBody(opened, Accent, number => Api.BytesAsync($"api/dependency-objects/{LassoApi.Escape(Row.PassageObjectId)}/slides/{number}?version={LassoApi.Escape(Row.VersionId)}&snapshot={LassoApi.Escape(Row.SnapshotId)}", token)),
                "video" => new VideoBody(opened, Accent), _ => new TextBody(opened, Accent),
            };
            body.Changed += Update;
            Body.Content = body.View;
            Body.UpdateLayout();
            body.Open();
            Update();
        }
        catch (Exception error) when (LassoApi.IsExpected(error)) { if (!token.IsCancellationRequested) Body.Content = Note("This source could not be opened."); }
    }

    protected override void BuildFooter()
    {
        insert = Theme.Pill("Insert  ⇥", Insert, prominent: true);
        insert.ToolTip = "Insert the highlighted words (Tab)";
        link = Theme.Pill("Insert Link", Link, glyph: "\uE71B");
        link.ToolTip = "Insert the highlighted words as a share link (Ctrl+Shift+Enter)";
        link.Margin = new(8, 0, 0, 0);
        DockPanel.SetDock(insert, Dock.Left);
        DockPanel.SetDock(link, Dock.Left);
        Bar.Children.Add(insert);
        Bar.Children.Add(link);
        var knob = Theme.Switch(HostSettings.Current.PassageInsertsSource, on => { HostSettings.Current.Update(settings => settings.PassageInsertsSource = on); Update(); }, name: "Insert with source");
        knob.Focusable = false;
        DockPanel.SetDock(knob, Dock.Right);
        Bar.Children.Add(knob);
        var label = Theme.Text("Insert with source", 13);
        label.TextAlignment = citation.TextAlignment = TextAlignment.Right;
        citation.MaxWidth = 300;
        Detach(citation);
        var words = new StackPanel { Margin = new(12, -2, 10, 0), VerticalAlignment = VerticalAlignment.Center, Children = { label, citation } };
        DockPanel.SetDock(words, Dock.Right);
        Bar.Children.Add(words);
    }

    private PassagePick? Pick(bool citing) => body?.Pick(citing) is { } pick ? pick with { Replacing = body.IsOpening ? null : document?.Trigger } : null;

    protected override void Update()
    {
        var picked = body?.Pick(true);
        if (insert != null) insert.IsEnabled = picked != null;
        if (link != null) link.IsEnabled = picked != null && Row.Shareable;
        citation.Text = picked?.Citation ?? "";
        citation.Visibility = citation.Text.Length > 0 ? Visibility.Visible : Visibility.Collapsed;
        citation.Foreground = HostSettings.Current.PassageInsertsSource ? Theme.Secondary : Theme.Tertiary;
        Hint.Text = picked == null ? "Highlight the words to insert" : "Tab inserts the highlighted words · Esc goes back";
    }

    internal void Insert() => Finish(inserted, true);
    internal void Link() => Finish(linked, Row.Shareable);
    private void Finish(Action<PassagePick>? done, bool allowed)
    {
        if (!allowed || Pick(HostSettings.Current.PassageInsertsSource) is not { } pick) { System.Media.SystemSounds.Beep.Play(); return; }
        Dismiss();
        done?.Invoke(pick);
    }

    internal void MoveSelection(bool forward, bool byLine, bool selecting) => body?.Move(forward, byLine, selecting);
    protected override void Stop() => body?.Stop();
}

/// <summary>One way of showing a document to highlight from.</summary>
internal abstract class PassageBody(PassageDocument document, Color accent)
{
    protected PassageDocument Document => document;
    protected Color Accent => accent;
    internal event Action? Changed;
    internal abstract UIElement View { get; }
    /// <summary>The highlight is still the one it opened with.</summary>
    internal abstract bool IsOpening { get; }
    internal abstract void Open();
    internal abstract PassagePick? Pick(bool citing);
    internal abstract void Move(bool forward, bool byLine, bool selecting);
    internal virtual void Stop() { }
    protected void Raise() => Changed?.Invoke();
}

/// <summary>Text as its kind of file reads: a Word page, Markdown, lines of a file, a deck's slides or a transcript.</summary>
internal partial class TextBody : PassageBody
{
    private readonly ParagraphView text = new();
    private readonly Border frame;
    private TextRange opening;

    internal TextBody(PassageDocument document, Color accent) : base(document, accent)
    {
        text.Accent = accent;
        text.Show(Styled(document));
        text.SelectionChanged += Raise;
        frame = new() { Child = text.Scroll, Background = Theme.Sunken, BorderBrush = Theme.Line, BorderThickness = new(1), CornerRadius = new(8), ClipToBounds = true };
    }

    internal override UIElement View => frame;
    internal TextRange Selection => text.Selection;
    internal override bool IsOpening => text.Selection == opening;
    internal override void Open() { opening = Document.Selection ?? new(0, 0); text.Select(opening); }
    internal override void Move(bool forward, bool byLine, bool selecting) => text.Move(forward, byLine, selecting);

    internal override PassagePick? Pick(bool citing)
    {
        // The note after a file cut short is not part of it.
        var chosen = new TextRange(Math.Min(text.Selection.Start, Document.Text.Length), Math.Min(text.Selection.End, Document.Text.Length));
        var words = Document.Inserted(chosen);
        return words.Length == 0 ? null : new(words, citing ? Document.Citation(chosen) : null, Document.Kind == "video", Document.Time(chosen), null);
    }

    [GeneratedRegex("`[^`\\n]+`")] private static partial Regex InlineCode();
    [GeneratedRegex(@"(\*\*|__)(?=\S)(.+?)(?<=\S)\1")] private static partial Regex Strong();
    [GeneratedRegex(@"(?<![*\w])([*_])(?=\S)([^*_\n]+?)(?<=\S)\1(?![*\w])")] private static partial Regex Emphasis();
    [GeneratedRegex(@"^(#{1,6})\s+")] private static partial Regex Heading();
    [GeneratedRegex(@"^\s*(?:[-*+]|\d+[.)])\s+")] private static partial Regex ListMarker();

    private static List<Paragraph> Styled(PassageDocument document)
    {
        var lines = document.Text.Split('\n');
        var shown = new List<Paragraph>(lines.Length + 2);
        var markdown = document.Kind == "text" && Path.GetExtension(document.Name).ToLowerInvariant() is ".md" or ".markdown";
        var fenced = false;
        var at = 0;
        foreach (var line in lines)
        {
            var place = new TextRange(at, at + line.Length);
            at = place.End + 1;
            if (markdown) { shown.Add(Markdown(line, ref fenced)); continue; }
            if (document.Kind is "text" or "pdf") { shown.Add(new(line, document.Kind == "pdf" ? 13 : 12, document.Kind == "pdf" ? null : Theme.Mono, After: 2.5) { Looks = Decorated(document, place) }); continue; }
            var heading = document.Headings.Any(range => range.Start < place.End && range.End > place.Start);
            shown.Add(new(line, heading ? 16 : 13.5, Weight: heading ? FontWeights.SemiBold : null, After: document.Kind == "video" ? 9 : 5) { Looks = Decorated(document, place) });
        }
        if (document.Truncated) shown.AddRange([new(""), new("The rest of this file is too long to show here.", 11, Ink: Theme.Tertiary)]);
        return shown;
    }

    private static TextLook[] Decorated(PassageDocument document, TextRange place) => document.Decorations.Where(range => range.Start < place.End && range.End > place.Start)
        .Select(range => new TextLook(new(Math.Max(0, range.Start - place.Start), Math.Min(place.Length, range.End - place.Start)), 11.5, FontWeights.SemiBold, Ink: Theme.Secondary)).ToArray();

    private static Paragraph Markdown(string line, ref bool fenced)
    {
        var whole = new TextRange(0, line.Length);
        if (line.TrimStart().StartsWith("```", StringComparison.Ordinal)) { fenced = !fenced; return new(line, 12, Theme.Mono, Ink: Theme.Tertiary, After: 4); }
        if (fenced) return new(line, 12, Theme.Mono, After: 0, Back: Theme.Hover);
        if (Heading().Match(line) is { Success: true } heading)
        {
            var level = heading.Groups[1].Length;
            return new(line, new[] { 22, 18.5, 16, 14.5, 13.5, 13.5 }[level - 1], Weight: level <= 2 ? FontWeights.Bold : FontWeights.SemiBold, After: 6) { Looks = [new(new(0, heading.Length), Ink: Theme.Tertiary)] };
        }
        var looks = new List<TextLook>();
        if (line.StartsWith('>')) looks.Add(new(whole, Ink: Theme.Secondary));
        if (ListMarker().Match(line) is { Success: true } marker) looks.Add(new(new(0, marker.Length), Ink: Theme.Secondary));
        foreach (Match match in Strong().Matches(line)) looks.Add(new(new(match.Index, match.Index + match.Length), Weight: FontWeights.SemiBold));
        foreach (Match match in Emphasis().Matches(line)) looks.Add(new(new(match.Index, match.Index + match.Length), Style: FontStyles.Italic));
        foreach (Match match in InlineCode().Matches(line)) looks.Add(new(new(match.Index, match.Index + match.Length), 12, Font: Theme.Mono));
        return new(line, After: 5) { Looks = looks };
    }
}

/// <summary>A PDF's own pages. Its text stands in until they are drawn, and when they cannot be.</summary>
internal sealed class PdfBody : PassageBody
{
    private readonly PageView pages;
    private readonly TextBody text;
    private readonly ContentControl view = new() { Focusable = false };
    private (int Page, int Word) anchor, head, first, last;
    private bool drawn, chosen, wholeWords;
    private int? openPage;
    private ((int, int), (int, int))? opening;

    internal PdfBody(PassageDocument document, Color accent, PageView pages) : base(document, accent)
    {
        this.pages = pages;
        text = new(document, accent);
        text.Changed += Raise;
        view.Content = text.View;
        pages.Overlay += Tint;
        pages.Pressed += Press;
        pages.Dragged += (page, point) => { if (NearestOn(page, point) is { } word) Extend(page, word); };
    }

    internal override UIElement View => view;
    internal override bool IsOpening => drawn ? opening is { } start && chosen && start == Order(anchor, head) : text.IsOpening;
    internal override void Move(bool forward, bool byLine, bool selecting) { if (drawn) MoveOnPage(forward, byLine, selecting); else text.Move(forward, byLine, selecting); }
    internal override void Stop() => pages.Dispose();

    internal override async void Open()
    {
        text.Open();
        var wanted = Document.Selection is { } range ? Document.Inserted(range) : "";
        var place = Document.Places.FirstOrDefault(entry => Document.Selection is { } selected && entry.Range.Start < selected.End && entry.Range.End > selected.Start);
        openPage = place?.Number ?? 1;
        // Laid out off screen first, so the text gives way only to a page that is there.
        var opened = await pages.Fetch(openPage.Value);
        if (opened == null || !text.IsOpening) return;
        drawn = true;
        view.Content = new Border { Child = pages.Scroll, BorderBrush = Theme.Line, BorderThickness = new(1), CornerRadius = new(8), ClipToBounds = true };
        await pages.Open(openPage.Value);
        if (wanted.Length > 0 && PageWords.Find(opened.Words, wanted) is { } found)
        {
            (anchor, head, chosen) = ((opened.Page, found.First), (opened.Page, found.Last), true);
            opening = Order(anchor, head);
            pages.Reveal(opened.Page, opened.Words[found.First].Y, 0.4);
        }
        pages.InvalidateVisual();
        Raise();
    }

    private static ((int Page, int Word), (int Page, int Word)) Order((int Page, int Word) left, (int Page, int Word) right) => left.CompareTo(right) <= 0 ? (left, right) : (right, left);
    private int? NearestOn(int page, Point point) => pages.Page(page) is { } shown ? PageWords.Nearest(shown.Words, point.X, point.Y) : null;

    private void Press(int page, Point point, int clicks)
    {
        if (pages.Page(page) is not { Words.Length: > 0 } shown || NearestOn(page, point) is not { } word) return;
        if (Keyboard.Modifiers.HasFlag(ModifierKeys.Shift) && chosen) { Extend(page, word); return; }
        (first, last) = ((page, word), (page, word));
        wholeWords = clicks >= 2;
        if (clicks >= 3)
        {
            while (first.Word > 0 && PageWords.SameLine(shown.Words[first.Word - 1], shown.Words[word])) first.Word--;
            while (last.Word + 1 < shown.Words.Length && PageWords.SameLine(shown.Words[last.Word + 1], shown.Words[word])) last.Word++;
        }
        (anchor, head) = (first, last);
        // A click on its own chooses nothing until it is dragged, as in any text.
        chosen = clicks >= 2;
        Raise();
    }

    private void Extend(int page, int word)
    {
        var to = (page, word);
        if (!chosen && !wholeWords && to == first) { chosen = true; Raise(); return; }
        chosen = true;
        (anchor, head) = to.CompareTo(first) < 0 ? (last, to) : (first, to.CompareTo(last) > 0 ? to : last);
        pages.InvalidateVisual();
        Raise();
    }

    private void MoveOnPage(bool forward, bool byLine, bool selecting)
    {
        if (!chosen) (anchor, head, chosen) = ((openPage ?? 1, 0), (openPage ?? 1, 0), true);
        if (pages.Page(head.Page) is not { Words.Length: > 0 } shown) return;
        var word = shown.Words[head.Word];
        var next = head.Word + (forward ? 1 : -1);
        if (byLine)
        {
            while (next >= 0 && next < shown.Words.Length && PageWords.SameLine(shown.Words[next], word)) next += forward ? 1 : -1;
            if (next >= 0 && next < shown.Words.Length) next = PageWords.Nearest(shown.Words, word.X + word.Width / 2, shown.Words[next].Y + shown.Words[next].Height / 2) ?? next;
        }
        if (next >= 0 && next < shown.Words.Length) head = (head.Page, next);
        else if (pages.Page(head.Page + (forward ? 1 : -1)) is { Words.Length: > 0 } beside) head = (beside.Page, forward ? 0 : beside.Words.Length - 1);
        if (!selecting) anchor = head;
        first = last = anchor;
        pages.Reveal(head.Page, pages.Page(head.Page)!.Words[head.Word].Y, 0.4);
        pages.InvalidateVisual();
        Raise();
    }

    private IEnumerable<PageWord> Chosen(PagePicture page)
    {
        if (!chosen) return [];
        var (from, to) = Order(anchor, head);
        return page.Words.Where((_, index) => (page.Page, index).CompareTo(from) >= 0 && (page.Page, index).CompareTo(to) <= 0);
    }

    private void Tint(DrawingContext drawing, int number, Rect rect)
    {
        if (pages.Page(number) is not { } page) return;
        foreach (var bar in PageWords.Bars(Chosen(page))) drawing.DrawRectangle(Theme.Tint(Accent, 0.35), null, new(rect.X + bar.X * rect.Width - 1, rect.Y + bar.Y * rect.Height - 1, bar.Width * rect.Width + 2, bar.Height * rect.Height + 2));
    }

    internal override PassagePick? Pick(bool citing)
    {
        if (!drawn) return text.Pick(citing);
        var covered = pages.Pages.Select(page => (page.Page, Words: Chosen(page).ToArray())).Where(page => page.Words.Length > 0).ToArray();
        if (covered.Length == 0) return null;
        var words = string.Join(' ', covered.SelectMany(page => page.Words).Select(word => word.Text));
        return new(words, citing ? $"({Document.Name}, {PassageDocument.Numbered("page", covered.Select(page => page.Page))})" : null, false, null, null);
    }
}

/// <summary>A deck's slides with their words under them. The picture is of the slide the highlight is on.</summary>
internal sealed class SlidesBody : PassageBody
{
    private readonly TextBody text;
    private readonly Func<int, Task<byte[]>> picture;
    private readonly DockPanel view = new();
    private readonly Border slide = new() { Height = 270, CornerRadius = new(8), ClipToBounds = true, Margin = new(0, 0, 0, 12), Background = Theme.Hover };
    private int shown;
    private bool drawable = true;

    internal SlidesBody(PassageDocument document, Color accent, Func<int, Task<byte[]>> picture) : base(document, accent)
    {
        this.picture = picture;
        text = new(document, accent);
        text.Changed += () => { ShowSlide(); Raise(); };
        DockPanel.SetDock(slide, Dock.Top);
        view.Children.Add(slide);
        view.Children.Add(text.View);
    }

    internal override UIElement View => view;
    internal override bool IsOpening => text.IsOpening;
    internal override void Open() { text.Open(); ShowSlide(); }
    internal override void Move(bool forward, bool byLine, bool selecting) => text.Move(forward, byLine, selecting);
    internal override PassagePick? Pick(bool citing) => text.Pick(citing);

    private async void ShowSlide()
    {
        var at = text.Selection.Start;
        var number = (Document.Places.LastOrDefault(place => place.Kind == "slide" && place.Range.Start <= at) ?? Document.Places.FirstOrDefault(place => place.Kind == "slide"))?.Number;
        if (!drawable || number is not { } wanted || wanted == shown) return;
        shown = wanted;
        try
        {
            var bytes = await picture(wanted);
            if (shown == wanted) slide.Child = new Image { Source = PreviewPane.Bitmap(bytes), Stretch = Stretch.Uniform };
        }
        catch (Exception error) when (LassoApi.IsExpected(error) || error is NotSupportedException)
        {
            // Without PowerPoint there are no pictures, and the words have the whole window.
            if (slide.Child == null) { drawable = false; view.Children.Remove(slide); }
        }
    }
}

/// <summary>A video over its transcript. It waits at the words highlighted.</summary>
internal sealed class VideoBody : PassageBody
{
    private readonly TextBody text;
    private readonly DockPanel view = new();
    private readonly MediaElement? player;
    private readonly TextBlock button = Theme.Icon("\uE768", 30, Brushes.White);
    private bool playing;
    private double? cued;

    internal VideoBody(PassageDocument document, Color accent) : base(document, accent)
    {
        text = new(document, accent);
        text.Changed += () => { Cue(); Raise(); };
        if (document.LocalPath is { } path && File.Exists(path))
        {
            player = new() { LoadedBehavior = MediaState.Manual, UnloadedBehavior = MediaState.Close, ScrubbingEnabled = true, Stretch = Stretch.Uniform, Source = new Uri(path) };
            var stage = new Grid { Height = 250, Background = Brushes.Black, Cursor = Cursors.Hand, Margin = new(0, 0, 0, 12), Children = { player, button } };
            System.Windows.Automation.AutomationProperties.SetName(stage, "Play or pause");
            player.MediaOpened += (_, _) => { cued = null; Cue(); };
            player.MediaEnded += (_, _) => { playing = false; button.Visibility = Visibility.Visible; };
            player.MediaFailed += (_, _) => view.Children.Remove(stage);
            player.Loaded += (_, _) => { player.Play(); player.Pause(); };
            stage.MouseLeftButtonUp += (_, e) =>
            {
                e.Handled = true;
                playing = !playing;
                if (playing) player.Play(); else player.Pause();
                button.Visibility = playing ? Visibility.Collapsed : Visibility.Visible;
            };
            DockPanel.SetDock(stage, Dock.Top);
            view.Children.Add(stage);
        }
        view.Children.Add(text.View);
    }

    internal override UIElement View => view;
    internal override bool IsOpening => text.IsOpening;
    internal override void Open() { text.Open(); Cue(); }
    internal override void Move(bool forward, bool byLine, bool selecting) => text.Move(forward, byLine, selecting);
    internal override PassagePick? Pick(bool citing) => text.Pick(citing);
    internal override void Stop() { player?.Stop(); player?.Close(); }

    private void Cue()
    {
        if (player == null || playing || Document.Time(text.Selection) is not { } time || time == cued) return;
        cued = time;
        player.Position = TimeSpan.FromSeconds(time);
    }
}
