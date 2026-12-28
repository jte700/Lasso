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
using Lasso.Windows.Assist;
using Lasso.Windows.Core;

namespace Lasso.Windows.Ui;

/// <summary>A page as the server drew it, with where its words stand.</summary>
internal sealed record PagePicture(int Page, BitmapSource Picture, PageWord[] Words, int Rotation, Size[] Sizes)
{
    /// <param name="pages">Lays out a Word document or a deck as its marked copy would be.</param>
    internal static async Task<PagePicture> Load(LassoApi api, string objectId, string? versionId, string? snapshotId, int page, bool pages, CancellationToken token)
    {
        var answer = await api.PostAsync($"api/dependency-objects/{LassoApi.Escape(objectId)}/page-picture", new { page, versionId, snapshotId, width = 1400, layout = true, pages }, token, pages ? 180 : 60);
        var sizes = answer.Items("sizes").Select(size => size.EnumerateArray().Select(side => side.GetDouble()).ToArray()).Where(size => size.Length == 2).Select(size => new Size(size[0], size[1])).ToArray();
        return new(answer.Int("page") ?? page, PreviewPane.Bitmap(Convert.FromBase64String(answer.Str("picture") ?? "")), PageWord.Parse(answer), answer.Int("rotation") ?? 0,
            sizes.Length > 0 ? sizes : [new Size(answer.Num("width") ?? 612, answer.Num("height") ?? 792)]);
    }
}

/// <summary>Pages one under another, each drawn as it comes into view. Whoever shows them draws over them and answers the pointer.</summary>
internal sealed class PageView : FrameworkElement, IDisposable
{
    private const double Gap = 10, Side = 10;
    private readonly bool? shade = LoopLook.Forced;
    private readonly Func<int, CancellationToken, Task<PagePicture>> load;
    private readonly Dictionary<int, PagePicture> pictures = [];
    private readonly Dictionary<int, string> problems = [];
    private readonly CancellationTokenSource closing = new();
    private readonly int[] numbers;
    private Size[] sizes = [];
    private double[] tops = [0];
    private double laidOut;
    private bool loading, dragging;

    internal ScrollViewer Scroll { get; }
    internal event Action<DrawingContext, int, Rect>? Overlay;
    /// <summary>A page number, a point on it from 0 to 1, and how many clicks.</summary>
    internal event Action<int, Point, int>? Pressed;
    internal event Action<int, Point>? Dragged;
    internal event Action? Released, Loaded2;
    internal event Action<string>? Failed;

    /// <param name="only">The page numbers to show, such as a deck's slides, or none for all there are.</param>
    internal PageView(Func<int, CancellationToken, Task<PagePicture>> load, int[]? only = null, double? aspect = null)
    {
        this.load = load;
        numbers = only ?? [];
        if (only != null && aspect is { } shape) sizes = only.Select(_ => new Size(960, 960 / shape)).ToArray();
        Scroll = new ScrollViewer { Content = this, VerticalScrollBarVisibility = ScrollBarVisibility.Auto, HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled, Focusable = false };
        Scroll.ScrollChanged += (_, _) => { InvalidateVisual(); _ = LoadVisible(); };
        VerticalAlignment = VerticalAlignment.Top;
    }

    internal PagePicture? Page(int number) => pictures.GetValueOrDefault(number);
    internal IEnumerable<PagePicture> Pages => pictures.Values.OrderBy(page => page.Page);
    private int NumberAt(int index) => numbers.Length > 0 ? numbers[index] : index + 1;
    private int IndexOf(int number) => numbers.Length > 0 ? Array.IndexOf(numbers, number) : number - 1;

    /// <summary>Opens on a page, and answers with it once it is drawn.</summary>
    internal async Task<PagePicture?> Open(int number)
    {
        var page = await Fetch(number);
        if (page != null && sizes.Length == 0) { sizes = page.Sizes; laidOut = 0; InvalidateMeasure(); Scroll.UpdateLayout(); }
        if (page != null) Reveal(page.Page, 0);
        InvalidateVisual();
        _ = LoadVisible();
        return page;
    }

    internal async Task<PagePicture?> Fetch(int number)
    {
        if (pictures.TryGetValue(number, out var known)) return known;
        try
        {
            var page = await load(number, closing.Token);
            if (closing.IsCancellationRequested) return null;
            pictures[page.Page] = page;
            InvalidateVisual();
            Loaded2?.Invoke();
            return page;
        }
        catch (Exception error) when (LassoApi.IsExpected(error) || error is NotSupportedException or FormatException)
        {
            if (closing.IsCancellationRequested) return null;
            problems[number] = error is ApiException ? error.Message : "This page couldn’t be drawn.";
            if (pictures.Count == 0) Failed?.Invoke(problems[number]);
            InvalidateVisual();
            return null;
        }
    }

