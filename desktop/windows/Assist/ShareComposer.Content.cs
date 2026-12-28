using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using Lasso.Windows.Core;
using Lasso.Windows.Ui;

namespace Lasso.Windows.Assist;

// What the composer shows, and covering or drawing on it.
internal sealed partial class ShareComposer
{
    private EditHistory<IReadOnlyDictionary<string, ShareMask>> masks = new(new Dictionary<string, ShareMask>());
    private IReadOnlyDictionary<string, ShareMask>? before;
    private MarkupSession markup = new();
    private bool blank, marksAreas;
    private int sheet;
    private MaskDrag? drag;
    private Point? areaStart;
    private (int Page, int Word)? textStart;
    private Action? redraw;
    private PreviewPane? pane;
    private PageView? pages, marked, slides, citedSlide;
    private readonly Dictionary<int, BitmapSource> shrunk = [];

    private IReadOnlyDictionary<string, ShareMask> Masks => masks.Current;

    private void ResetEdits()
    {
        ClearPages();
        (masks, before, markup) = (new(new Dictionary<string, ShareMask>()), null, new());
        (blank, marksAreas, sheet, drag, areaStart, textStart, redraw) = (false, false, 0, null, null, null, null);
    }

    private void ClearPages()
    {
        foreach (var view in new[] { pages, marked, slides, citedSlide }) view?.Dispose();
        (pages, marked, slides, citedSlide) = (null, null, null, null);
        shrunk.Clear();
    }

    private static UIElement Note(string text)
    {
        var note = Theme.Text(text, 12, Theme.Secondary, wrap: true);
        note.TextAlignment = TextAlignment.Center;
        note.HorizontalAlignment = HorizontalAlignment.Center;
        note.VerticalAlignment = VerticalAlignment.Center;
        note.Margin = new(18);
        return note;
    }

    private static Border Framed(UIElement content)
    {
        if (content is FrameworkElement { Parent: Border old }) old.Child = null;
        return new() { Child = content, Background = Theme.Sunken, BorderBrush = Theme.Line, BorderThickness = new(1), CornerRadius = new(7), ClipToBounds = true };
    }

    private void BuildBody()
    {
        pane?.Clear();
        redraw = null;
        sheetTabs.Children.Clear();
        body.Content = scope == ShareScope.Marked ? MarkupPages() : Kind switch
        {
            ShareSourceKind.Video => preview?.Video != null ? Pane(preview) : Note(previewLoading ? "Loading video…" : "Video preview unavailable"),
            ShareSourceKind.Image => Picture(),
            _ when IsPdf => PdfPages(),
            ShareSourceKind.Presentation when preview?.Deck is { } deck => Slides(deck, scope == ShareScope.Indexed ? preview.SlideNumber : null),
            _ when scope == ShareScope.Indexed => Excerpt(),
            _ => documentLoading ? Note("Loading complete document…") : document is { } whole ? Whole(whole) : Note("Complete document preview unavailable"),
        };
    }

    private UIElement Pane(DocumentPreview shown)
    {
        pane ??= new(api);
        pane.Show(row with { MatchedWords = [] }, shown, accent, 400, browsing: false);
        if (pane.Parent is ContentControl holder) holder.Content = null;
        return pane;
    }

    private UIElement Excerpt()
    {
        if (Kind == ShareSourceKind.Cad && citedPart != null) return new ModelView(citedPart, accent);
        if (previewLoading) return Note("Loading source preview…");
        if (preview == null) return Note("Preview unavailable");
        if (preview.Rows.Length > 0) return Pane((nearby ? sharedNearby : null) ?? shared ?? preview);
        if (preview.Model != null)
        {
            var hint = Theme.Text("Choose Entire document or Select & redact to include the drawing.", 10.5, Theme.Secondary, wrap: true);
            hint.Margin = new(4, 8, 4, 0);
            DockPanel.SetDock(hint, Dock.Bottom);
            return new DockPanel { Children = { hint, Plain(string.Join("\n", new[] { preview.ValueText, preview.Context }.Where(text => !string.IsNullOrEmpty(text)))) } };
        }
        return Plain(preview.ValueText?.Trim() is { Length: > 0 } value ? value : preview.Context);
    }

