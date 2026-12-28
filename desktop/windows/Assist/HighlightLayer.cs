using System;
using System.Collections.Generic;
using System.Linq;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using Lasso.Windows.Core;
using Lasso.Windows.Ui;

namespace Lasso.Windows.Assist;

/// <summary>A linked phrase as it stands on screen, in screen pixels.</summary>
internal sealed record LinkedPhrase(Reference Reference, TextRange Range, Rect[] Lines);
/// <summary>Text an AI wrote, bracketed where it begins and ends.</summary>
internal sealed record MarkedText(string Id, MarkInfo Info, Rect[] Lines, BracketRoom Before, BracketRoom After);

/// <summary>
/// The tints over linked phrases and the brackets around AI text, drawn over the app being typed in.
/// The mouse goes through it, so the app under it is never in the way of itself.
/// </summary>
internal sealed class HighlightLayer : FloatingPanel
{
    private sealed class Canvas(HighlightLayer layer) : FrameworkElement
    {
        protected override void OnRender(DrawingContext drawing)
        {
            drawing.PushTransform(new ScaleTransform(1 / layer.scale, 1 / layer.scale));
            drawing.PushTransform(new TranslateTransform(-layer.origin.X, -layer.origin.Y));
            foreach (var mark in layer.Marks) layer.Draw(drawing, mark);
            foreach (var phrase in layer.Phrases)
            {
                var color = HostSettings.Current.ColorOf(phrase.Reference.ProjectId).Wpf();
                var hovered = phrase.Reference.Id == layer.hovered;
                foreach (var line in phrase.Lines)
                {
                    drawing.DrawRoundedRectangle(Theme.Tint(color, hovered ? 0.30 : 0.18), null, Rect.Inflate(line, layer.scale, 0), 3 * layer.scale, 3 * layer.scale);
                    drawing.DrawRectangle(Theme.Tint(color, hovered ? 1 : 0.75), null, new(line.Left, line.Bottom - 1.5 * layer.scale, line.Width, 1.5 * layer.scale));
                }
            }
        }
    }

    private readonly Canvas canvas;
    private Point origin;
    private double scale = 1;
    private string? hovered;
    internal IReadOnlyList<LinkedPhrase> Phrases { get; private set; } = [];
    internal IReadOnlyList<MarkedText> Marks { get; private set; } = [];

    internal HighlightLayer() : base(clickThrough: true) => Content = canvas = new(this);

    internal void Show(IReadOnlyList<LinkedPhrase> phrases, IReadOnlyList<MarkedText> marks)
    {
        var rects = phrases.SelectMany(phrase => phrase.Lines).Concat(marks.SelectMany(mark => mark.Lines)).ToArray();
        if (rects.Length == 0) { Clear(); return; }
        (Phrases, Marks) = (phrases, marks);
        var bounds = rects.Aggregate(Rect.Union);
        scale = ScaleAt(bounds);
        bounds.Inflate(9 * scale, 5 * scale);
        origin = new(Math.Floor(bounds.Left), Math.Floor(bounds.Top));
        PlaceAt(origin.X, origin.Y, new(bounds.Width + 1, bounds.Height + 1));
        canvas.InvalidateVisual();
        if (!IsVisible) Show();
        // Lasso's own card and menus stay above the tints.
        AssistNative.SetWindowPos(Handle, new IntPtr(-1), 0, 0, 0, 0, 0x0013);
    }

    internal void Clear() { Phrases = []; Marks = []; hovered = null; if (IsVisible) Hide(); }

    internal LinkedPhrase? PhraseAt(Point point) => Phrases.FirstOrDefault(phrase => phrase.Lines.Any(line => Rect.Inflate(line, 2, 1).Contains(point)));
    internal MarkedText? MarkAt(Point point) => Marks.FirstOrDefault(mark => mark.Lines.Any(line => Rect.Inflate(line, 6 * scale, 1).Contains(point)));
    /// <summary>How many linked sources stand inside marked text.</summary>
    internal int LinksInside(MarkedText mark) => Phrases.Count(phrase => mark.Lines.Any(line => line.Contains(new Point(phrase.Lines[0].Left + phrase.Lines[0].Width / 2, phrase.Lines[0].Top + phrase.Lines[0].Height / 2))));

