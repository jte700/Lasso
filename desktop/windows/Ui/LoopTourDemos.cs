using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Windows;
using System.Windows.Media;
using Lasso.Windows.Core;
using static Lasso.Windows.Core.DemoTime.Curve;

namespace Lasso.Windows.Ui;

/// <summary>The tour's light look.</summary>
internal static class TourLook
{
    internal static readonly Color InkColor = Color.FromRgb(0x1B, 0x1F, 0x17), Blue = Color.FromRgb(0x2A, 0x6D, 0xB0), Green = Color.FromRgb(0x3E, 0x7D, 0x3A), Sky = Color.FromRgb(0xCF, 0xE4, 0xF7);
    internal static readonly Brush Card = Brushes.White, Ink = Theme.Solid(0xFF1B1F17), Ink2 = Theme.Solid(0xA81B1F17), Ink3 = Theme.Solid(0x701B1F17), Line = Theme.Solid(0x171B1F17), Chip = Theme.Solid(0x0F1B1F17), Panel = Theme.Solid(0xFFF2F0EA);
    internal static Brush Of(TourTone tone) => tone switch { TourTone.Blue => Theme.Solid(0xFF2A6DB0), TourTone.Rope => Theme.Solid(0xFFA0782E), TourTone.Terracotta => Theme.Solid(0xFFC0583A), _ => Theme.Solid(0xFF3E7D3A) };
}

/// <summary>
/// The tour's demos, drawn on a 400 by 250 canvas scaled to the card and worked out frame by frame from the moment
/// in their loop. Mirrors LoopTourDemos and LoopTourWritingDemos.
/// </summary>
internal sealed class LoopTourDemo : FrameworkElement
{
    private const double Wide = 400, Tall = 250, TextX = 30, TextSize = 13;
    private static readonly double[] LineY = [76, 102];
    private static readonly Rect Document = new(10, 10, 380, 230);
    private readonly int step;
    private readonly Dictionary<Color, SolidColorBrush> brushes = [];
    private DrawingContext pen = null!;
    private DemoTime time;
    private double dpi = 1;

    internal LoopTourDemo(int step) { this.step = step; IsHitTestVisible = false; System.Windows.Automation.AutomationProperties.SetName(this, TourStep.All[step].Header); }
    internal void Show(DemoTime moment) { time = moment; InvalidateVisual(); }

    protected override void OnRender(DrawingContext drawing)
    {
        if (time.Loop <= 0 || ActualWidth < 10 || ActualHeight < 10) return;
        (pen, dpi) = (drawing, VisualTreeHelper.GetDpi(this).PixelsPerDip);
        var scale = Math.Min(ActualWidth / Wide, ActualHeight / Tall);
        drawing.PushTransform(new MatrixTransform(scale, 0, 0, scale, (ActualWidth - Wide * scale) / 2, (ActualHeight - Tall * scale) / 2));
        Faded(time.Fade, () => { if (step == 1) Folders(); else if (step == 2) Writing(); else if (step == 3) Sharing(); });
        drawing.Pop();
    }

    // MARK: Pieces