    private UIElement Plain(string text)
    {
        var view = new ParagraphView { Selectable = false, Cursor = Cursors.Arrow };
        view.Show(text.Split('\n').Select(line => new Paragraph(line, 12)).ToArray());
        return Framed(view.Scroll);
    }

    // MARK: Covering cells, sections, pictures and drawings

    private bool Covering => scope == ShareScope.Redacted && state != CopyState.Copying;

    private void Preview(IReadOnlyDictionary<string, ShareMask> next) { masks.Preview(next); ForgetCopy(); redraw?.Invoke(); }

    private void BeginEdit() { before = Masks; notice = null; }

    private void EndEdit()
    {
        (drag, areaStart, textStart) = (null, null, null);
        if (before is not { } start) return;
        before = null;
        var next = Masks;
        if (next.Count != start.Count || next.Any(mask => !start.TryGetValue(mask.Key, out var old) || old != mask.Value)) masks.Change(next, start);
        Refresh();
    }

    private void FinishGestures() { markup.End(); EndEdit(); }

    private UIElement Whole(ShareDocument whole)
    {
        if (whole.Model is { } model) return Drawing(model);
        if (whole.Sheets.Length > 0) return Sheet(whole);
        if (whole.Blocks.Length > 0) return Sections(whole);
        return Note(whole.Reason ?? "This document has no previewable content");
    }

    private (Brush, bool)? CoverOf(string key) => scope == ShareScope.Redacted && Masks.TryGetValue(key, out var mask) ? (mask.Blank ? Covers.Blank : Covers.Frost, true) : null;

    private UIElement Sheet(ShareDocument whole)
    {
        sheet = Math.Clamp(sheet, 0, whole.Sheets.Length - 1);
        var (name, rows) = whole.Sheets[sheet];
        var columns = rows.Length == 0 ? 0 : rows.Max(cells => cells.Length);
        var grid = new CellGrid { Accent = accent };
        grid.Show(new(filename, name, whole.Sheets.Select(entry => entry.Name).ToArray(), Enumerable.Range(0, columns).Select(PredictionParser.ColumnName).ToArray(),
            rows.Select((cells, index) => (index + 1, cells)).ToArray(), null, null, false, null));
        // Rows are numbered from 1 in the grid and from 0 in a redaction.
        grid.Cover = (number, column) => CoverOf($"cell:{sheet}:{number - 1}:{column}");
        redraw = grid.InvalidateVisual;
        var anchor = (Row: 0, Column: 0);
        if (scope == ShareScope.Redacted)
            grid.Dragged += (range, began) =>
            {
                if (!Covering) return;
                if (began) { BeginEdit(); anchor = (range.Top - 1, range.Left); drag = new(new("CELL", blank) { Sheet = sheet, Row = anchor.Row, Column = anchor.Column }, Masks); }
                // A range is kept in order, so the corner that moved is the one that is not the anchor.
                Preview(drag!.Through(range.Top - 1 == anchor.Row ? range.Bottom - 1 : range.Top - 1, range.Left == anchor.Column ? range.Right : range.Left));
            };
        grid.DragEnded += EndEdit;
        if (whole.Sheets.Length > 1)
        {
            var tabs = new Segments(11);
            tabs.Set(whole.Sheets.Select(entry => entry.Name).ToArray(), sheet);
            tabs.Chosen += index => { sheet = index; BuildBody(); };
            sheetTabs.Children.Add(new ScrollViewer { Content = tabs, MaxWidth = 690, HorizontalScrollBarVisibility = ScrollBarVisibility.Hidden, VerticalScrollBarVisibility = ScrollBarVisibility.Disabled, Focusable = false });
        }
        return Footed(Framed(grid.Scroll), $"{Count(rows.Length, "row")} · {Count(columns, "column")} · Scroll to review every cell");
    }