    private async Task LoadVisible()
    {
        if (loading || sizes.Length == 0) return;
        loading = true;
        try
        {
            while (!closing.IsCancellationRequested)
            {
                double top = Scroll.VerticalOffset, bottom = top + Scroll.ViewportHeight;
                var wanted = Enumerable.Range(0, sizes.Length).Where(index => index + 1 < tops.Length && tops[index + 1] > top - 60 && tops[index] < bottom + 200)
                    .Select(NumberAt).Where(number => !pictures.ContainsKey(number) && !problems.ContainsKey(number)).ToArray();
                if (wanted.Length == 0) break;
                await Fetch(wanted[0]);
            }
        }
        finally { loading = false; }
    }

    protected override Size MeasureOverride(Size available)
    {
        var width = double.IsFinite(available.Width) ? available.Width : 600;
        laidOut = width;
        var widest = sizes.Select(size => size.Width).DefaultIfEmpty(1).Max();
        tops = new double[sizes.Length + 1];
        tops[0] = Gap;
        for (var i = 0; i < sizes.Length; i++) tops[i + 1] = tops[i] + sizes[i].Height * (width - Side * 2) / widest + Gap;
        return new(width, Math.Max(tops[^1], double.IsFinite(available.Height) ? available.Height : 0));
    }

    internal Rect? RectOf(int number)
    {
        var index = IndexOf(number);
        if (index < 0 || index + 1 >= tops.Length) return null;
        var widest = sizes.Max(size => size.Width);
        var width = sizes[index].Width * (laidOut - Side * 2) / widest;
        return new((laidOut - width) / 2, tops[index], Math.Max(1, width), Math.Max(1, tops[index + 1] - tops[index] - Gap));
    }

    internal void Reveal(int number, double y, double lead = 0)
    {
        Scroll.UpdateLayout();
        if (RectOf(number) is { } rect) Scroll.ScrollToVerticalOffset(Math.Max(0, rect.Top + rect.Height * y - Math.Max(Gap, Scroll.ViewportHeight * lead)));
    }

    protected override void OnRender(DrawingContext drawing)
    {
        using var held = LoopLook.As(shade);
        double top = Scroll.VerticalOffset, height = Math.Max(1, Scroll.ViewportHeight);
        drawing.DrawRectangle(Theme.Window, null, new(0, top, ActualWidth, height));
        for (var index = 0; index < sizes.Length && index + 1 < tops.Length; index++)
        {
            if (tops[index + 1] < top || tops[index] > top + height) continue;
            var number = NumberAt(index);
            if (RectOf(number) is not { } rect) continue;
            if (pictures.TryGetValue(number, out var page)) drawing.DrawImage(page.Picture, rect);
            else
            {
                drawing.DrawRectangle(Brushes.White, null, rect);
                var note = new FormattedText(problems.GetValueOrDefault(number) ?? "Loading…", System.Globalization.CultureInfo.CurrentUICulture, FlowDirection.LeftToRight, new Typeface(Theme.Font, FontStyles.Normal, FontWeights.Normal, FontStretches.Normal), 12, Brushes.Gray, 1)
                { MaxTextWidth = Math.Max(20, rect.Width - 40), TextAlignment = TextAlignment.Center };
                drawing.DrawText(note, new(rect.X + 20, rect.Y + rect.Height / 2 - note.Height / 2));
            }
            drawing.DrawRectangle(null, new Pen(Theme.Line, 1), rect);
            drawing.PushClip(new RectangleGeometry(rect));
            Overlay?.Invoke(drawing, number, rect);
            drawing.Pop();
        }
    }

    private (int Page, Point Point)? At(Point point)
    {
        if (sizes.Length == 0) return null;
        var index = 0;
        while (index + 2 < tops.Length && tops[index + 1] - Gap / 2 < point.Y) index++;
        var number = NumberAt(index);
        return RectOf(number) is { } rect ? (number, new(Math.Clamp((point.X - rect.X) / rect.Width, 0, 1), Math.Clamp((point.Y - rect.Y) / rect.Height, 0, 1))) : null;
    }

    protected override void OnMouseLeftButtonDown(MouseButtonEventArgs e)
    {
        if (Pressed == null || At(e.GetPosition(this)) is not { } at || !pictures.ContainsKey(at.Page)) return;
        e.Handled = true;
        dragging = true;
        CaptureMouse();
        Pressed(at.Page, at.Point, e.ClickCount);
        InvalidateVisual();
    }

    protected override void OnMouseMove(MouseEventArgs e)
    {
        if (!dragging || !IsMouseCaptured || At(e.GetPosition(this)) is not { } at) return;
        var view = e.GetPosition(Scroll);
        if (view.Y > Scroll.ViewportHeight) Scroll.LineDown(); else if (view.Y < 0) Scroll.LineUp();
        Dragged?.Invoke(at.Page, at.Point);
        InvalidateVisual();
    }

    protected override void OnMouseLeftButtonUp(MouseButtonEventArgs e) { if (!dragging) return; e.Handled = true; ReleaseMouseCapture(); }
    protected override void OnLostMouseCapture(MouseEventArgs e) { if (!dragging) return; dragging = false; Released?.Invoke(); InvalidateVisual(); }
    public void Dispose() => closing.Cancel();
}