    private Brush Paint(Color color, double opacity = 1)
    {
        color.A = (byte)Math.Round(Math.Clamp(opacity, 0, 1) * 255);
        if (brushes.TryGetValue(color, out var known)) return known;
        var brush = new SolidColorBrush(color);
        brush.Freeze();
        return brushes[color] = brush;
    }
    private void Faded(double opacity, Action draw) { if (opacity <= 0.001) return; if (opacity < 0.999) pen.PushOpacity(opacity); draw(); if (opacity < 0.999) pen.Pop(); }
    private void Scaled(double by, Point about, Action draw) { if (by <= 0.001) return; pen.PushTransform(new ScaleTransform(by, by, about.X, about.Y)); draw(); pen.Pop(); }
    private void Box(Rect rect, double radius, Brush? fill, Brush? edge = null, double width = 1) => pen.DrawRoundedRectangle(fill, edge == null ? null : new Pen(edge, width), rect, radius, radius);
    private void Shadow(Rect rect, double radius, double depth, double spread = 10)
    {
        for (var ring = 5; ring > 0; ring--) { var out_ = spread * ring / 5; var around = rect; around.Inflate(out_, out_); around.Offset(0, spread * 0.4); Box(around, radius + out_, Paint(Colors.Black, depth / 7)); }
    }
    private FormattedText Words(string text, double size, Brush ink, FontWeight? weight = null, double most = 0)
    {
        var words = new FormattedText(text, CultureInfo.CurrentUICulture, FlowDirection.LeftToRight, new(Theme.Font, FontStyles.Normal, weight ?? FontWeights.Normal, FontStretches.Normal), size, ink, null, TextFormattingMode.Ideal, dpi);
        if (most > 0) (words.MaxTextWidth, words.MaxLineCount, words.Trimming) = (most, 1, TextTrimming.CharacterEllipsis);
        return words;
    }
    /// <summary>Text with its middle on a line, from the left, the middle or the right.</summary>
    private double Say(string text, double x, double middle, double size, Brush ink, FontWeight? weight = null, double align = 0, double most = 0) { var words = Words(text, size, ink, weight, most); pen.DrawText(words, new(x - words.Width * align, middle - words.Height / 2)); return words.WidthIncludingTrailingWhitespace; }
    private double Measure(string text, double size, FontWeight? weight = null) => Math.Ceiling(Words(text, size, TourLook.Ink, weight).WidthIncludingTrailingWhitespace);
    private void Icon(string file, double x, double y, double size) { if (TypeIcon.For(LoopFormat.Extension(file)) is { } picture) pen.DrawImage(picture, new(x, y, size, size)); }
    private void Tick(Point middle, double size, Brush ink, double width)
    {
        var line = new Pen(ink, width) { StartLineCap = PenLineCap.Round, EndLineCap = PenLineCap.Round };
        Point a = new(middle.X - size * 0.45, middle.Y + size * 0.02), b = new(middle.X - size * 0.1, middle.Y + size * 0.36), c = new(middle.X + size * 0.48, middle.Y - size * 0.34);
        pen.DrawLine(line, a, b);
        pen.DrawLine(line, b, c);
    }

    /// <summary>A small app window with its title and the buttons Windows puts on it.</summary>
    private void Frame(Rect rect, string title)
    {
        Shadow(rect, 9, 0.10);
        Box(rect, 9, Brushes.White, TourLook.Line);
        Say(title, rect.X + 11, rect.Y + 12, 10.5, TourLook.Ink3, FontWeights.Medium);
        CaptionButtons(rect.Right - 12, rect.Y + 12);
        pen.DrawRectangle(TourLook.Line, null, new(rect.X, rect.Y + 24, rect.Width, 1));
    }
    private void CaptionButtons(double right, double middle)
    {
        var line = new Pen(TourLook.Ink3, 0.9);
        pen.DrawLine(line, new(right - 6, middle - 3), new(right, middle + 3));
        pen.DrawLine(line, new(right - 6, middle + 3), new(right, middle - 3));
        pen.DrawRectangle(null, line, new(right - 23, middle - 3, 6, 6));
        pen.DrawLine(line, new(right - 40, middle), new(right - 34, middle));
    }