    private static UIElement Footed(UIElement content, string text)
    {
        var note = Theme.Text(text, 10, Theme.Tertiary);
        note.Margin = new(2, 6, 0, 0);
        DockPanel.SetDock(note, Dock.Bottom);
        return new DockPanel { Children = { note, content } };
    }

    private UIElement Sections(ShareDocument whole)
    {
        var view = new ParagraphView { Selectable = false, Cursor = scope == ShareScope.Redacted ? Cursors.Hand : Cursors.Arrow };
        view.Show(whole.Blocks.Select((block, index) =>
        {
            var style = whole.Styles.ElementAtOrDefault(index);
            if (whole.Lines) return new Paragraph(block, 11, Theme.Mono, After: 2);
            if (style == null) return new Paragraph(block, 12, After: 8);
            var marker = style.Checked is { } done ? done ? "☑ " : "☐ " : style.Marker is { } sign ? sign + " " : "";
            return new Paragraph(marker + (style.Text.Length > 0 ? style.Text : block), style.Type == "heading" ? Math.Max(12.5, 18 - style.Level * 1.5) : 12, style.Type is "code" or "table" ? Theme.Mono : null,
                style.Type == "heading" ? FontWeights.SemiBold : null, style.Type == "quote" ? Theme.Secondary : null, 8, Math.Max(0, style.Type == "heading" ? 0 : style.Level) * 14);
        }).ToArray());
        view.Cover = index => CoverOf($"block:{index}");
        redraw = view.InvalidateVisual;
        if (scope == ShareScope.Redacted)
            view.BlockDragged += (block, began) =>
            {
                if (!Covering) return;
                if (began) { BeginEdit(); drag = new(new("BLOCK", blank) { Block = block }, Masks); }
                Preview(drag!.Through(block, 0));
            };
        view.DragEnded += EndEdit;
        return Footed(Framed(view.Scroll), $"{Count(whole.Blocks.Length, whole.Lines ? "line" : "section")} · Scroll to read the complete document");
    }

    private AreaCanvas Areas(string kind, Func<Size, Rect?> place, BitmapSource? over)
    {
        var canvas = new AreaCanvas(place, over) { Masks = Masks.Values.ToArray() };
        redraw = () => { canvas.Masks = Masks.Values.ToArray(); canvas.InvalidateVisual(); };
        canvas.Pressed += point =>
        {
            if (!Covering) return;
            BeginEdit();
            if (Masks.Values.LastOrDefault(mask => mask.Contains(point.X, point.Y)) is { } hit) { Preview(Without(hit)); return; }
            if (Masks.Count >= MostAreas) { notice = "Use up to 64 masks. Click a mask to remove it."; return; }
            areaStart = point;
        };
        canvas.Dragged += area =>
        {
            if (!Covering || areaStart == null || before == null) return;
            var next = new Dictionary<string, ShareMask>(before);
            if (area is { } box && ShareMask.Area(kind, blank, box.From.X, box.From.Y, box.To.X, box.To.Y) is { } mask) next[mask.Key] = mask;
            Preview(next);
        };
        canvas.Released += () => { EndEdit(); Refresh(); };
        return canvas;
    }

    private Dictionary<string, ShareMask> Without(ShareMask gone) { var next = new Dictionary<string, ShareMask>(Masks); next.Remove(gone.Key); return next; }

    private UIElement Drawing(ModelPreview model)
    {
        var view = new ModelView(model, accent);
        return scope == ShareScope.Redacted ? new Grid { ClipToBounds = true, Children = { view, Areas("DRAWING", view.WholeRect, null) } } : view;
    }

