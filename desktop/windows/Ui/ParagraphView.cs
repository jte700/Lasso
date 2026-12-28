using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using Lasso.Windows.Core;

namespace Lasso.Windows.Ui;

/// <summary>A stretch of a paragraph that looks different from the rest of it.</summary>
internal sealed record TextLook(TextRange Range, double? Size = null, FontWeight? Weight = null, FontStyle? Style = null, FontFamily? Font = null, Brush? Ink = null);

internal sealed record Paragraph(string Text, double Size = 13.5, FontFamily? Font = null, FontWeight? Weight = null, Brush? Ink = null, double After = 3, double Indent = 0, Brush? Back = null)
{
    public IReadOnlyList<TextLook> Looks { get; init; } = [];
}

/// <summary>
/// Text of any length, drawn only where it is in view, that can be highlighted without its window
/// taking the keyboard. The passage picker selects words of it, and the share composer covers its blocks.
/// </summary>
internal sealed class ParagraphView : FrameworkElement
{
    private const int KeptShapes = 1500;
    private readonly bool? shade = LoopLook.Forced;
    private readonly Dictionary<int, FormattedText> shapes = [];
    private Paragraph[] paragraphs = [];
    private int[] starts = [];
    private double[] tops = [0];
    private double laidOut;
    private int anchor, head;
    private int? pressed;

    internal ScrollViewer Scroll { get; }
    internal string Text { get; private set; } = "";
    internal Color Accent { get; set; } = Colors.SeaGreen;
    internal Thickness Inset { get; set; } = new(14, 12, 14, 12);
    /// <summary>Text can be highlighted. Otherwise a drag is over whole blocks.</summary>
    internal bool Selectable { get; set; } = true;
    internal Func<int, (Brush Fill, bool Hides)?>? Cover { get; set; }
    /// <summary>What stands left of a block, such as a line's number.</summary>
    internal Func<int, string>? Margins { get; set; }
    internal event Action? SelectionChanged;
    /// <summary>A drag over blocks, and whether it has just begun.</summary>
    internal event Action<int, bool>? BlockDragged;
    internal event Action? DragEnded;
    internal TextRange Selection => new(Math.Min(anchor, head), Math.Max(anchor, head));

    internal ParagraphView()
    {
        Scroll = new ScrollViewer { Content = this, VerticalScrollBarVisibility = ScrollBarVisibility.Auto, HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled, Focusable = false };
        Scroll.ScrollChanged += (_, _) => InvalidateVisual();
        HorizontalAlignment = HorizontalAlignment.Stretch;
        VerticalAlignment = VerticalAlignment.Top;
        Cursor = Cursors.IBeam;
    }

    internal void Show(IReadOnlyList<Paragraph> shown)
    {
        paragraphs = [.. shown];
        starts = new int[paragraphs.Length];
        for (int i = 0, at = 0; i < paragraphs.Length; at += paragraphs[i].Text.Length + 1, i++) starts[i] = at;
        Text = string.Join('\n', paragraphs.Select(paragraph => paragraph.Text));
        anchor = head = 0;
        laidOut = 0;
        shapes.Clear();
        InvalidateMeasure();
        InvalidateVisual();
    }

    internal void Redraw() { shapes.Clear(); InvalidateVisual(); }

    private FormattedText Shape(int index)
    {
        if (shapes.TryGetValue(index, out var known)) return known;
        if (shapes.Count >= KeptShapes) shapes.Clear();
        var paragraph = paragraphs[index];
        var shape = new FormattedText(paragraph.Text.Length == 0 ? " " : paragraph.Text, CultureInfo.CurrentUICulture, FlowDirection.LeftToRight,
            new Typeface(paragraph.Font ?? Theme.Font, FontStyles.Normal, paragraph.Weight ?? FontWeights.Normal, FontStretches.Normal), paragraph.Size, paragraph.Ink ?? Theme.Label, VisualTreeHelper.GetDpi(this).PixelsPerDip)
        { MaxTextWidth = Math.Max(20, laidOut - Inset.Left - Inset.Right - paragraph.Indent) };
        foreach (var look in paragraph.Looks)
        {
            int start = Math.Clamp(look.Range.Start, 0, paragraph.Text.Length), length = Math.Clamp(look.Range.End, start, paragraph.Text.Length) - start;
            if (length == 0) continue;
            if (look.Size is { } size) shape.SetFontSize(size, start, length);
            if (look.Weight is { } weight) shape.SetFontWeight(weight, start, length);
            if (look.Style is { } style) shape.SetFontStyle(style, start, length);
            if (look.Font is { } font) shape.SetFontFamily(font, start, length);
            if (look.Ink is { } ink) shape.SetForegroundBrush(ink, start, length);
        }
        return shapes[index] = shape;
    }

