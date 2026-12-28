using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Documents;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Shapes;
using System.Windows.Threading;
using Lasso.Windows.Core;
using Lasso.Windows.Ui;

namespace Lasso.Windows.Assist;

/// <summary>
/// The source beside the list: the cell in its table, the passage in its text, the page, slide,
/// drawing or moment of video it came from, marked in the folder's colour.
/// </summary>
internal sealed class PreviewPane : Decorator
{
    private readonly LassoApi api;
    private CancellationTokenSource loading = new();
    private MediaElement? player;
    private int slide;
    /// <summary>A click on a cell while the table is being walked.</summary>
    internal event Action? ReturnRequested;

    internal PreviewPane(LassoApi api) { this.api = api; ClipToBounds = true; }

    internal void Show(Suggestion suggestion, DocumentPreview? preview, Color accent, double height, bool browsing)
    {
        loading.Cancel();
        loading.Dispose();
        loading = new();
        player?.Stop();
        player = null;
        var words = suggestion.MatchedWords;
        if (preview == null) { Child = Note("Loading preview…"); return; }
        if (preview.UnavailableReason is { } reason) { Child = Note(reason); return; }
        if (preview.Rows.Length > 0) Child = Table(preview, accent, height, browsing);
        else if (preview.Model is { } model) Child = new ModelView(model, accent);
        else if (preview.Pdf is { } pdf) Child = Page(suggestion, pdf, accent, height);
        else if (preview.Deck is { } deck) Child = Slides(suggestion, preview, deck, height);
        else if (preview.Video is { } video) Child = Video(video, suggestion.VideoTime);
        else if (preview.Blocks.Length > 0) Child = Text(preview, words, accent);
        else Child = Text(preview with { Blocks = [new("paragraph", preview.Context.Length > 0 ? preview.Context : preview.ValueText ?? "No preview for this source.", Cited: true)] }, words, accent);
    }

    internal void Clear() { loading.Cancel(); player?.Stop(); player = null; Child = null; }

    private static UIElement Note(string text)
    {
        var note = Theme.Text(text, 12, Theme.Secondary, wrap: true);
        note.HorizontalAlignment = HorizontalAlignment.Center;
        note.VerticalAlignment = VerticalAlignment.Center;
        note.TextAlignment = TextAlignment.Center;
        note.Margin = new(18);
        return note;
    }

    // MARK: Tables