    private UIElement Picture()
    {
        if (picture == null) return Note(pictureProblem ?? "Loading picture…");
        var image = new Image { Source = picture, Stretch = Stretch.Uniform, Margin = new(8) };
        if (scope != ShareScope.Redacted) return Framed(image);
        Rect? Place(Size size)
        {
            double width = size.Width - 16, height = size.Height - 16;
            if (width <= 0 || height <= 0) return null;
            var scale = Math.Min(width / picture!.Width, height / picture.Height);
            return new((size.Width - picture.Width * scale) / 2, (size.Height - picture.Height * scale) / 2, picture.Width * scale, picture.Height * scale);
        }
        return Framed(new Grid { Children = { image, Areas("IMAGE", Place, picture) } });
    }

    // MARK: Pages

    private UIElement PdfPages()
    {
        if (row.ObjectId is not { } id) return Note("PDF pages could not be loaded. Reopen this source to try again.");
        if (pages == null)
        {
            if (documentLoading) return Note("Loading PDF pages…");
            pages = new((page, token) => PagePicture.Load(api, id, row.VersionId, row.SnapshotId, page, false, token));
            pages.Overlay += CoverPage;
            pages.Pressed += PressPage;
            pages.Dragged += DragPage;
            pages.Released += EndEdit;
            pages.Failed += _ => { if (IsOpen && scope != ShareScope.Marked) body.Content = Note("PDF pages could not be loaded. Reopen this source to try again."); };
            _ = pages.Open(document?.Page ?? 1);
        }
        redraw = pages.InvalidateVisual;
        pages.Cursor = scope == ShareScope.Redacted ? marksAreas ? Cursors.Cross : Cursors.IBeam : Cursors.Arrow;
        return Footed(Framed(pages.Scroll), scope == ShareScope.Redacted ? $"{Count(Masks.Count, "area")} hidden · Scroll for more pages" : "Original PDF layout · Scroll to read");
    }

    /// <summary>A mask as it lies on the page readers see, which may be turned.</summary>
    private static Rect Shown(ShareMask mask, int rotation)
    {
        var (left, top) = PageTurn.ToShown(mask.X, mask.Y, rotation);
        var (right, bottom) = PageTurn.ToShown(mask.X + mask.Width, mask.Y + mask.Height, rotation);
        return new(new Point(left, top), new Point(right, bottom));
    }

    private void CoverPage(DrawingContext drawing, int number, Rect rect)
    {
        if (scope != ShareScope.Redacted || pages?.Page(number) is not { } page) return;
        foreach (var mask in Masks.Values.Where(mask => mask.Page == number))
        {
            var part = Shown(mask, page.Rotation);
            if (!shrunk.TryGetValue(number, out var small)) shrunk[number] = small = Covers.Shrink(page.Picture);
            Covers.Draw(drawing, new(rect.X + part.X * rect.Width, rect.Y + part.Y * rect.Height, part.Width * rect.Width, part.Height * rect.Height), mask.Blank, small, rect);
        }
    }

    private void PressPage(int number, Point point, int clicks)
    {
        if (!Covering || pages?.Page(number) is not { } page) return;
        BeginEdit();
        if (Masks.Values.LastOrDefault(mask => mask.Page == number && Shown(mask, page.Rotation).Contains(point)) is { } hit) { Preview(Without(hit)); return; }
        if (Masks.Count >= MostPageAreas) { notice = "Use up to 512 areas. Click an existing mask to remove it."; return; }
        if (marksAreas) { areaStart = point; textStart = (number, -1); }
        else if (PageWords.Nearest(page.Words, point.X, point.Y) is { } word) { textStart = (number, word); if (clicks >= 2) CoverWords(page, word, word); }
    }