    /// <summary>The arrow a demo is driven with, and a ring where it clicks.</summary>
    private void Pointer((double X, double Y) at, double[] clicks, double opacity) => Faded(opacity, () =>
    {
        foreach (var click in clicks) if (time.Ramp(click, click + 0.4, Out) is > 0 and < 1 and var ring) pen.DrawEllipse(null, new(Paint(TourLook.Blue, 0.5 * (1 - ring)), 2), new(at.X, at.Y), 17 * (0.3 + ring), 17 * (0.3 + ring));
        const double w = 13, h = 19;
        var arrow = new StreamGeometry();
        using (var path = arrow.Open())
        {
            path.BeginFigure(new(0, 0), true, true);
            path.PolyLineTo([new(0, h * 0.78), new(w * 0.3, h * 0.6), new(w * 0.5, h), new(w * 0.68, h * 0.92), new(w * 0.48, h * 0.53), new(w, h * 0.53)], true, true);
        }
        pen.PushTransform(new TranslateTransform(at.X, at.Y));
        Scaled(clicks.Any(click => time.Press(click, 0.14) > 0) ? 0.86 : 1, new(0, 0), () => pen.DrawGeometry(Brushes.White, new(Brushes.Black, 1.2), arrow));
        pen.Pop();
    });

    // MARK: Choosing folders

    private static readonly (string Name, uint Color)[] FolderNames = [("Harbor Bridge", 0xFF4F8FD6), ("Lease Review", 0xFFD39A3F), ("Field Notes", 0xFF6E9A5C), ("Site Photos", 0xFFB06A54)];
    private static readonly string[] FileNames = ["Span loads.xlsx", "Bearing detail.pdf", "Deck model.step", "Lease 4B.docx", "Site plan.dxf", "Review.pptx"];
    private static readonly double[] Ticks = [0.85, 1.45, 2.05];
    private static readonly DemoPath FolderPath = new((0, 330, 230), (0.25, 330, 230), (0.75, 31, 70), (1.0, 31, 70), (1.35, 31, 104), (1.6, 31, 104), (1.95, 31, 138), (2.2, 31, 138), (2.7, 156, 216), (3.0, 156, 216), (3.6, 395, 245));

    private void Folders()
    {
        const double add = 2.8, read = 3.1, ready = 6.9;
        var chooser = new Rect(14, 14, 180, 222);
        Frame(chooser, "Choose folders");
        for (var index = 0; index < FolderNames.Length; index++)
        {
            var tick = index < Ticks.Length ? time.Ramp(Ticks[index], Ticks[index] + 0.3, Back) : 0;
            var row = new Rect(chooser.X + 6, chooser.Y + 31 + index * 34, 168, 30);
            Box(row, 7, Paint(TourLook.Blue, 0.08 * Math.Min(1, tick)));
            var middle = row.Y + 15;
            var spot = new Point(row.X + 18, middle);
            pen.DrawEllipse(null, new(Paint(TourLook.InkColor, 0.25), 1.2), spot, 7.4, 7.4);
            Scaled(tick, spot, () => { pen.DrawEllipse(Paint(TourLook.Blue), null, spot, 8, 8); Tick(spot, 8, Brushes.White, 1.7); });
            var color = Theme.Solid(FolderNames[index].Color);
            Box(new(row.X + 34, middle - 5, 7, 4), 1.5, color);
            Box(new(row.X + 34, middle - 3.5, 14, 9.5), 2, color);
            Say(FolderNames[index].Name, row.X + 56, middle, 12, TourLook.Ink, FontWeights.Medium);
        }
        var button = new Rect(chooser.Right - 72, chooser.Bottom - 34, 58, 24);
        Scaled(1 - 0.08 * time.Press(add), new(button.X + 29, button.Y + 12), () => { Box(button, 12, Paint(TourLook.InkColor, time.T >= Ticks[0] ? 1 : 0.3)); Say("Add 3", button.X + 29, button.Y + 12, 11, Brushes.White, FontWeights.SemiBold, 0.5); });

        var library = new Rect(208, 14, 178, 222);
        Frame(library, "Lasso library");
        var count = (int)Math.Round(128 * time.Ramp(read, ready - 0.2, Out));
        Say($"{count} files", library.X + 10, library.Y + 42, 11.5, TourLook.Ink, FontWeights.SemiBold);
        if (time.T >= ready)
        {
            var pill = new Rect(library.Right - 52, library.Y + 33, 42, 18);
            Scaled(time.Ramp(ready, ready + 0.3, Back), new(pill.X + 21, pill.Y + 9), () => { Box(pill, 9, Paint(TourLook.Green, 0.12)); Say("Ready", pill.X + 21, pill.Y + 9, 9.5, Paint(TourLook.Green), FontWeights.Medium, 0.5); });
        }
        else if (time.T >= read) Say("Reading", library.Right - 10, library.Y + 42, 9.5, TourLook.Ink3, align: 1);
        if (time.T < read) Say("Nothing here yet", library.X + 89, library.Y + 130, 11, TourLook.Ink3, align: 0.5);
        else for (var index = 0; index < FileNames.Length; index++)
        {
            var appear = read + 0.1 + index * 0.5;
            double shown = time.Ramp(appear, appear + 0.3, Out), filled = time.Ramp(appear + 0.1, appear + 0.9, Linear), done = time.Ramp(appear + 0.9, appear + 1.15, Back), middle = library.Y + 69.5 + index * 27 + 8 * (1 - shown);
            var name = FileNames[index];
            Faded(shown, () =>
            {
                Icon(name, library.X + 10, middle - 7, 14);
                Say(name, library.X + 31, middle, 11, TourLook.Ink, most: 100);
                Faded(1 - done, () => { Box(new(library.Right - 38, middle - 1.5, 28, 3), 1.5, TourLook.Line); if (filled > 0) Box(new(library.Right - 38, middle - 1.5, 28 * filled, 3), 1.5, Paint(TourLook.Blue)); });
                var spot = new Point(library.Right - 24, middle);
                Scaled(done, spot, () => { pen.DrawEllipse(Paint(TourLook.Green), null, spot, 5.5, 5.5); Tick(spot, 5.5, Brushes.White, 1.3); });
            });
        }
        Pointer(FolderPath.Point(time), [.. Ticks, add], 1 - time.Ramp(3.3, 3.6));
    }