    private UIElement Table(DocumentPreview preview, Color accent, double height, bool browsing)
    {
        const double RowHeight = 25;
        var columns = Math.Max(preview.Columns.Length, preview.Rows.Max(row => row.Cells.Length));
        var citedColumn = preview.Rows.Select(row => Array.FindIndex(row.Cells, cell => cell.Cited)).FirstOrDefault(index => index >= 0, -1);
        var citedRow = Array.FindIndex(preview.Rows, row => row.IsCited);
        var grid = new Grid { SnapsToDevicePixels = true, VerticalAlignment = VerticalAlignment.Top, HorizontalAlignment = HorizontalAlignment.Left };
        grid.ColumnDefinitions.Add(new() { Width = GridLength.Auto, MinWidth = 26 });
        for (var i = 0; i < columns; i++) grid.ColumnDefinitions.Add(new() { Width = GridLength.Auto, MinWidth = 48, MaxWidth = i == citedColumn ? 210 : 150 });
        Brush wash = Theme.Tint(accent, 0.10), strong = Theme.Tint(accent, 0.24);

        void Cell(int row, int column, string text, bool header = false, bool cited = false, bool washed = false, string? before = null)
        {
            var label = Theme.Text(text, header ? 10.5 : 11.5, header ? Theme.Tertiary : Theme.Label, cited ? FontWeights.SemiBold : null);
            if (cited && before != null)
            {
                label.Text = "";
                label.Inlines.Add(new Run(before) { TextDecorations = TextDecorations.Strikethrough, Foreground = Theme.Tertiary, FontWeight = FontWeights.Normal });
                label.Inlines.Add(new Run("  " + text));
            }
            // Numbers line up on their right, as they do in the sheet.
            if (!header && double.TryParse(text.Trim(' ', '$', '€', '£', '%', '(', ')'), out _)) label.TextAlignment = TextAlignment.Right;
            var box = new Border { Child = label, Padding = new(8, 0, 8, 0), Height = RowHeight, BorderBrush = Theme.Line, BorderThickness = new(0, 0, 1, 1),
                Background = cited ? strong : washed ? wash : header ? Theme.Hover : Brushes.Transparent };
            label.VerticalAlignment = VerticalAlignment.Center;
            Grid.SetRow(box, row);
            Grid.SetColumn(box, column);
            grid.Children.Add(box);
            if (!cited) return;
            var ring = new Border { BorderBrush = Theme.Solid(accent), BorderThickness = new(1.5), CornerRadius = new(2), IsHitTestVisible = false };
            Grid.SetRow(ring, row);
            Grid.SetColumn(ring, column);
            Panel.SetZIndex(ring, 1);
            grid.Children.Add(ring);
        }

        var line = 0;
        void Row() => grid.RowDefinitions.Add(new() { Height = GridLength.Auto });
        if (preview.Columns.Length > 0)
        {
            Row();
            Cell(line, 0, "", header: true);
            for (var i = 0; i < columns; i++) Cell(line, i + 1, preview.Columns.ElementAtOrDefault(i) ?? "", header: true, washed: i == citedColumn);
            line++;
        }
        if (preview.Headers.Any(header => header.Length > 0))
        {
            Row();
            Cell(line, 0, "", header: true);
            for (var i = 0; i < columns; i++) Cell(line, i + 1, preview.Headers.ElementAtOrDefault(i) ?? "", header: true, washed: i == citedColumn);
            line++;
        }
        for (var r = 0; r < preview.Rows.Length; r++, line++)
        {
            var row = preview.Rows[r];
            Row();
            Cell(line, 0, row.Number?.ToString() ?? "", header: true, washed: r == citedRow);
            for (var c = 0; c < columns; c++)
            {
                var cell = row.Cells.ElementAtOrDefault(c);
                // The wash runs along the row and down the column, and stops at the cell.
                var washed = citedColumn >= 0 && (r == citedRow && c < citedColumn || c == citedColumn && r < citedRow);
                Cell(line, c + 1, cell?.Value ?? "", cited: cell?.Cited == true, washed: washed, before: cell?.Cited == true ? preview.PreviousValue : null);
            }
        }
        var stack = new StackPanel();
        stack.Children.Add(grid);
        if (preview.MoreRows is > 0 and var more) stack.Children.Add(new TextBlock { Text = $"{more:N0} more rows", FontSize = 11, FontFamily = Theme.Font, Foreground = Theme.Tertiary, Margin = new(8, 6, 0, 0) });
        var scroll = Scroller(stack, horizontal: true);
        scroll.Loaded += (_, _) =>
        {
            if (citedColumn < 0) return;
            grid.UpdateLayout();
            double left = grid.ColumnDefinitions.Take(citedColumn + 1).Sum(column => column.ActualWidth), width = grid.ColumnDefinitions[citedColumn + 1].ActualWidth;
            if (left + width > scroll.ViewportWidth) scroll.ScrollToHorizontalOffset(left + width - scroll.ViewportWidth + 12);
            var top = grid.RowDefinitions.Take(line - preview.Rows.Length + Math.Max(0, citedRow)).Sum(row => row.ActualHeight);
            if (top + RowHeight > scroll.ViewportHeight) scroll.ScrollToVerticalOffset(top - scroll.ViewportHeight / 2);
        };
        if (browsing) scroll.MouseLeftButtonUp += (_, _) => ReturnRequested?.Invoke();
        return Framed(scroll);
    }

