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

/// <summary>
/// A sheet's cells with their column letters and row numbers, drawn only where they are in view so a
/// sheet of any size scrolls smoothly. The sheet picker, the share composer and The Loop all show it.
/// </summary>
internal sealed class CellGrid : FrameworkElement
{
    private const double RowHeight = 22, SideWidth = 46, Padding = 6, MinWidthOf = 56, MaxWidthOf = 240;
    private const int SizingRows = 300;
    private readonly bool? shade = LoopLook.Forced;
    private readonly Dictionary<(string, bool), FormattedText> drawn = [];
    private double[] starts = [0];
    private (int Row, int Column, bool Letters, bool Numbers)? press;

    internal SheetDocument? Document { get; private set; }
    internal Color Accent { get; set; } = Colors.SeaGreen;
    /// <summary>Blocks of cells drawn over the sheet, numbered when there are several.</summary>
    internal IReadOnlyList<SheetRange> Highlights { get; private set; } = [];
    /// <summary>How a cell is covered: its fill, and whether its words are hidden under it.</summary>
    internal Func<int, int, (Brush Fill, bool Hides)?>? Cover { get; set; }
    /// <summary>A drag's block of cells, and whether it has just begun.</summary>
    internal event Action<SheetRange, bool>? Dragged;
    internal event Action? DragEnded;
    internal ScrollViewer Scroll { get; }

    internal CellGrid()
    {
        HorizontalAlignment = HorizontalAlignment.Left;
        VerticalAlignment = VerticalAlignment.Top;
        Scroll = new ScrollViewer { Content = this, HorizontalScrollBarVisibility = ScrollBarVisibility.Auto, VerticalScrollBarVisibility = ScrollBarVisibility.Auto, Focusable = false };
        Scroll.ScrollChanged += (_, _) => InvalidateVisual();
        System.Windows.Automation.AutomationProperties.SetName(this, "Sheet cells");
    }

    internal void Show(SheetDocument document)
    {
        Document = document;
        drawn.Clear();
        var sized = document.Rows.SkipWhile(row => row.Number < document.HeaderRow).Take(SizingRows).ToArray();
        var widths = Enumerable.Range(0, document.Columns.Length).Select(column =>
        {
            var texts = sized.Select(row => column < row.Cells.Length ? row.Cells[column] : "").Where(text => text.Length > 0).ToArray();
            var numbers = texts.Where(SheetDocument.IsNumber).Select(text => Measure(text, false).Width).DefaultIfEmpty().Max();
            var words = texts.Where(text => !SheetDocument.IsNumber(text)).Select(text => Measure(text, false).Width).DefaultIfEmpty().Max();
            var heading = document.HeaderRow is { } header ? Measure(document.Cell(header, column), true).Width : 0;
            return Math.Clamp(Math.Ceiling(Math.Max(numbers, Math.Max(words, heading))) + Padding * 2 + 2, MinWidthOf, MaxWidthOf);
        }).ToArray();
        starts = new double[widths.Length + 1];
        starts[0] = SideWidth;
        for (var i = 0; i < widths.Length; i++) starts[i + 1] = starts[i] + widths[i];
        Width = starts[^1];
        Height = RowHeight * (document.Rows.Length + 1);
        Highlights = [];
        InvalidateVisual();
    }

    internal void Highlight(IReadOnlyList<SheetRange> ranges) { Highlights = ranges; InvalidateVisual(); }

    /// <summary>Scrolls a block into view, or to the middle when it is first shown.</summary>
    internal void Reveal(SheetRange range, bool centered = false)
    {
        if (RectOf(range) is not { } rect) return;
        Scroll.UpdateLayout();
        double x = Scroll.HorizontalOffset, y = Scroll.VerticalOffset, width = Scroll.ViewportWidth, height = Scroll.ViewportHeight;
        if (centered)
        {
            x = rect.Right <= width ? 0 : rect.Left - SideWidth - 8;
            y = rect.Top + rect.Height / 2 - height / 2;
        }
        else
        {
            if (rect.Left < x + SideWidth) x = rect.Left - SideWidth; else if (rect.Right > x + width) x = rect.Right - width;
            if (rect.Top < y + RowHeight) y = rect.Top - RowHeight; else if (rect.Bottom > y + height) y = rect.Bottom - height;
        }
        Scroll.ScrollToHorizontalOffset(Math.Max(0, x));
        Scroll.ScrollToVerticalOffset(Math.Max(0, y));
    }

