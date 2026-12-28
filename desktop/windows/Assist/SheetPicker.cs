using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using System.Globalization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using Lasso.Windows.Core;
using Lasso.Windows.Ui;

namespace Lasso.Windows.Assist;

/// <summary>A whole sheet to highlight cells in. Tab puts a picture of them in the document. Mirrors SheetPickerView.</summary>
internal sealed class SheetPicker(LassoApi api) : PickerFrame(api, new(720, 560))
{
    private readonly CellGrid grid = new();
    private readonly TextBlock citation = Theme.Text("", 11, Theme.Secondary);
    private SheetDocument? document;
    private SheetHighlights highlights = new();
    private bool wired;
    private static bool headers = true, source = true;
    private Border? insert;
    private Action<BitmapSource, string>? picked;

    internal void Open(Suggestion row, Rect caret, Action<BitmapSource, string> insert, Action cancelled)
    {
        picked = insert;
        document = null;
        highlights = new();
        if (!wired)
        {
            wired = true;
            grid.Dragged += (range, began) => Set(began ? highlights.Add(range) : highlights.ReplaceLatest(range));
        }
        Open(row, caret, cancelled);
        grid.Accent = Accent;
        _ = Load(null);
    }

    private async Task Load(string? sheet)
    {
        var token = Loading.Token;
        try
        {
            var query = $"version={LassoApi.Escape(Row.VersionId)}&snapshot={LassoApi.Escape(Row.SnapshotId)}" + (sheet == null ? "" : "&sheet=" + LassoApi.Escape(sheet));
            var opened = SheetDocument.Parse(await Api.GetAsync($"api/dependency-objects/{LassoApi.Escape(Row.ObjectId ?? Row.UsageObjectId)}/sheet?{query}", token));
            if (token.IsCancellationRequested) return;
            document = opened;
            highlights = new();
            if (opened == null || opened.Unavailable != null || opened.Rows.Length == 0) { Body.Content = Note(opened?.Unavailable ?? (opened == null ? "This sheet could not be opened." : "This sheet has no cells.")); ShowSheets(); Update(); return; }
            Title.Text = opened.Name;
            grid.Show(opened);
            Detach(grid.Scroll);
            Body.Content = Framed(grid.Scroll);
            ShowSheets();
            if (opened.Selection is { } cited) { Set(highlights.Add(cited)); _ = Dispatcher.BeginInvoke(System.Windows.Threading.DispatcherPriority.Loaded, () => grid.Reveal(cited, centered: true)); }
            else Update();
        }
        catch (Exception error) when (LassoApi.IsExpected(error))
        {
            if (token.IsCancellationRequested) return;
            Body.Content = Note("This sheet could not be opened.");
            Update();
        }
    }

    private void ShowSheets()
    {
        Extra.Children.Clear();
        if (document is not { Sheets.Length: > 1 } opened) return;
        var tabs = new Segments(11.5);
        tabs.Set(opened.Sheets, Array.IndexOf(opened.Sheets, opened.Sheet));
        tabs.Chosen += index => { if (opened.Sheets[index] != opened.Sheet) _ = Load(opened.Sheets[index]); };
        Extra.Children.Add(new ScrollViewer { Content = tabs, MaxWidth = 300, HorizontalScrollBarVisibility = ScrollBarVisibility.Hidden, VerticalScrollBarVisibility = ScrollBarVisibility.Disabled, Focusable = false });
    }

    private void Set(SheetHighlights next) { highlights = next; grid.Highlight(next.Ranges); Update(); }

    protected override void BuildFooter()
    {
        insert = Theme.Pill("Insert  ⇥", Insert, prominent: true);
        insert.ToolTip = "Insert a picture of the highlighted cells (Tab)";
        DockPanel.SetDock(insert, Dock.Left);
        Bar.Children.Add(insert);
        void Toggle(string name, bool on, Action<bool> change)
        {
            var knob = Theme.Switch(on, value => { change(value); Update(); }, name: name);
            knob.Focusable = false;
            var label = Theme.Text(name, 13);
            label.VerticalAlignment = VerticalAlignment.Center;
            label.Margin = new(16, 0, 9, 0);
            DockPanel.SetDock(knob, Dock.Right);
            DockPanel.SetDock(label, Dock.Right);
            Bar.Children.Add(knob);
            Bar.Children.Add(label);
        }
        Toggle("Source", source, value => source = value);
        Toggle("Headers", headers, value => headers = value);
        citation.VerticalAlignment = VerticalAlignment.Center;
        citation.Margin = new(12, 0, 0, 0);
        citation.MaxWidth = 280;
        Detach(citation);
        DockPanel.SetDock(citation, Dock.Left);
        Bar.Children.Add(citation);
    }

    private bool HasCells => document != null && highlights.Ranges.Count > 0 && document.Table(highlights.Ranges, headers).Cells.Length > 0;