    private static Border Framed(UIElement content) => new()
    { Child = content, Background = Theme.Sunken, BorderBrush = Theme.Line, BorderThickness = new(1), CornerRadius = new(8), ClipToBounds = true };

    private static ScrollViewer Scroller(UIElement content, bool horizontal = false) => new()
    {
        Content = content, VerticalScrollBarVisibility = ScrollBarVisibility.Hidden, Focusable = false,
        HorizontalScrollBarVisibility = horizontal ? ScrollBarVisibility.Hidden : ScrollBarVisibility.Disabled,
    };

    // MARK: Text

    private static UIElement Text(DocumentPreview preview, string[] words, Color accent)
    {
        var stack = new StackPanel { Margin = new(12, 10, 12, 10) };
        FrameworkElement? cited = null;
        var numbered = preview.Blocks.Any(block => block.LineNumber != null);
        foreach (var block in preview.Blocks)
        {
            FrameworkElement view;
            if (block.Rows is { Length: > 0 } rows)
                view = new TextBlock { Text = string.Join("\n", rows.Select(row => string.Join("   ", row))), FontFamily = Theme.Mono, FontSize = 11, Foreground = Theme.Label };
            else
            {
                var code = block.Type is "line" or "code";
                var text = new TextBlock
                {
                    FontFamily = code && numbered || block.Type == "code" ? Theme.Mono : Theme.Font, Foreground = block.Type == "quote" ? Theme.Secondary : Theme.Label,
                    FontSize = block.Type == "heading" ? Math.Max(12.5, 17 - block.Level * 1.5) : 12, TextWrapping = TextWrapping.Wrap,
                    FontWeight = block.Type == "heading" ? FontWeights.SemiBold : FontWeights.Normal, LineHeight = block.Type == "heading" ? double.NaN : 18,
                };
                Write(text, block, preview.IsMarkdown && block.Type != "code", block.Cited ? words : [], accent);
                view = text;
                var marker = block.Checked is { } done ? done ? "☑" : "☐" : block.Marker;
                if (marker != null || block.LineNumber != null)
                {
                    var row = new DockPanel { Margin = new(Math.Max(0, block.Level) * 14, 0, 0, 0) };
                    var lead = Theme.Text(marker ?? block.LineNumber.ToString()!, 11, Theme.Tertiary);
                    if (block.LineNumber != null) { lead.FontFamily = Theme.Mono; lead.MinWidth = 26; lead.TextAlignment = TextAlignment.Right; }
                    lead.Margin = new(0, 1, 8, 0);
                    DockPanel.SetDock(lead, Dock.Left);
                    row.Children.Add(lead);
                    row.Children.Add(text);
                    view = row;
                }
            }
            var box = new Border { Child = view, Padding = new(6, 1, 6, 1), CornerRadius = new(4), Margin = new(0, 0, 0, preview.IsMarkdown ? 5 : 0),
                Background = block.Cited ? Theme.Tint(accent, 0.16) : Brushes.Transparent };
            if (block.Cited) cited ??= box;
            stack.Children.Add(box);
        }
        var scroll = Scroller(stack);
        // The cited part starts a third of the way down, with what leads up to it above.
        scroll.Loaded += (_, _) => { if (cited != null) scroll.ScrollToVerticalOffset(cited.TranslatePoint(new(), stack).Y - scroll.ViewportHeight / 3); };
        return Framed(scroll);
    }

    private static void Write(TextBlock target, TextBlockModel block, bool markdown, string[] words, Color accent)
    {
        foreach (var (text, style) in markdown ? InlineMarkdown.Parse(block.Text) : [(block.Text, InlineStyle.Plain)])
        {
            var at = 0;
            foreach (var mark in WordMarks.Find(words, text))
            {
                if (mark.Start < at) continue;
                if (mark.Start > at) target.Inlines.Add(Styled(text[at..mark.Start], style));
                var run = Styled(text[mark.Start..mark.End], style);
                run.Background = Theme.Tint(accent, 0.42);
                target.Inlines.Add(run);
                at = mark.End;
            }
            if (at < text.Length) target.Inlines.Add(Styled(text[at..], style));
        }
    }