    internal bool Hover(string? id) { if (hovered == id) return false; hovered = id; canvas.InvalidateVisual(); return true; }

    private void Draw(DrawingContext drawing, MarkedText mark)
    {
        var color = mark.Info.Style.Color.Wpf();
        var over = mark.Id == hovered;
        if (over) foreach (var line in mark.Lines) drawing.DrawRoundedRectangle(Theme.Tint(color, 0.09), null, line, 2, 2);
        var pen = new Pen(Theme.Tint(color, over ? 1 : 0.85), 1.4 * scale);
        void Bracket(Rect line, double x, int toward, BracketRoom room)
        {
            double inset = Math.Min(1.5 * scale, line.Height * 0.08), top = line.Top + inset, bottom = line.Bottom - inset, reach = x + 3.2 * scale * toward;
            drawing.DrawLine(pen, new(reach, top), new(x - 0.7 * scale * toward, top));
            drawing.DrawLine(pen, new(reach, bottom), new(x - 0.7 * scale * toward, bottom));
            // Where a letter stands right beside, only the arms are drawn, so none is crossed out.
            if (room != BracketRoom.None) drawing.DrawLine(pen, new(x, top), new(x, bottom));
        }
        Rect first = mark.Lines[0], last = mark.Lines[^1];
        Bracket(first, first.Left - Brackets.Gap(mark.Before, first.Height / scale) * scale, 1, mark.Before);
        Bracket(last, last.Right + Brackets.Gap(mark.After, last.Height / scale) * scale, -1, mark.After);
    }
}

/// <summary>What is recorded about marked text, beside it while the pointer rests there. Mirrors AIProvenanceCard.</summary>
internal sealed class ProvenanceCard() : Popover(12, clickThrough: true)
{
    internal string? ShownId { get; private set; }

    internal void Show(MarkedText mark, int linked)
    {
        ShownId = mark.Id;
        Present(View(mark.Info, linked), Rect.Union(mark.Lines[0], mark.Lines[^1]));
    }

    internal override void Dismiss() { ShownId = null; base.Dismiss(); }

    internal static FrameworkElement Badge(AgentStyle style, double size = 27) => new Border
    {
        Width = size, Height = size, CornerRadius = new(size / 4), Background = Theme.Solid(style.Color.Wpf()),
        Child = new TextBlock { Text = style.Name.Length == 0 ? "" : style.Name[..1].ToUpperInvariant(), Foreground = Brushes.White, FontWeight = FontWeights.Bold, FontSize = size / 2, FontFamily = Theme.Font,
            HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center },
    };

    private static UIElement Row(string? glyph, string text, Brush ink)
    {
        var row = new DockPanel { Margin = new(0, 7, 0, 0) };
        var icon = Theme.Icon(glyph ?? "\uE915", glyph == null ? 6 : 11, ink);
        icon.Width = 14;
        icon.Margin = new(0, 1, 7, 0);
        icon.VerticalAlignment = VerticalAlignment.Top;
        if (glyph == null) icon.Margin = new(0, 5, 7, 0);
        DockPanel.SetDock(icon, Dock.Left);
        row.Children.Add(icon);
        row.Children.Add(Theme.Text(text, 11.5, Theme.Secondary, wrap: true));
        return row;
    }