    protected override Size MeasureOverride(Size available)
    {
        using var held = LoopLook.As(shade);
        var width = double.IsFinite(available.Width) ? available.Width : 600;
        if (Math.Abs(width - laidOut) > 0.5 && width > 0)
        {
            laidOut = width;
            shapes.Clear();
            tops = new double[paragraphs.Length + 1];
            tops[0] = Inset.Top;
            for (var i = 0; i < paragraphs.Length; i++) tops[i + 1] = tops[i] + Shape(i).Height + paragraphs[i].After;
        }
        return new(width, tops[^1] + Inset.Bottom);
    }

    private int At(double y) => Math.Clamp(Array.BinarySearch(tops, y) is var found && found >= 0 ? found : ~found - 1, 0, Math.Max(0, paragraphs.Length - 1));

    protected override void OnRender(DrawingContext drawing)
    {
        using var held = LoopLook.As(shade);
        double top = Scroll.VerticalOffset, height = Math.Max(1, Scroll.ViewportHeight);
        drawing.DrawRectangle(Brushes.Transparent, null, new(0, top, ActualWidth, height));
        if (paragraphs.Length == 0 || laidOut == 0) return;
        var selection = Selection;
        Brush wash = Theme.Tint(Accent, 0.35);
        for (var i = At(top); i < paragraphs.Length && tops[i] < top + height; i++)
        {
            var paragraph = paragraphs[i];
            var origin = new Point(Inset.Left + paragraph.Indent, tops[i]);
            var box = new Rect(Inset.Left - 5, tops[i] - 1, Math.Max(1, laidOut - Inset.Left - Inset.Right + 10), tops[i + 1] - tops[i] - paragraph.After + 2);
            if (paragraph.Back != null) drawing.DrawRectangle(paragraph.Back, null, box);
            var cover = Cover?.Invoke(i);
            if (cover is { } covered) drawing.DrawRoundedRectangle(covered.Fill, null, box, 3, 3);
            if (cover is { Hides: true }) continue;
            var shape = Shape(i);
            if (Margins != null)
            {
                var beside = new FormattedText(Margins(i), CultureInfo.InvariantCulture, FlowDirection.LeftToRight, new Typeface(paragraph.Font ?? Theme.Font, FontStyles.Normal, FontWeights.Normal, FontStretches.Normal), paragraph.Size - 1, Theme.Tertiary, VisualTreeHelper.GetDpi(this).PixelsPerDip);
                drawing.DrawText(beside, new(Math.Max(2, Inset.Left - 16 - beside.Width), tops[i] + 0.5));
            }
            int start = Math.Max(0, selection.Start - starts[i]), end = Math.Min(paragraph.Text.Length, selection.End - starts[i]);
            if (Selectable && end > start && shape.BuildHighlightGeometry(origin, start, end - start) is { } marked) drawing.DrawGeometry(wash, null, marked);
            drawing.DrawText(shape, origin);
        }
    }

    // MARK: Pointing at text

    private Rect? UnitBounds(int index, int unit)
    {
        // Spaces a line ends on have no place of their own, so the character before them answers.
        for (; unit >= 0; unit--) if (Shape(index).BuildHighlightGeometry(new(), unit, 1) is { Bounds: { IsEmpty: false } bounds }) return bounds;
        return null;
    }

    private int OffsetAt(Point point)
    {
        if (paragraphs.Length == 0) return 0;
        var index = At(point.Y);
        var paragraph = paragraphs[index];
        double x = point.X - Inset.Left - paragraph.Indent, y = Math.Max(0, point.Y - tops[index]);
        int low = 0, high = paragraph.Text.Length;
        while (low < high)
        {
            var middle = (low + high) / 2;
            var passed = UnitBounds(index, middle) is { } box && (box.Bottom <= y || box.Top <= y && box.Left + box.Width / 2 <= x);
            if (passed) low = middle + 1; else high = middle;
        }
        return starts[index] + low;
    }