    private Rect? RectOf(SheetRange range)
    {
        if (Document == null || starts.Length < 2) return null;
        int first = Array.FindIndex(Document.Rows, row => row.Number >= range.Top), last = Array.FindLastIndex(Document.Rows, row => row.Number <= range.Bottom);
        if (first < 0 || last < first || range.Left >= starts.Length - 1) return null;
        var right = Math.Min(range.Right, starts.Length - 2);
        return new(starts[range.Left], RowHeight * (first + 1), starts[right + 1] - starts[range.Left], RowHeight * (last - first + 1));
    }

    private FormattedText Measure(string text, bool bold)
    {
        if (text.Length > 400) text = text[..400];
        var line = text.ReplaceLineEndings(" ");
        if (drawn.TryGetValue((line, bold), out var known)) return known;
        if (drawn.Count > 6000) drawn.Clear();
        return drawn[(line, bold)] = new(line, CultureInfo.CurrentUICulture, FlowDirection.LeftToRight,
            new Typeface(Theme.Font, FontStyles.Normal, bold ? FontWeights.SemiBold : FontWeights.Normal, FontStretches.Normal), 12, Theme.Label, VisualTreeHelper.GetDpi(this).PixelsPerDip);
    }

    private void Write(DrawingContext drawing, string text, Rect box, bool bold, bool right, Brush brush)
    {
        var words = Measure(text, bold);
        words.SetForegroundBrush(brush);
        words.MaxTextWidth = Math.Max(1, box.Width - Padding * 2);
        words.MaxLineCount = 1;
        words.Trimming = TextTrimming.CharacterEllipsis;
        words.TextAlignment = right ? TextAlignment.Right : TextAlignment.Left;
        drawing.DrawText(words, new(box.X + Padding, box.Y + (box.Height - words.Height) / 2));
        words.MaxTextWidth = 0;
        words.TextAlignment = TextAlignment.Left;
    }

    protected override void OnRender(DrawingContext drawing)
    {
        using var held = LoopLook.As(shade);
        double left = Scroll.HorizontalOffset, top = Scroll.VerticalOffset;
        double width = Math.Max(Scroll.ViewportWidth, 1), height = Math.Max(Scroll.ViewportHeight, 1);
        drawing.DrawRectangle(Theme.Sunken, null, new(left, top, width, height));
        if (Document is not { Rows.Length: > 0 } document || starts.Length < 2) return;
        int first = Math.Clamp((int)(top / RowHeight), 0, document.Rows.Length - 1), last = Math.Min(document.Rows.Length - 1, (int)((top + height) / RowHeight));
        int from = Math.Max(0, Array.FindIndex(starts, 1, start => start > left + SideWidth) - 1), to = starts.Length - 2;
        while (to > from && starts[to] > left + width) to--;
        var line = new Pen(Theme.Line, 1);
        line.Freeze();
        for (var index = first; index <= last; index++)
        {
            var (number, cells) = document.Rows[index];
            var y = RowHeight * (index + 1);
            var heading = number == document.HeaderRow;
            string Text(int column) => column < cells.Length ? cells[column] : "";
            // Words run on over the empty cells beside them, so a row is drawn from the text that reaches it.
            var begin = from;
            while (begin > 0 && Text(begin).Length == 0) begin--;
            for (var column = begin; column <= to; column++)
            {
                var text = Text(column);
                var cover = Cover?.Invoke(number, column);
                var end = column;
                var isNumber = text.Length > 0 && SheetDocument.IsNumber(text);
                if (text.Length > 0 && !isNumber && cover == null) while (end < to && Text(end + 1).Length == 0 && Cover?.Invoke(number, end + 1) == null) end++;
                var box = new Rect(starts[column], y, starts[column + 1] - starts[column], RowHeight);
                if (cover is { } covered) drawing.DrawRectangle(covered.Fill, null, box);
                if (text.Length > 0 && cover is not { Hides: true })
                    Write(drawing, text, new(starts[column], y, starts[end + 1] - starts[column], RowHeight), heading, !heading && isNumber, Theme.Label);
                drawing.DrawLine(line, box.TopRight, box.BottomRight);
            }
            drawing.DrawLine(line, new(left, y + RowHeight), new(Math.Min(left + width, starts[^1]), y + RowHeight));
        }
        var outline = new Pen(Theme.Solid(Accent), 1.5);
        for (var order = 0; order < Highlights.Count; order++)
        {
            if (RectOf(Highlights[order]) is not { } rect) continue;
            drawing.DrawRectangle(Theme.Tint(Accent, 0.22), outline, new(rect.X + 0.75, rect.Y + 0.75, Math.Max(1, rect.Width - 1.5), Math.Max(1, rect.Height - 1.5)));
            if (Highlights.Count < 2) continue;
            drawing.DrawEllipse(Theme.Solid(Accent), null, rect.TopLeft, 7.5, 7.5);
            var badge = new FormattedText($"{order + 1}", CultureInfo.CurrentUICulture, FlowDirection.LeftToRight, new Typeface(Theme.Font, FontStyles.Normal, FontWeights.Bold, FontStretches.Normal), 9, Brushes.White, 1);
            drawing.DrawText(badge, new(rect.X - badge.Width / 2, rect.Y - badge.Height / 2));
        }
        // The letters and numbers stay in view while the cells scroll under them.
        for (var index = first; index <= last; index++)
        {
            var number = document.Rows[index].Number;
            var box = new Rect(left, RowHeight * (index + 1), SideWidth, RowHeight);
            drawing.DrawRectangle(Theme.Window, null, box);
            if (Highlights.Any(range => number >= range.Top && number <= range.Bottom)) drawing.DrawRectangle(Theme.Tint(Accent, 0.18), null, box);
            Write(drawing, number.ToString(CultureInfo.InvariantCulture), box, false, true, Theme.Secondary);
        }
        drawing.DrawRectangle(Theme.Window, null, new(left, top, width, RowHeight));
        for (var column = from; column <= to; column++)
        {
            var box = new Rect(starts[column], top, starts[column + 1] - starts[column], RowHeight);
            if (Highlights.Any(range => column >= range.Left && column <= range.Right)) drawing.DrawRectangle(Theme.Tint(Accent, 0.18), null, box);
            Write(drawing, document.Columns[column], box, false, false, Theme.Secondary);
        }
        drawing.DrawRectangle(Theme.Window, null, new(left, top, SideWidth, RowHeight));
        drawing.DrawLine(line, new(left, top + RowHeight), new(left + width, top + RowHeight));
        drawing.DrawLine(line, new(left + SideWidth, top), new(left + SideWidth, top + height));
    }

