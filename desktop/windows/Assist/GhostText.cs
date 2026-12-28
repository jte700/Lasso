using System;
using System.Globalization;
using System.Windows;
using System.Windows.Media;
using System.Windows.Media.Animation;
using Lasso.Windows.Core;
using Lasso.Windows.Ui;

namespace Lasso.Windows.Assist;

/// <summary>How the text at the caret looks in the app being typed in.</summary>
internal sealed record HostStyle(string? Font, double Points, bool Bold, bool Italic, int? Ink, Rect Tail, Rect Field);

/// <summary>What Tab would write after the caret, shown grey in the app's own type. Mirrors GhostTextOverlay.swift.</summary>
internal sealed class GhostText : FloatingPanel
{
    private sealed class Line : FrameworkElement
    {
        public FormattedText? Words, Key;

        protected override Size MeasureOverride(Size available) => Words == null ? new() : new(Words.WidthIncludingTrailingWhitespace + 12 + Key!.Width + 12, Words.Height);
        protected override void OnRender(DrawingContext drawing)
        {
            if (Words == null || Key == null) return;
            drawing.DrawText(Words, new(0, 0));
            var height = Math.Clamp(Words.Height * 0.82, 13, 22);
            var box = new Rect(Words.WidthIncludingTrailingWhitespace + 6, (Words.Height - height) / 2, Key.Width + 10, height);
            drawing.DrawRoundedRectangle(Theme.Card, new Pen(Theme.Outline, 1), box, 4, 4);
            drawing.DrawText(Key, new(box.X + 5, box.Y + (height - Key.Height) / 2));
        }
    }
    private readonly Line line = new();
    private (string Text, Rect Caret, string Editor)? offered;

    internal GhostText() : base(clickThrough: true) => Content = line;

    internal async void Offer(string rest, AutomationReader.Snapshot field, Rect caret, AutomationReader reader)
    {
        var wanted = (rest, caret, field.Editor);
        if (offered == wanted) return;
        offered = wanted;
        // Words after the caret on its line would be written over.
        foreach (var unit in field.After) { if (TypedAhead.IsNewline(unit)) break; if (!char.IsWhiteSpace(unit)) { Conceal(); return; } }
        var typed = field.Before[(field.Before.LastIndexOfAny(['\n', '\r', '\u000B', '\u2028']) + 1)..];
        var tail = typed.Length > 16 ? typed[^16..] : typed;
        var style = await reader.StyleAsync(field, tail.Length);
        if (offered != wanted) return;
        if (style == null) { Conceal(); return; }
        var scale = ScaleAt(caret);
        var face = new Typeface(new FontFamily(style.Font is { Length: > 0 } name ? name : "Segoe UI"), style.Italic ? FontStyles.Italic : FontStyles.Normal,
            style.Bold ? FontWeights.Bold : FontWeights.Normal, FontStretches.Normal);
        FormattedText Shape(string text, double size, Brush ink) => new(text, CultureInfo.CurrentUICulture, FlowDirection.LeftToRight, face, size, ink, scale);
        var points = style.Points is > 4 and < 200 ? style.Points * 96 / 72 : caret.Height / scale / 1.33;
        // The app may be zoomed, so the typed words are measured to find the size they are really drawn at.
        if (tail.Trim().Length > 1 && !style.Tail.IsEmpty && style.Tail.Height < caret.Height * 1.6 && Shape(tail, points, Brushes.Gray).WidthIncludingTrailingWhitespace is > 1 and var width)
            points = Math.Clamp(points * (style.Tail.Width / scale) / width, points * 0.4, points * 5);
        var room = (Math.Min(style.Field.IsEmpty ? double.MaxValue : style.Field.Right, WorkArea(caret).Right) - caret.Left) / scale - 50;
        if (GhostLayout.Fit(rest, room, text => Shape(text, points, Brushes.Gray).WidthIncludingTrailingWhitespace) is not { } shown) { Conceal(); return; }
        // Half the strength of the text's own colour, in whatever theme the app uses.
        var ink = style.Ink is { } value ? Color.FromRgb((byte)value, (byte)(value >> 8), (byte)(value >> 16)) : Color.FromRgb(128, 128, 128);
        line.Words = Shape(shown, points, Theme.Tint(ink, 0.5));
        line.Key = new("Tab", CultureInfo.CurrentUICulture, FlowDirection.LeftToRight, new Typeface(Theme.Font, FontStyles.Normal, FontWeights.Medium, FontStretches.Normal), Math.Clamp(points * 0.66, 9, 12), Theme.Secondary, scale);
        line.InvalidateMeasure();
        line.InvalidateVisual();
        line.Measure(new(double.PositiveInfinity, double.PositiveInfinity));
        var size = line.DesiredSize;
        PlaceAt(caret.Left + 1, caret.Top + (caret.Height - size.Height * scale) / 2, new(size.Width * scale, size.Height * scale));
        if (IsVisible) return;
        Show();
        if (!Theme.ReducesMotion) BeginAnimation(OpacityProperty, new DoubleAnimation(0, 1, TimeSpan.FromMilliseconds(140)));
    }

    private void Conceal() { if (IsVisible) Hide(); }
    internal void Withdraw() { offered = null; Conceal(); }
}