    // MARK: Writing

    private sealed record Sentence(string Typed, string Accepted, string File, (string File, string Value, string Place)[] Offers, double From, double To, double Offered, double Tab);
    private static readonly Sentence[] Sentences =
    [
        new("The main span is ", "184 m", "deck-loads.xlsx", [("deck-loads.xlsx", "184 m", "span_m, G7"), ("summary.md", "184 metres", "Findings"), ("General arrangement.pdf", "Main span 184 m", "p. 3")], 0.5, 1.5, 2.0, 3.45),
        new("The design live load is ", "9.4 kN/m", "summary.md", [("summary.md", "9.4 kN/m", "Methods"), ("loads.xlsx", "9.4", "live_kN, B12"), ("Design basis.pdf", "Live load 9.4 kN/m", "p. 7")], 4.2, 5.4, 5.8, 7.05),
    ];

    private void Paper()
    {
        Frame(Document, "Bridge memo.docx");
        Box(new(TextX, 55, 300, 6), 3, Paint(TourLook.InkColor, 0.08));
        Box(new(TextX, 69, 210, 6), 3, Paint(TourLook.InkColor, 0.08));
    }
    /// <summary>Words written from a source, drawn as a pill with the source's type.</summary>
    private double Pill(string text, string file, double x, double middle, double dark = 0)
    {
        var width = Measure(text, TextSize, FontWeights.Medium) + 25;
        var pill = new Rect(x + 1, middle - 9, width - 2, 18);
        Box(pill, 5, Paint(TourLook.Sky, 0.75 + 0.25 * dark), Paint(TourLook.Blue, 0.35 + 0.4 * dark));
        Icon(file, x + 6, middle - 5.5, 11);
        Say(text, x + 20, middle, TextSize, TourLook.Ink, FontWeights.Medium);
        return width;
    }