    /// <summary>The cell under a point: its row's number and its column.</summary>
    internal (int Row, int Column)? CellAt(Point point)
    {
        if (Document is not { Rows.Length: > 0 } || starts.Length < 2 || point.X < Scroll.HorizontalOffset + SideWidth || point.Y < Scroll.VerticalOffset + RowHeight || point.X >= starts[^1]) return null;
        var (row, column) = At(point);
        return (Document.Rows[row].Number, column);
    }

    // MARK: Dragging over cells

    private (int Row, int Column) At(Point point) => (Math.Clamp((int)((point.Y - RowHeight) / RowHeight), 0, Document!.Rows.Length - 1),
        Math.Clamp(Array.FindLastIndex(starts, start => start <= point.X), 0, starts.Length - 2));

    private SheetRange Range(Point point)
    {
        var (row, column) = At(point);
        var rows = Document!.Rows;
        var start = press!.Value;
        return start.Letters ? new(rows[0].Number, rows[^1].Number, start.Column, column)
            : start.Numbers ? new(rows[start.Row].Number, rows[row].Number, 0, starts.Length - 2)
            : new(rows[start.Row].Number, rows[row].Number, start.Column, column);
    }

    protected override void OnMouseLeftButtonDown(MouseButtonEventArgs e)
    {
        if (Dragged == null || Document is not { Rows.Length: > 0 } || starts.Length < 2) return;
        var point = e.GetPosition(this);
        bool letters = point.Y < Scroll.VerticalOffset + RowHeight, numbers = point.X < Scroll.HorizontalOffset + SideWidth;
        if (letters && numbers) return;
        var (row, column) = At(point);
        press = (row, column, letters, numbers);
        CaptureMouse();
        e.Handled = true;
        Dragged(Range(point), true);
    }

    protected override void OnMouseMove(MouseEventArgs e)
    {
        if (press == null || !IsMouseCaptured) return;
        var view = e.GetPosition(Scroll);
        if (view.Y > Scroll.ViewportHeight) Scroll.LineDown(); else if (view.Y < 0) Scroll.LineUp();
        if (view.X > Scroll.ViewportWidth) Scroll.LineRight(); else if (view.X < 0) Scroll.LineLeft();
        Dragged?.Invoke(Range(e.GetPosition(this)), false);
    }

    protected override void OnMouseLeftButtonUp(MouseButtonEventArgs e) { if (press == null) return; ReleaseMouseCapture(); e.Handled = true; }
    protected override void OnLostMouseCapture(MouseEventArgs e) { if (press == null) return; press = null; DragEnded?.Invoke(); }
}