    private void DragPage(int number, Point point)
    {
        if (!Covering || textStart is not { } start || before == null || pages?.Page(start.Page) is not { } page) return;
        if (number != start.Page) point = new(point.X, number > start.Page ? 1 : 0);
        if (!marksAreas) { if (PageWords.Nearest(page.Words, point.X, point.Y) is { } word) CoverWords(page, Math.Min(start.Word, word), Math.Max(start.Word, word)); return; }
        if (areaStart is not { } corner) return;
        var next = new Dictionary<string, ShareMask>(before);
        if (pages.RectOf(start.Page) is { } rect && Math.Abs(point.X - corner.X) * rect.Width >= 3 && Math.Abs(point.Y - corner.Y) * rect.Height >= 3 && Placed(page, corner.X, corner.Y, point.X, point.Y) is { } mask) next[mask.Key] = mask;
        Preview(next);
    }

    private ShareMask? Placed(PagePicture page, double left, double top, double right, double bottom)
    {
        var (x1, y1) = PageTurn.ToFile(left, top, page.Rotation);
        var (x2, y2) = PageTurn.ToFile(right, bottom, page.Rotation);
        return ShareMask.Area("PDF", blank, x1, y1, x2, y2, page.Page);
    }

    private void CoverWords(PagePicture page, int first, int last)
    {
        var next = new Dictionary<string, ShareMask>(before!);
        foreach (var bar in PageWords.Bars(page.Words[first..(last + 1)])) if (Placed(page, bar.X, bar.Y, bar.Right, bar.Bottom) is { } mask) next[mask.Key] = mask;
        if (next.Count > MostPageAreas) { notice = "Select a shorter excerpt with up to 512 lines or areas."; return; }
        Preview(next);
    }

    /// <summary>A deck's slides as pictures, or only the cited one.</summary>
    private UIElement Slides(SlideDeck deck, int? only)
    {
        async Task<PagePicture> Load(int number, CancellationToken token) =>
            new(number, PreviewPane.Bitmap(await api.BytesAsync(Address($"slides/{number}"), token)), [], 0, []);
        ref var view = ref only == null ? ref slides : ref citedSlide;
        if (view == null)
        {
            var made = view = new(Load, only is { } one ? [one] : deck.Slides.Select(slide => slide.Number).ToArray(), deck.Aspect);
            // Without PowerPoint there are no pictures, so the deck's words are shown instead.
            made.Failed += problem => { if (IsOpen && scope != ShareScope.Marked) body.Content = Footed(document is { Blocks.Length: > 0 } whole && only == null ? Sections(whole) : preview!.Blocks.Length > 0 ? Pane(preview with { Deck = null }) : Note(problem), problem); };
            if (only == null) _ = made.Open(preview?.SlideNumber ?? 1); else _ = made.Open(only.Value);
        }
        return Footed(Framed(view.Scroll), only != null ? "Only a picture of this slide is shared" : $"{Count(deck.Slides.Length, "slide")} · Every slide · Scroll to see them all");
    }

    // MARK: Marking up

    private UIElement MarkupPages()
    {
        var deck = Kind == ShareSourceKind.Presentation;
        if (row.ObjectId is not { } id) return Note("The pages could not be loaded. Reopen this source to try again.");
        if (marked == null)
        {
            var view = marked = new((page, token) => PagePicture.Load(api, id, row.VersionId, row.SnapshotId, page, !IsPdf, token)) { Cursor = Cursors.Pen };
            view.Overlay += (drawing, number, rect) =>
            {
                if (view.Page(number) is not { } page) return;
                foreach (var mark in (markup.Draft is { } draft ? markup.Marks.Append(draft) : markup.Marks).Where(mark => mark.Page == number)) Stroke(drawing, mark, page, rect);
            };
            view.Pressed += (number, point, _) =>
            {
                if (state == CopyState.Copying || view.Page(number) is not { } page) return;
                ForgetCopy();
                var (x, y) = PageTurn.ToFile(point.X, point.Y, page.Rotation);
                notice = markup.Begin(number, x, y, Aspect(page), Reach(number)) ? null : "This copy holds as many marks as it can. The eraser takes one away.";
            };
            view.Dragged += (number, point) =>
            {
                if (state == CopyState.Copying || view.Page(number) is not { } page) return;
                var (x, y) = PageTurn.ToFile(point.X, point.Y, page.Rotation);
                markup.Move(number, x, y, Aspect(page), Reach(number));
            };
            view.Released += () => { markup.End(); Refresh(); };
            view.Failed += problem => { if (IsOpen && scope == ShareScope.Marked) body.Content = Note(problem); };
            _ = OpenMarkup(view, deck ? preview?.SlideNumber ?? 1 : IsPdf ? document?.Page ?? 1 : 1);
        }
        redraw = marked.InvalidateVisual;
        return marked.Pages.Any() ? Footed(Framed(marked.Scroll), $"Scroll for more {(deck ? "slides" : "pages")}") : Note(deck ? "Drawing the slides…" : "Laying out the pages…");
    }