    private static Run Styled(string text, InlineStyle style)
    {
        var run = new Run(text);
        if (style.HasFlag(InlineStyle.Bold)) run.FontWeight = FontWeights.SemiBold;
        if (style.HasFlag(InlineStyle.Italic)) run.FontStyle = FontStyles.Italic;
        if (style.HasFlag(InlineStyle.Code)) run.FontFamily = Theme.Mono;
        if (style.HasFlag(InlineStyle.Strike)) run.TextDecorations = TextDecorations.Strikethrough;
        if (style.HasFlag(InlineStyle.Link)) run.Foreground = Theme.Accent;
        return run;
    }

    // MARK: Pages, slides and video

    private static string Version(Suggestion suggestion) => $"version={LassoApi.Escape(suggestion.VersionId)}&snapshot={LassoApi.Escape(suggestion.SnapshotId)}";

    private UIElement Page(Suggestion suggestion, PdfPreview pdf, Color accent, double height)
    {
        var image = new Image { Stretch = Stretch.Uniform, StretchDirection = StretchDirection.DownOnly };
        var scroll = Scroller(image);
        var frame = Framed(Note("Loading page…"));
        async Task Load(CancellationToken token)
        {
            try
            {
                var text = pdf.SelectedText.Length > 0 ? pdf.SelectedText : suggestion.PreviewText ?? "";
                var answer = await api.PostAsync($"api/dependency-objects/{LassoApi.Escape(suggestion.ObjectId ?? suggestion.PassageObjectId)}/page-picture",
                    new { page = pdf.Page, versionId = suggestion.VersionId, snapshotId = suggestion.SnapshotId, text, words = suggestion.MatchedWords,
                        accent = $"#{accent.R:X2}{accent.G:X2}{accent.B:X2}", width = 1040 }, token);
                if (token.IsCancellationRequested || answer.Str("picture") is not { } picture) return;
                image.Source = Bitmap(Convert.FromBase64String(picture));
                frame.Child = scroll;
                scroll.UpdateLayout();
                if (answer.Num("focus") is { } focus) scroll.ScrollToVerticalOffset(focus * image.ActualHeight - height / 3);
            }
            catch (Exception error) when (LassoApi.IsExpected(error) || error is FormatException or NotSupportedException)
            { if (!token.IsCancellationRequested) frame.Child = Note(suggestion.PreviewText ?? "This page couldn’t be shown."); }
        }
        _ = Load(loading.Token);
        return frame;
    }