    private void Writing()
    {
        Paper();
        var current = time.T < Sentences[1].From - 0.3 ? 0 : 1;
        // The line being written is drawn last, so its card lies over the other.
        foreach (var index in new[] { 1 - current, current })
        {
            var each = Sentences[index];
            double middle = LineY[index] + 22, typing = time.Ramp(each.From, each.To, Linear), offered = time.Span(each.Offered, each.Tab + 0.15, 0.15), accepted = time.Ramp(each.Tab + 0.12, each.Tab + 0.42, Back);
            var x = TextX + Say(each.Typed[..(int)(each.Typed.Length * typing)], TextX, middle, TextSize, TourLook.Ink);
            var at = x;
            if (accepted > 0) { Scaled(Math.Min(1.15, accepted), new(x, middle), () => Pill(each.Accepted, each.File, at, middle)); x += Measure(each.Accepted, TextSize, FontWeights.Medium) + 25; }
            else if (offered > 0) Say(each.Accepted, x, middle, TextSize, Paint(TourLook.InkColor, 0.32 * offered));
            if (accepted > 0.5 && time.T >= each.Tab + 0.5) x += Say(".", x, middle, TextSize, TourLook.Ink);
            var types = time.T >= each.From && time.T <= each.To;
            if (index == current && (types || (int)(time.T * 2.4) % 2 == 0)) pen.DrawRectangle(Paint(TourLook.Blue), null, new(x + 1, middle - 8, 1.5, 16));
            Faded(offered, () => Scaled(0.94 + 0.06 * offered, new(at - 14, middle + 15), () => Offers(each.Offers, new(at - 14, middle + 15), time.Press(each.Tab))));
        }
        Faded(Sentences.Max(each => time.Span(each.Tab - 0.5, each.Tab + 0.5, 0.18)), () =>
        {
            var pressed = Sentences.Max(each => time.Press(each.Tab));
            var key = new Rect(322, 200 + 2 * pressed, 54, 32);
            Box(new(key.X, key.Y + 3 - 2 * pressed, key.Width, key.Height), 8, Paint(Colors.Black, 0.18 * (1 - pressed * 0.7)));
            Box(key, 8, Brushes.White, TourLook.Line);
            Say("Tab", key.X + 27, key.Y + 16, 12, TourLook.Ink, FontWeights.Medium, 0.5);
        });
    }

    private void Offers((string File, string Value, string Place)[] offers, Point at, double tab)
    {
        var card = new Rect(at.X, at.Y, 222, 120);
        Shadow(card, 11, 0.3, 9);
        Box(card, 11, Theme.Solid(0xFF1E1E1C));
        for (var index = 0; index < offers.Length; index++)
        {
            var row = new Rect(card.X + 4, card.Y + 4 + index * 30, 214, 30);
            if (index == 0) Box(row, 7, Paint(Colors.White, 0.11));
            Icon(offers[index].File, row.X + 8, row.Y + 8, 14);
            Say(offers[index].Value, row.X + 29, row.Y + 10, 11.5, Brushes.White, FontWeights.Medium);
            Say($"{offers[index].File} · {offers[index].Place}", row.X + 29, row.Y + 22.5, 9, Paint(Colors.White, 0.5), most: 180);
        }
        var foot = card.Y + 105;
        var x = card.X + 12;
        void Key(string name, double pressed) { var width = Measure(name, 8.5, FontWeights.Medium) + 8; Box(new(x, foot - 7, width, 14), 3.5, Paint(Colors.White, 0.14 + 0.3 * pressed)); Say(name, x + width / 2, foot, 8.5, Paint(Colors.White, 0.85), FontWeights.Medium, 0.5); x += width + 5; }
        Key("Tab", tab);
        x += Say("Insert", x, foot, 9, Paint(Colors.White, 0.5)) + 11;
        Key("Esc", 0);
        Say("Dismiss", x, foot, 9, Paint(Colors.White, 0.5));
    }

    // MARK: Sharing