    internal static FrameworkElement View(MarkInfo info, int linked)
    {
        var accent = Theme.Solid(info.Style.Color.Wpf());
        var stack = new StackPanel { Width = 300, Margin = new(13, 11, 13, 12) };
        var header = new DockPanel();
        FrameworkElement badge = info.Unrecorded == null ? Badge(info.Style) : Theme.Icon(info.Unrecorded.Kind switch { "unverified" => "\uE9CE", "pastedAtOnce" => "\uE77F", _ => "\uE71B" }, 20, accent);
        badge.Margin = new(0, 0, 9, 0);
        DockPanel.SetDock(badge, Dock.Left);
        header.Children.Add(badge);
        if (info.At is { } at)
        {
            var when = Theme.Text(MarkInfo.When(at, DateTimeOffset.Now), 11, Theme.Secondary);
            when.Margin = new(8, 2, 0, 0);
            DockPanel.SetDock(when, Dock.Right);
            header.Children.Add(when);
        }
        var titles = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
        titles.Children.Add(Theme.Text(info.Unrecorded?.Headline ?? info.Headline, 13.5, info.Unrecorded == null ? accent : Theme.Label, FontWeights.SemiBold));
        if (info.Unrecorded == null && info.Detail is { } detail) titles.Children.Add(Theme.Text(detail, 11, Theme.Secondary));
        header.Children.Add(titles);
        stack.Children.Add(header);
        if (info.Unrecorded is { } unrecorded)
        {
            var facts = unrecorded.Facts;
            for (var i = 0; i < facts.Length; i++)
            {
                if (i == facts.Length - 1) stack.Children.Add(Theme.Divider(new(0, 9, 0, 1)));
                stack.Children.Add(Row(i == facts.Length - 1 ? "\uED1A" : null, facts[i], accent));
            }
            return stack;
        }
        if (info.Prompt is { } prompt)
        {
            var asked = new StackPanel();
            asked.Children.Add(Theme.Text(info.AskedBy == null ? "Asked" : $"Asked by {(info.AskedBy == "You" ? "you" : info.AskedBy)}", 11, Theme.Secondary, FontWeights.SemiBold));
            var said = Theme.Text($"“{(prompt.Length > 220 ? prompt[..220] + "…" : prompt)}”", 12, wrap: true);
            said.MaxHeight = 52;
            said.TextTrimming = TextTrimming.CharacterEllipsis;
            asked.Children.Add(said);
            stack.Children.Add(new Border { Child = asked, Background = Theme.Tint(info.Style.Color.Wpf(), 0.13), CornerRadius = new(8), Padding = new(9, 7, 9, 8), Margin = new(0, 9, 0, 0) });
        }
        if (info.Edited)
        {
            var bar = new Grid { Height = 5, Margin = new(0, 9, 0, 0) };
            bar.ColumnDefinitions.Add(new() { Width = new(Math.Max(0.001, info.KeptShare), GridUnitType.Star) });
            bar.ColumnDefinitions.Add(new() { Width = new(Math.Max(0.001, 1 - info.KeptShare), GridUnitType.Star) });
            var kept = new Border { Background = accent, CornerRadius = new(2.5), Margin = new(0, 0, 1, 0) };
            var edited = new Border { Background = Theme.Solid(AgentStyle.Person.Wpf()), CornerRadius = new(2.5), Margin = new(1, 0, 0, 0) };
            Grid.SetColumn(edited, 1);
            bar.Children.Add(kept);
            bar.Children.Add(edited);
            stack.Children.Add(Row(null, info.KeptWords, accent));
            stack.Children.Add(Row(null, info.EditedWords, Theme.Solid(AgentStyle.Person.Wpf())));
            stack.Children.Add(bar);
        }
        else stack.Children.Add(Row("\uE8FB", info.KeptWords, Theme.Secondary));
        stack.Children.Add(Theme.Divider(new(0, 9, 0, 1)));
        stack.Children.Add(Row("\uE9D5", info.Evidence, accent));
        if (info.RecordedElsewhereBy is { } by) stack.Children.Add(Row("\uE8D4", $"Carried in the document, signed by {by}’s Lasso.", Theme.Secondary));
        if (linked > 0) stack.Children.Add(Row("\uE71B", $"{linked} linked source{(linked == 1 ? "" : "s")} inside. Click a link to open it.", Theme.Secondary));
        return stack;
    }
}

