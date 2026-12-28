using System;
using System.Collections.Generic;
using System.Linq;
using System.Windows;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using Lasso.Windows.Core;

namespace Lasso.Windows.Ui;

/// <summary>How a covered part looks before it is shared: blurred over its own picture, or blanked.</summary>
internal static class Covers
{
    internal static Brush Blank => Theme.Solid(0xFF111111);
    internal static Brush Frost => Theme.IsDark ? Theme.Solid(0xFF5A5A5A) : Theme.Solid(0xFFC9CDD2);

    /// <summary>A picture shrunk so far that stretching it back leaves only colours.</summary>
    internal static BitmapSource Shrink(BitmapSource picture)
    {
        var scale = Math.Min(1, 36.0 / Math.Max(1, Math.Max(picture.PixelWidth, picture.PixelHeight)));
        var small = new TransformedBitmap(picture, new ScaleTransform(Math.Max(scale, 1.0 / picture.PixelWidth), Math.Max(scale, 1.0 / picture.PixelHeight)));
        small.Freeze();
        return small;
    }

    internal static void Draw(DrawingContext drawing, Rect area, bool blank, BitmapSource? shrunk, Rect picture)
    {
        if (blank) { drawing.DrawRectangle(Blank, null, area); return; }
        if (shrunk == null) { drawing.DrawRectangle(Frost, null, area); return; }
        drawing.PushClip(new RectangleGeometry(area));
        drawing.DrawImage(shrunk, picture);
        drawing.Pop();
        drawing.DrawRectangle(null, new Pen(Theme.Tint(Colors.Gray, 0.6), 1), area);
    }
}

/// <summary>Lies over a picture or a drawing to cover areas of it. Points are parts of 0 to 1 of what is under it.</summary>
internal sealed class AreaCanvas : FrameworkElement
{
    private const double Least = 3;
    private readonly Func<Size, Rect?> place;
    private readonly BitmapSource? shrunk;
    private Point? start;

    internal IReadOnlyList<ShareMask> Masks { get; set; } = [];
    internal event Action<Point>? Pressed;
    /// <summary>The corners of a drag, or null while it is too small to cover anything.</summary>
    internal event Action<(Point From, Point To)?>? Dragged;
    internal event Action? Released;

    internal AreaCanvas(Func<Size, Rect?> place, BitmapSource? picture = null)
    {
        this.place = place;
        shrunk = picture == null ? null : Covers.Shrink(picture);
        Cursor = Cursors.Cross;
    }

    private Point Normal(Point point, Rect frame) => new(Math.Clamp((point.X - frame.X) / frame.Width, 0, 1), Math.Clamp((point.Y - frame.Y) / frame.Height, 0, 1));

    protected override void OnRender(DrawingContext drawing)
    {
        drawing.DrawRectangle(Brushes.Transparent, null, new(RenderSize));
        if (place(RenderSize) is not { Width: > 0, Height: > 0 } frame) return;
        foreach (var mask in Masks) Covers.Draw(drawing, new(frame.X + mask.X * frame.Width, frame.Y + mask.Y * frame.Height, mask.Width * frame.Width, mask.Height * frame.Height), mask.Blank, shrunk, frame);
    }

    protected override void OnMouseLeftButtonDown(MouseButtonEventArgs e)
    {
        var point = e.GetPosition(this);
        if (Pressed == null || place(RenderSize) is not { } frame || !frame.Contains(point)) return;
        e.Handled = true;
        start = point;
        CaptureMouse();
        Pressed(Normal(point, frame));
    }

    protected override void OnMouseMove(MouseEventArgs e)
    {
        if (start is not { } from || !IsMouseCaptured || place(RenderSize) is not { } frame) return;
        var to = e.GetPosition(this);
        to = new(Math.Clamp(to.X, frame.Left, frame.Right), Math.Clamp(to.Y, frame.Top, frame.Bottom));
        Dragged?.Invoke(Math.Abs(to.X - from.X) < Least || Math.Abs(to.Y - from.Y) < Least ? null : (Normal(from, frame), Normal(to, frame)));
    }

    protected override void OnMouseLeftButtonUp(MouseButtonEventArgs e) { if (start == null) return; e.Handled = true; ReleaseMouseCapture(); }
    protected override void OnLostMouseCapture(MouseEventArgs e) { if (start == null) return; start = null; Released?.Invoke(); }
}