    private const string Lead = "The main span is ", Link = "mylasso.ca/s/7Kq2";
    private void Sharing()
    {
        const double pillClick = 0.95, menuClick = 1.75, scopeClick = 2.6, copyClick = 3.4, copied = 3.55, away = 4.6, page = 4.85;
        double line = LineY[0] + 22, before = Measure(Lead, TextSize), pillWide = Measure("184 m", TextSize, FontWeights.Medium) + 25;
        var pill = new Point(TextX + before + pillWide / 2, line);
        var menuAt = new Point(pill.X - 30, pill.Y + 14);
        var composer = new Rect(55, 34, 290, 182);
        Paper();
        Say(Lead, TextX, line, TextSize, TourLook.Ink);
        Pill("184 m", "deck-loads.xlsx", TextX + before, line, time.Span(pillClick - 0.05, pillClick + 0.2));
        Say(".", TextX + before + pillWide, line, TextSize, TourLook.Ink);

        var menu = time.Span(pillClick + 0.05, menuClick + 0.1, 0.12);
        Faded(menu, () => Scaled(0.95 + 0.05 * menu, menuAt, () =>
        {
            var box = new Rect(menuAt.X, menuAt.Y, 144, 80);
            Shadow(box, 9, 0.16, 8);
            Box(box, 9, Brushes.White, TourLook.Line);
            var lit = time.Ramp(1.5, 1.6);
            string[] titles = ["Inspect Source", "Share Source…", "Change Source"];
            for (var index = 0; index < 3; index++)
            {
                var row = new Rect(box.X + 4, box.Y + 4 + index * 24, 136, 24);
                if (index == 1) Box(row, 5, Paint(TourLook.Blue, lit));
                Say(titles[index], row.X + 8, row.Y + 12, 11, index == 1 && lit > 0.5 ? Brushes.White : TourLook.Ink);
            }
        }));

        var sheet = time.Span(1.95, away + 0.25, 0.25);
        Box(Document, 9, Paint(Colors.Black, 0.12 * sheet));
        Faded(sheet, () => Scaled(0.96 + 0.04 * sheet, new(200, 125), () => Composer(composer, time.Ramp(scopeClick, scopeClick + 0.25), time.T >= copied, time.Press(copyClick))));
        var shown = time.Ramp(page, page + 0.55, Out);
        Faded(shown, () => Shared(new(66 + 250 * (1 - shown), 26, 292, 196)));

        double shareX = menuAt.X + 64, shareY = menuAt.Y + 40, scopeX = composer.X + 14 + 262 * 0.75, scopeY = composer.Y + 74, copyX = composer.Right - 56, copyY = composer.Bottom - 24;
        var path = new DemoPath((0, 340, 226), (0.3, 340, 226), (0.85, pill.X, pill.Y), (1.15, pill.X, pill.Y), (1.6, shareX, shareY), (1.95, shareX, shareY), (2.45, scopeX, scopeY), (2.75, scopeX, scopeY), (3.25, copyX, copyY), (3.7, copyX, copyY), (4.3, 395, 248));
        Pointer(path.Point(time), [pillClick, menuClick, scopeClick, copyClick], 1 - time.Ramp(4.0, 4.3));
    }