    private UIElement Slides(Suggestion suggestion, DocumentPreview preview, SlideDeck deck, double height)
    {
        slide = preview.SlideNumber ?? deck.Slides[0].Number;
        var picture = new Border { Child = Note("Loading slide…"), CornerRadius = new(6), ClipToBounds = true };
        var caption = Theme.Text(deck.Label(slide), 11, Theme.Secondary);
        caption.VerticalAlignment = VerticalAlignment.Center;
        async Task Load(int number, CancellationToken token)
        {
            caption.Text = deck.Label(number);
            try
            {
                var bytes = await api.BytesAsync($"api/dependency-objects/{LassoApi.Escape(suggestion.ObjectId)}/slides/{number}?{Version(suggestion)}", token);
                if (!token.IsCancellationRequested && number == slide) picture.Child = new Image { Source = Bitmap(bytes), Stretch = Stretch.Uniform };
            }
            catch (Exception error) when (LassoApi.IsExpected(error) || error is NotSupportedException)
            {
                // With no picture of the slide, its words are still there to check.
                if (token.IsCancellationRequested || number != slide) return;
                picture.Child = number == preview.SlideNumber && preview.Context.Length > 0
                    ? Text(preview with { Blocks = [new("paragraph", preview.Context, Cited: true)] }, suggestion.MatchedWords, Colors.Gray) : Note(deck.Label(number));
            }
        }
        void Turn(int by)
        {
            var index = Array.FindIndex(deck.Slides, entry => entry.Number == slide) + by;
            if (index < 0 || index >= deck.Slides.Length) return;
            slide = deck.Slides[index].Number;
            _ = Load(slide, loading.Token);
        }
        var bar = new DockPanel { Height = 26 };
        var back = Theme.Clickable(Theme.Icon("\uE76B", 11, Theme.Secondary), () => Turn(-1), "Previous slide");
        var next = Theme.Clickable(Theme.Icon("\uE76C", 11, Theme.Secondary), () => Turn(1), "Next slide");
        back.Width = next.Width = 26;
        DockPanel.SetDock(back, Dock.Left);
        DockPanel.SetDock(next, Dock.Right);
        caption.TextAlignment = TextAlignment.Center;
        bar.Children.Add(back);
        bar.Children.Add(next);
        bar.Children.Add(caption);
        var layout = new DockPanel();
        DockPanel.SetDock(bar, Dock.Bottom);
        layout.Children.Add(bar);
        layout.Children.Add(picture);
        layout.MouseWheel += (_, e) => { Turn(e.Delta < 0 ? 1 : -1); e.Handled = true; };
        _ = Load(slide, loading.Token);
        return Framed(layout);
    }

    private UIElement Video(VideoPreview video, double? time)
    {
        var start = TimeSpan.FromSeconds(time ?? video.Start);
        player = new MediaElement { LoadedBehavior = MediaState.Manual, UnloadedBehavior = MediaState.Close, ScrubbingEnabled = true, IsMuted = true, Stretch = Stretch.Uniform };
        var own = player;
        var failed = Note("This video can’t be played here. Open the source to watch it.");
        failed.Visibility = Visibility.Collapsed;
        var button = Theme.Icon("\uE768", 26, Brushes.White);
        var playing = false;
        var layers = new Grid { Background = Brushes.Black, Cursor = Cursors.Hand };
        layers.Children.Add(own);
        layers.Children.Add(button);
        layers.Children.Add(failed);
        own.MediaOpened += (_, _) => own.Position = start;
        own.MediaFailed += (_, _) => { failed.Visibility = Visibility.Visible; button.Visibility = Visibility.Collapsed; };
        // The still frame is the cited moment. A click plays it, with its sound.
        own.Loaded += (_, _) => { own.Play(); own.Pause(); own.Position = start; };
        layers.MouseLeftButtonUp += (_, e) =>
        {
            e.Handled = true;
            playing = !playing;
            own.IsMuted = false;
            if (playing) own.Play(); else own.Pause();
            button.Visibility = playing ? Visibility.Collapsed : Visibility.Visible;
        };
        try { own.Source = new Uri(video.LocalPath, UriKind.Absolute); } catch (UriFormatException) { failed.Visibility = Visibility.Visible; }
        return Framed(layers);
    }

    internal static BitmapSource Bitmap(byte[] bytes)
    {
        var bitmap = new BitmapImage();
        bitmap.BeginInit();
        bitmap.CacheOption = BitmapCacheOption.OnLoad;
        bitmap.StreamSource = new MemoryStream(bytes);
        bitmap.EndInit();
        bitmap.Freeze();
        return bitmap;
    }
}

/// <summary>A plan, drawing or part. A part turns when dragged, and the wheel zooms.</summary>
internal sealed class ModelView : FrameworkElement
{
    private readonly ModelPreview model;
    private readonly bool? shade = LoopLook.Forced;
    private readonly Color accent;
    private ModelCamera? camera;
    private double zoom = 1;
    private Point? dragged;
    /// <summary>The Loop's view of a drawing also moves and zooms, which the card's does not.</summary>
    private readonly bool pans;
    private Vector moved;

    internal void Reset() { camera = null; zoom = 1; moved = new(); InvalidateVisual(); }