    protected override void Update()
    {
        if (insert != null) insert.IsEnabled = HasCells;
        citation.Text = HasCells ? document!.Citation(highlights.Ranges) : "";
        citation.Foreground = source ? Theme.Secondary : Theme.Tertiary;
        Hint.Text = highlights.Ranges.Count == 0 ? "Drag to highlight cells · Esc goes back" : "Drag again to add cells · Ctrl+Z removes the last · Tab inserts a picture";
    }

    internal void Undo() => Set(highlights.Undo());
    internal void Redo() => Set(highlights.Redo());
    internal void Move(int columns, int rows, bool extending)
    {
        if (document == null) return;
        Set(highlights.Move(columns, rows, extending, document));
        if (highlights.Ranges.Count > 0) grid.Reveal(highlights.Ranges[^1]);
    }

    internal void Insert()
    {
        if (!HasCells || document == null) { System.Media.SystemSounds.Beep.Play(); return; }
        var (cells, headed) = document.Table(highlights.Ranges, headers);
        var words = document.Citation(highlights.Ranges);
        var picture = SheetPicture.Draw(cells, headed, source ? words : null);
        var insert = picked;
        Dismiss();
        insert?.Invoke(picture, words);
    }
}

/// <summary>Highlighted cells as a picture that looks the same in any document. Mirrors SheetPicture.swift.</summary>
internal static class SheetPicture
{
    private const double Scale = 2, RowHeight = 24, Pad = 8, Narrowest = 36, Widest = 320, CaptionGap = 6, CaptionHeight = 16;
    private const int MostPixels = 16_000;
    private static readonly Brush Ink = Theme.Solid(0xFF1A1A1A), Heading = Theme.Solid(0xFFEDEDED), Rule = Theme.Solid(0xFFCCCCCC), Quiet = Theme.Solid(0xFF6B6B6B);

    private static FormattedText Text(string text, double size, bool bold, Brush brush) => new(text.ReplaceLineEndings(" "), CultureInfo.CurrentUICulture, FlowDirection.LeftToRight,
        new Typeface(Theme.Font, FontStyles.Normal, bold ? FontWeights.SemiBold : FontWeights.Normal, FontStretches.Normal), size, brush, Scale) { MaxLineCount = 1, Trimming = TextTrimming.CharacterEllipsis };

    internal static BitmapSource Draw(string[][] cells, bool headed, string? caption)
    {
        var columns = cells.Max(row => row.Length);
        var widths = Enumerable.Range(0, columns).Select(column => Math.Clamp(Math.Ceiling(cells.Select((row, index) => column < row.Length ? Text(row[column], 13, headed && index == 0, Ink).Width : 0).Max()) + Pad * 2, Narrowest, Widest)).ToArray();
        double width = widths.Sum(), table = RowHeight * cells.Length, height = table + (caption == null ? 0 : CaptionGap + CaptionHeight);
        var visual = new DrawingVisual();
        using (var drawing = visual.RenderOpen())
        {
            drawing.DrawRectangle(Brushes.White, null, new(0, 0, width, height));
            if (headed) drawing.DrawRectangle(Heading, null, new(0, 0, width, RowHeight));
            for (var r = 0; r < cells.Length; r++)
            {
                var x = 0.0;
                for (var c = 0; c < columns; x += widths[c], c++)
                {
                    var value = c < cells[r].Length ? cells[r][c] : "";
                    if (value.Length == 0) continue;
                    var heading = headed && r == 0;
                    var text = Text(value, 13, heading, Ink);
                    text.MaxTextWidth = Math.Max(1, widths[c] - Pad * 2);
                    text.TextAlignment = !heading && SheetDocument.IsNumber(value) ? TextAlignment.Right : TextAlignment.Left;
                    drawing.DrawText(text, new(x + Pad, r * RowHeight + (RowHeight - text.Height) / 2));
                }
            }
            const double line = 0.5;
            for (var r = 0; r <= cells.Length; r++) drawing.DrawRectangle(Rule, null, new(0, Math.Min(r * RowHeight, table - line), width, line));
            var edge = 0.0;
            for (var c = 0; c <= columns; edge += c < columns ? widths[c] : 0, c++) drawing.DrawRectangle(Rule, null, new(Math.Min(edge, width - line), 0, line, table));
            if (caption != null)
            {
                var words = Text(caption, 11, false, Quiet);
                words.MaxTextWidth = width;
                drawing.DrawText(words, new(0, table + CaptionGap));
            }
        }
        var scale = Math.Min(Scale, Math.Min(MostPixels / width, MostPixels / height));
        var picture = new RenderTargetBitmap((int)Math.Ceiling(width * scale), (int)Math.Ceiling(height * scale), 96 * scale, 96 * scale, PixelFormats.Pbgra32);
        picture.Render(visual);
        picture.Freeze();
        return picture;
    }
}