    private void Composer(Rect box, double scoped, bool done, double pressed)
    {
        Shadow(box, 14, 0.2, 14);
        Box(box, 14, Brushes.White);
        double left = box.X + 14, y = box.Y + 14;
        Icon("a.xlsx", left, y + 3, 22);
        Say("Share deck-loads.xlsx", left + 31, y + 8, 12.5, TourLook.Ink, FontWeights.Medium);
        Say("Sheet 1, row G7, span_m", left + 31, y + 23, 10, TourLook.Ink3);
        y += 41;
        Box(new(left, y, 262, 28), 14, TourLook.Chip);
        Box(new(left + 3 + 129 * scoped, y + 3, 127, 22), 11, Brushes.White, TourLook.Line, 0.5);
        Say("Whole file", left + 65.5, y + 14, 11, Paint(TourLook.InkColor, 1 - 0.45 * scoped), FontWeights.Medium, 0.5);
        Say("Just this cell", left + 196.5, y + 14, 11, Paint(TourLook.InkColor, 0.55 + 0.45 * scoped), FontWeights.Medium, 0.5);
        y += 37;
        string[][] rows = [["G6", "182", "441"], ["G7", "184", "449"], ["G8", "186", "457"]];
        for (var row = 0; row < 3; row++)
            for (var column = 0; column < 3; column++)
            {
                var cited = row == 1 && column == 1;
                var cell = new Rect(left + column * 88, y + row * 16, 86, 14.5);
                Box(cell, 3, cited ? Paint(TourLook.Sky, 0.4 + 0.5 * scoped) : TourLook.Chip);
                Say(rows[row][column], cell.X + 43, cell.Y + 7.2, 9.5, Paint(TourLook.InkColor, cited ? 1 : 0.7 * (1 - 0.8 * scoped)), cited ? FontWeights.Medium : null, 0.5);
            }
        y = box.Bottom - 37;
        Box(new(left, y, 170, 24), 6, TourLook.Chip);
        Say(done ? Link : "Link not made yet", left + 8, y + 12, 9.5, done ? TourLook.Ink : TourLook.Ink3);
        var button = new Rect(left + 178, y - 1, 84, 26);
        Scaled(1 - 0.07 * pressed, new(button.X + 42, button.Y + 13), () =>
        {
            Box(button, 13, done ? Paint(TourLook.Green) : TourLook.Ink);
            if (done) Tick(new(button.X + 20, button.Y + 13), 8, Brushes.White, 1.5);
            Say(done ? "Copied" : "Copy Link", button.X + (done ? 48 : 42), button.Y + 13, 11, Brushes.White, FontWeights.SemiBold, 0.5);
        });
    }

    /// <summary>The page the person the link was sent to opens: just the cell, and where it came from.</summary>
    private void Shared(Rect box)
    {
        Shadow(box, 11, 0.22, 14);
        Box(box, 11, Brushes.White, TourLook.Line);
        CaptionButtons(box.Right - 12, box.Y + 14);
        Box(new(box.X + 12, box.Y + 5, 190, 18), 9, TourLook.Chip);
        Say(Link, box.X + 24, box.Y + 14, 9.5, TourLook.Ink2);
        pen.DrawRectangle(TourLook.Line, null, new(box.X, box.Y + 28, box.Width, 1));
        double left = box.X + 14, y = box.Y + 43;
        Icon("a.xlsx", left, y + 3, 20);
        Say("deck-loads.xlsx", left + 28, y + 7, 12.5, TourLook.Ink, FontWeights.Medium);
        Say("Shared with you · one cell", left + 28, y + 22, 10, TourLook.Ink3);
        y += 38;
        string[][] rows = [["", "span_m", ""], ["", "", ""], ["G7", "184", ""], ["", "", ""]];
        for (var row = 0; row < 4; row++)
            for (var column = 0; column < 3; column++)
            {
                var cited = row == 2 && column == 1;
                var cell = new Rect(left + column * 88.7, y + row * 18, 86.7, 16);
                if (row > 0) Box(cell, 3, cited ? Paint(TourLook.Sky, 0.9) : rows[row][column].Length > 0 ? TourLook.Chip : Paint(TourLook.InkColor, 0.035));
                if (rows[row][column].Length > 0) Say(rows[row][column], cell.X + 43, cell.Y + 8, 9.5, row == 0 ? TourLook.Ink3 : TourLook.Ink, cited ? FontWeights.Medium : null, 0.5);
            }
        Say("Sheet 1, row G7 · shared from Lasso", left, y + 84, 9.5, TourLook.Ink3);
    }
}