    internal ModelView(ModelPreview model, Color accent, bool pans = false)
    {
        this.pans = pans;
        this.model = model;
        this.accent = accent;
        ClipToBounds = true;
        if (model.Orbit != null) Cursor = Cursors.SizeAll;
        MouseWheel += (_, e) =>
        {
            if (model.Orbit == null && !pans) return;
            var (least, most) = model.ZoomRange(ActualWidth, ActualHeight - 44);
            var before = zoom;
            zoom = Math.Clamp(zoom * Math.Pow(1.0015, e.Delta), least, most);
            // What is under the pointer stays under it.
            if (pans) { var from = e.GetPosition(this) - new Point(ActualWidth / 2, ActualHeight / 2); moved = from - (from - moved) * (zoom / before); }
            e.Handled = true;
            InvalidateVisual();
        };
        MouseLeftButtonDown += (_, e) =>
        {
            if (model.Orbit == null && !pans) return;
            e.Handled = true;
            if (e.ClickCount == 2) { Reset(); return; }
            dragged = e.GetPosition(this);
            CaptureMouse();
        };
        MouseMove += (_, e) =>
        {
            if (dragged is not { } from) return;
            var to = e.GetPosition(this);
            if (model.Orbit is not { } orbit || pans && e.RightButton == MouseButtonState.Pressed) { moved += to - from; dragged = to; InvalidateVisual(); return; }
            camera = (camera ?? orbit.Camera).Orbited(-(to.X - from.X) * ModelPreview.RadiansPerPoint, (to.Y - from.Y) * ModelPreview.RadiansPerPoint);
            dragged = to;
            InvalidateVisual();
        };
        MouseLeftButtonUp += (_, _) => { dragged = null; ReleaseMouseCapture(); };
        if (!pans) return;
        MouseRightButtonDown += (_, e) => { e.Handled = true; dragged = e.GetPosition(this); CaptureMouse(); };
        MouseRightButtonUp += (_, _) => { dragged = null; ReleaseMouseCapture(); };
    }

    private static Rect Viewport(Size size) => new(1, 25, Math.Max(1, size.Width - 2), Math.Max(1, size.Height - 50));

    /// <summary>Where the whole drawing lies in a view of this size, which redacted areas are measured in.</summary>
    internal Rect? WholeRect(Size size)
    {
        var view = Viewport(size);
        if (model.Fit(view.Width, view.Height, model.Orbit?.Camera) is not { } fit) return null;
        double x = view.X + view.Width / 2 + (model.Bounds.MinX - fit.Center.X) * fit.Scale, y = view.Y + view.Height / 2 + (fit.Center.Y - model.Bounds.MaxY) * fit.Scale;
        return model.Bounds.Width > 0 && model.Bounds.Height > 0 ? new(x, y, model.Bounds.Width * fit.Scale, model.Bounds.Height * fit.Scale) : null;
    }