/// <summary>What can be done with a linked phrase, opened by clicking it. Mirrors ReferenceMenu.swift.</summary>
internal sealed class ReferenceMenu() : Popover(12)
{
    private LinkedPhrase? phrase;
    private Rect anchor;
    internal event Action<LinkedPhrase, Rect>? Inspect;
    internal event Action<LinkedPhrase, ReferenceAlternative>? Change;
    internal string? ShownId => IsOpen ? phrase?.Reference.Id : null;

    internal void Open(LinkedPhrase clicked, Rect line)
    {
        (phrase, anchor) = (clicked, line);
        var reference = clicked.Reference;
        var stack = Page();
        var place = reference.Location.Length > 0 ? $"{System.IO.Path.GetFileName(reference.Path)} · {reference.Location}" : System.IO.Path.GetFileName(reference.Path);
        stack.Children.Add(Row(FileIcons.View(reference.Path, 24), "Inspect Source", place, reference.Path, null, () => { Dismiss(); Inspect?.Invoke(clicked, line); }));
        var others = reference.OtherAlternatives;
        var change = Row(Theme.Icon("\uE8AB", 17), "Change Source", reference.ChangeCaption, null, others > 0 ? "\uE76C" : null, () => { if (others > 0) Alternatives(); });
        change.IsEnabled = others > 0;
        change.Opacity = others > 0 ? 1 : 0.5;
        stack.Children.Add(change);
        Present(stack, anchor);
    }

    private void Alternatives()
    {
        if (phrase is not { Reference.Alternatives: { } alternatives } shown) return;
        var stack = Page();
        var back = new StackPanel { Orientation = Orientation.Horizontal, Margin = new(8, 6, 8, 6) };
        back.Children.Add(Theme.Icon("\uE76B", 11, Theme.Secondary));
        var title = Theme.Text("Change Source", 12, Theme.Secondary, FontWeights.SemiBold);
        title.Margin = new(8, 0, 0, 0);
        back.Children.Add(title);
        stack.Children.Add(Theme.Clickable(back, () => Open(shown, anchor), "Back"));
        var current = shown.Reference.CurrentAlternative();
        var list = new StackPanel();
        for (var i = 0; i < alternatives.Length; i++)
        {
            var (source, index) = (alternatives[i], i);
            var place = source.Location.Length > 0 ? $"{System.IO.Path.GetFileName(source.Path)} · {source.Location}" : System.IO.Path.GetFileName(source.Path);
            list.Children.Add(Row(FileIcons.View(source.Path, 24), source.Text, place, source.Path, index == current ? "\uE73E" : null, () => { Dismiss(); if (index != current) Change?.Invoke(shown, source); }));
        }
        stack.Children.Add(new ScrollViewer { Content = list, MaxHeight = 50 * 6, VerticalScrollBarVisibility = ScrollBarVisibility.Auto, Focusable = false });
        Present(stack, anchor);
    }

    private static StackPanel Page() => new() { Width = 300, Margin = new(6) };

    private static Border Row(FrameworkElement icon, string title, string caption, string? path, string? trailing, Action action)
    {
        var row = new DockPanel { Height = 50, Margin = new(8, 0, 10, 0) };
        icon.Width = 26;
        icon.Margin = new(0, 0, 10, 0);
        DockPanel.SetDock(icon, Dock.Left);
        row.Children.Add(icon);
        if (trailing != null) { var end = Theme.Icon(trailing, 12, Theme.Secondary); DockPanel.SetDock(end, Dock.Right); row.Children.Add(end); }
        var words = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
        words.Children.Add(Theme.Text(title.ReplaceLineEndings(" "), 13, weight: FontWeights.Medium));
        words.Children.Add(Theme.Text(caption, 11, Theme.Secondary));
        row.Children.Add(words);
        var area = Theme.Clickable(row, action, title);
        area.ToolTip = path ?? caption;
        return area;
    }
}