    private int ParagraphOf(int offset) => Math.Clamp(Array.BinarySearch(starts, offset) is var found && found >= 0 ? found : ~found - 1, 0, Math.Max(0, paragraphs.Length - 1));

    private Rect PlaceOf(int offset)
    {
        if (paragraphs.Length == 0) return new();
        var index = ParagraphOf(offset);
        var unit = offset - starts[index];
        var box = UnitBounds(index, Math.Min(unit, paragraphs[index].Text.Length - 1)) ?? new Rect(0, 0, 0, Shape(index).Height);
        var left = unit >= paragraphs[index].Text.Length ? box.Right : box.Left;
        return new(Inset.Left + paragraphs[index].Indent + left, tops[index] + box.Top, 1, Math.Max(1, box.Height));
    }

    internal void Select(TextRange range, bool reveal = true)
    {
        (anchor, head) = (Math.Clamp(range.Start, 0, Text.Length), Math.Clamp(range.End, 0, Text.Length));
        Changed();
        if (!reveal) return;
        Scroll.UpdateLayout();
        Scroll.ScrollToVerticalOffset(Math.Max(0, PlaceOf(anchor).Top - Scroll.ViewportHeight / 2));
    }

    private void Changed() { InvalidateVisual(); SelectionChanged?.Invoke(); }

    internal void Move(bool forward, bool byLine, bool extending)
    {
        if (Text.Length == 0) return;
        if (byLine)
        {
            var place = PlaceOf(head);
            head = OffsetAt(new(place.Left, forward ? place.Bottom + 4 : Math.Max(0, place.Top - 4)));
        }
        else head = forward ? WordSteps.Next(Text, head) : WordSteps.Previous(Text, head);
        if (!extending) anchor = head;
        Changed();
        var shown = PlaceOf(head);
        if (shown.Top < Scroll.VerticalOffset) Scroll.ScrollToVerticalOffset(shown.Top - 8);
        else if (shown.Bottom > Scroll.VerticalOffset + Scroll.ViewportHeight) Scroll.ScrollToVerticalOffset(shown.Bottom - Scroll.ViewportHeight + 8);
    }

    private TextRange granule;

    protected override void OnMouseLeftButtonDown(MouseButtonEventArgs e)
    {
        if (paragraphs.Length == 0 || !Selectable && BlockDragged == null) return;
        e.Handled = true;
        var point = e.GetPosition(this);
        CaptureMouse();
        if (!Selectable) { pressed = At(point.Y); BlockDragged!(pressed.Value, true); return; }
        var at = OffsetAt(point);
        pressed = at;
        var index = ParagraphOf(at);
        granule = e.ClickCount >= 3 ? new(starts[index], starts[index] + paragraphs[index].Text.Length) : e.ClickCount == 2 ? WordSteps.Around(Text, at) : new(at, at);
        if (e.ClickCount == 1 && Keyboard.Modifiers.HasFlag(ModifierKeys.Shift) && !Selection.IsEmpty) { granule = new(at < Selection.Start ? Selection.End : Selection.Start, at < Selection.Start ? Selection.End : Selection.Start); Extend(at); return; }
        (anchor, head) = (granule.Start, granule.End);
        Changed();
    }

    private void Extend(int to) { (anchor, head) = to < granule.Start ? (granule.End, to) : (granule.Start, Math.Max(to, granule.End)); Changed(); }

    protected override void OnMouseMove(MouseEventArgs e)
    {
        if (pressed == null || !IsMouseCaptured) return;
        var view = e.GetPosition(Scroll);
        if (view.Y > Scroll.ViewportHeight) Scroll.LineDown(); else if (view.Y < 0) Scroll.LineUp();
        var point = e.GetPosition(this);
        if (Selectable) Extend(OffsetAt(point)); else BlockDragged?.Invoke(At(point.Y), false);
    }

    protected override void OnMouseLeftButtonUp(MouseButtonEventArgs e) { if (pressed == null) return; e.Handled = true; ReleaseMouseCapture(); }
    protected override void OnLostMouseCapture(MouseEventArgs e) { if (pressed == null) return; pressed = null; DragEnded?.Invoke(); }
}