    protected override void OnRender(DrawingContext context)
    {
        using var held = LoopLook.As(shade);
        context.DrawRoundedRectangle(Theme.Sunken, new Pen(Theme.Line, 1), new(0, 0, ActualWidth, ActualHeight), 8, 8);
        var pixels = VisualTreeHelper.GetDpi(this).PixelsPerDip;
        FormattedText Words(string text, double size, Brush brush, FontWeight weight, double width = 0)
        {
            var formatted = new FormattedText(text, System.Globalization.CultureInfo.CurrentUICulture, FlowDirection.LeftToRight,
                new(Theme.Font, FontStyles.Normal, weight, FontStretches.Normal), size, brush, pixels);
            if (width > 0) { formatted.MaxTextWidth = width; formatted.MaxLineCount = 1; formatted.Trimming = TextTrimming.CharacterEllipsis; }
            return formatted;
        }
        var width = Math.Max(1, ActualWidth - 22);
        context.DrawText(Words(model.SelectedLabel.Length > 0 ? model.SelectedLabel : "Design model", 11, Theme.Label, FontWeights.SemiBold, width), new(11, 7));
        context.DrawText(Words(model.Caption(camera is { } turned && turned != model.Orbit?.Camera, camera != null || zoom != 1), 10.5, Theme.Secondary, FontWeights.Normal, width), new(11, ActualHeight - 21));
        var view = Viewport(RenderSize);
        // Only a turned part is drawn from another side; zooming alone keeps the view as it came.
        if (model.Fit(view.Width, view.Height, camera ?? model.Orbit?.Camera, zoom) is not { } fit) return;
        Point At(Point2 point) => new Point(view.X + view.Width / 2 + (point.X - fit.Center.X) * fit.Scale, view.Y + view.Height / 2 + (fit.Center.Y - point.Y) * fit.Scale) + moved;
        StreamGeometry Shape(IEnumerable<Point2[]> lines, bool closed)
        {
            var shape = new StreamGeometry { FillRule = FillRule.EvenOdd };
            using (var pen = shape.Open())
                foreach (var line in lines)
                {
                    pen.BeginFigure(At(line[0]), closed, closed);
                    pen.PolyLineTo(line.Skip(1).Select(At).ToArray(), true, true);
                }
            shape.Freeze();
            return shape;
        }
        static Pen Stroke(Brush brush, double thickness) => new(brush, thickness) { LineJoin = PenLineJoin.Round, StartLineCap = PenLineCap.Round, EndLineCap = PenLineCap.Round };

        context.PushClip(new RectangleGeometry(view));
        var drafted = model.Paths.Length + model.Labels.Length > 0;
        var quiet = ((SolidColorBrush)Theme.Label).Color;
        foreach (var selected in new[] { false, true })
            foreach (var element in model.Elements.Where(element => element.Selected == selected))
            {
                var color = selected ? accent : quiet;
                var fill = selected ? 0.24 : drafted ? 0.015 : element.Role == "space" ? 0.035 : 0.10;
                context.DrawGeometry(Theme.Tint(color, fill), Stroke(Theme.Tint(color, selected ? 0.95 : 0.32), selected ? 1.7 : 0.65), Shape(element.Polygons, true));
                context.DrawGeometry(null, Stroke(Theme.Tint(color, selected ? 0.95 : 0.45), selected ? 1.6 : 0.6), Shape(fit.Axes is { } axes ? element.LinesFrom(axes) : element.Lines, false));
            }
        foreach (var path in model.Paths)
            context.DrawGeometry(null, Stroke(Theme.Tint(quiet, 0.8), path.Weight is { } weight ? Math.Clamp(weight * 0.025, 0.5, 2.5) : 0.8), Shape([path.Closed ? [.. path.Points, path.Points[0]] : path.Points], false));
        foreach (var label in model.Labels)
        {
            var height = label.Height * fit.Scale;
            if (!double.IsFinite(height) || height < 0.5) continue;
            var text = Words(label.Text, Math.Clamp(height, 3, 160), Theme.Tint(quiet, 0.9), FontWeights.Normal);
            var anchor = At(label.At);
            context.PushTransform(new TranslateTransform(anchor.X, anchor.Y));
            context.PushTransform(new RotateTransform(-label.Rotation));
            context.PushTransform(new ScaleTransform(label.WidthScale, 1));
            context.DrawText(text, new(label.Align == "middle" ? -text.Width / 2 : label.Align == "end" ? -text.Width : 0,
                label.VerticalAlign switch { "top" => 0, "middle" => -text.Height / 2, "bottom" => -text.Height, _ => -text.Baseline }));
            context.Pop(); context.Pop(); context.Pop();
        }
        if (drafted)
            foreach (var element in model.Elements.Where(element => element.Selected))
                context.DrawGeometry(null, Stroke(Theme.Tint(accent, 0.95), 1.7), Shape(element.Polygons, true));
        context.Pop();
    }
}