    private async Task OpenMarkup(PageView view, int number)
    {
        if (await view.Fetch(number) == null || view != marked || !IsOpen) return;
        if (scope == ShareScope.Marked) BuildBody();
        await view.Open(number);
    }

    /// <summary>A page's height over its width as its file lays it out.</summary>
    private static double Aspect(PagePicture page)
    {
        double width = page.Picture.PixelWidth, height = page.Picture.PixelHeight;
        return page.Rotation % 180 == 0 ? height / width : width / height;
    }

    /// <summary>How near the eraser must come, the same distance on screen on any page.</summary>
    private double Reach(int number) => marked?.RectOf(number) is { Width: > 0 } rect ? 5 / rect.Width : 0.01;

    private static void Stroke(DrawingContext drawing, MarkStroke mark, PagePicture page, Rect rect)
    {
        Point At((double X, double Y) point) { var (x, y) = PageTurn.ToShown(point.X, point.Y, page.Rotation); return new(rect.X + x * rect.Width, rect.Y + y * rect.Height); }
        var shape = new StreamGeometry();
        using (var pen = shape.Open())
        {
            pen.BeginFigure(At(mark.Points[0]), false, false);
            // One point is a dot, which its round ends draw.
            pen.PolyLineTo((mark.Points.Count > 1 ? mark.Points.Skip(1) : mark.Points).Select(At).ToArray(), true, true);
        }
        shape.Freeze();
        var width = MarkStroke.WidthOf(mark.Tool) * (page.Rotation % 180 == 0 ? rect.Width : rect.Height);
        drawing.PushOpacity(mark.Alpha);
        drawing.DrawGeometry(null, new Pen(Theme.Solid((Color)ColorConverter.ConvertFromString(mark.Color)), width) { StartLineCap = PenLineCap.Round, EndLineCap = PenLineCap.Round, LineJoin = PenLineJoin.Round }, shape);
        drawing.Pop();
    }

    // MARK: Undo

    internal void UndoEdit() => Step(masks.Undo, markup.Undo);
    internal void RedoEdit() => Step(masks.Redo, markup.Redo);

    private void Step(Func<bool> cover, Func<bool> mark)
    {
        if (!IsOpen || state == CopyState.Copying) return;
        FinishGestures();
        var old = Masks;
        if (!(scope == ShareScope.Marked ? mark() : scope == ShareScope.Redacted && cover())) return;
        ForgetCopy();
        notice = null;
        // The sheet the change was on comes into view.
        var sheets = old.Values.Except(Masks.Values).Concat(Masks.Values.Except(old.Values)).Where(mask => mask.Kind == "CELL").Select(mask => mask.Sheet).Distinct().ToArray();
        if (sheets.Length > 0 && !sheets.Contains(sheet)) { sheet = sheets.Min(); BuildBody(); }
        redraw?.Invoke();
        Refresh();
    }
}
