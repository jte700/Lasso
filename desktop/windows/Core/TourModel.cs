using System;
using System.Collections.Generic;
using System.Linq;

namespace Lasso.Windows.Core;

/// <summary>A moment in one of the tour's demos, which loop: all a demo draws is worked out from this. Mirrors LoopDemoTime.</summary>
public readonly record struct DemoTime(double T, double Loop)
{
    public enum Curve { Linear, Smooth, Out, Back }
    /// <summary>How far through the span the moment is, 0 to 1, eased.</summary>
    public double Ramp(double start, double end, Curve curve = Curve.Smooth)
    {
        if (end <= start) return T >= end ? 1 : 0;
        var x = Math.Clamp((T - start) / (end - start), 0, 1);
        if (x is 0 or 1) return x;
        const double lift = 1.70158;
        return curve switch { Curve.Linear => x, Curve.Out => 1 - Math.Pow(1 - x, 3), Curve.Back => 1 + (lift + 1) * Math.Pow(x - 1, 3) + lift * Math.Pow(x - 1, 2), _ => x * x * (3 - 2 * x) };
    }
    /// <summary>Something shown from start until end, faded in and out.</summary>
    public double Span(double start, double end, double edge = 0.2) => Math.Min(Ramp(start, start + edge), 1 - Ramp(end - edge, end));
    /// <summary>A key or button held down for a moment.</summary>
    public double Press(double at, double length = 0.16) => Span(at, at + length, 0.05);
    public double Fade => Math.Min(Ramp(0, 0.3), 1 - Ramp(Loop - 0.5, Loop));
}

/// <summary>Where something moved by a demo is: still at each key, gliding between them.</summary>
public sealed record DemoPath(params (double At, double X, double Y)[] Keys)
{
    public (double X, double Y) Point(DemoTime time)
    {
        if (time.T <= Keys[0].At) return (Keys[0].X, Keys[0].Y);
        for (var index = 1; index < Keys.Length; index++)
        {
            var (from, to) = (Keys[index - 1], Keys[index]);
            if (time.T > to.At) continue;
            var part = time.Ramp(from.At, to.At);
            return (from.X + (to.X - from.X) * part, from.Y + (to.Y - from.Y) * part);
        }
        return (Keys[^1].X, Keys[^1].Y);
    }
}

public enum TourTone { Blue, Rope, Terracotta, Green }

/// <summary>A step of the first-time tour. Mirrors LoopTourStep.</summary>
/// <param name="Still">A moment of the demo that shows what it is about, for people who turn animations off.</param>
public sealed record TourStep(string Header, string Title, string Body, double Loop, double Still, string Hint, (double At, string Text, TourTone Tone)[] Log)
{
    public static readonly TourStep[] All =
    [
        new("Welcome", "Welcome to Lasso", "Lasso reads the folders you choose. As you write in any app, it offers the figure or passage you mean from your own files, linked to where it came from.", 8.4, 0.2,
            "Three short demos, then Begin. Click the mascot to spin it.",
            [(0, "Lasso is ready on this PC.", TourTone.Green), (2.1, "Your folders are read here, on this PC.", TourTone.Blue), (4.2, "Suggestions come from your own files.", TourTone.Rope), (6.3, "Tab accepts a suggestion; Escape dismisses it.", TourTone.Terracotta)]),
        new("Choose folders", "Point it at your work", "Choose any folders. Lasso reads the PDFs, spreadsheets, documents, slides and drawings in them, and keeps up as they change.", 9.6, 7.4,
            "You choose your folders after Begin, or any time from Lasso’s icon in the taskbar.",
            [(0, "Tick the folders Lasso should read.", TourTone.Blue), (2.9, "Three folders, 128 files found.", TourTone.Rope), (3.6, "Reading the PDFs, sheets and drawings.", TourTone.Terracotta), (6.9, "Ready, and all of it read on this PC.", TourTone.Green)]),
        new("Autocomplete", "Write, and it finds the source", "Type in any app. Lasso offers the value or passage from your files, and Tab writes it in, linked to its source.", 10, 2.9,
            "Escape hides the card for the rest of the sentence.",
            [(0, "You write as you always do.", TourTone.Blue), (2.0, "Lasso finds 184 m in deck-loads.xlsx.", TourTone.Rope), (3.6, "Tab writes it in, linked to its source.", TourTone.Green), (7.2, "It comes from your files, not a language model.", TourTone.Terracotta)]),
        new("Share", "Share exactly what you cited", "Send a link to one cell, one passage or a whole file. The person you send it to sees just that, and where it came from.", 10.5, 6.2,
            "Stop a link any time from Links in The Loop.",
            [(0, "Every linked value knows where it came from.", TourTone.Blue), (2.6, "Choose to share just this cell.", TourTone.Rope), (3.55, "The link is copied, ready to send.", TourTone.Green), (5.0, "They see the cell and its source, nothing more.", TourTone.Terracotta)]),
    ];
}

/// <summary>The directories ticked on the opening's last step. Mirrors LoopDirectoryTicks.</summary>
public sealed class DirectoryTicks
{
    private readonly HashSet<string> ticked = [], seen = [];
    /// <summary>Takes in directories not met before, ticked as they are now.</summary>
    public void Meet(IEnumerable<LoopDirectory> directories) { foreach (var each in directories) if (seen.Add(each.Id) && (each.Active || each.IsApp)) ticked.Add(each.Id); }
    public bool Has(LoopDirectory directory) => directory.IsApp || ticked.Contains(directory.Id);
    public void Toggle(LoopDirectory directory) { if (!directory.IsApp && !ticked.Remove(directory.Id)) ticked.Add(directory.Id); }
    public void Set(IEnumerable<LoopDirectory> directories, bool on) { foreach (var each in directories.Where(each => !each.IsApp)) { seen.Add(each.Id); if (on) ticked.Add(each.Id); else ticked.Remove(each.Id); } }
    public (string Id, bool Active)[] Changes(IEnumerable<LoopDirectory> directories) => directories.Where(each => !each.IsApp && seen.Contains(each.Id) && ticked.Contains(each.Id) != each.Active).Select(each => (each.Id, ticked.Contains(each.Id))).ToArray();
    public int Count(IEnumerable<LoopDirectory> directories) => directories.Count(Has);
}

/// <summary>A flat outline puffed up into a soft solid: how high each spot stands comes from how far it is from the edge.</summary>
public static class Relief
{
    public sealed record Mesh((double X, double Y, double Z)[] Points, (double X, double Y, double Z)[] Normals, int[] Triangles);

    /// <param name="inside">How far inside the outline a spot is; below 0 outside it.</param>
    /// <param name="round">How far in from the edge the surface goes on rising.</param>
    public static Mesh Make(Func<double, double, double> inside, (double Left, double Top, double Right, double Bottom) box, double step, double round, double height, bool back)
    {
        List<(double, double, double)> points = [], normals = [];
        var triangles = new List<int>();
        int columns = (int)Math.Ceiling((box.Right - box.Left) / step) + 1, rows = (int)Math.Ceiling((box.Bottom - box.Top) / step) + 1;
        var depth = new double[columns, rows];
        for (var i = 0; i < columns; i++) for (var j = 0; j < rows; j++) depth[i, j] = inside(box.Left + i * step, box.Top + j * step);
        var made = new Dictionary<(int, int, int, int), int>();

        int Point(int i, int j, int k, int l)
        {
            // Where the outline crosses between two corners, or a corner itself.
            var key = (i, j, k, l).CompareTo((k, l, i, j)) <= 0 ? (i, j, k, l) : (k, l, i, j);
            if (made.TryGetValue(key, out var known)) return known;
            (i, j, k, l) = key;
            double a = depth[i, j], b = depth[k, l], part = (i, j) == (k, l) ? 0 : a / (a - b);
            double x = box.Left + (i + (k - i) * part) * step, y = box.Top + (j + (l - j) * part) * step;
            var d = (i, j) == (k, l) ? a : 0;
            const double small = 0.05;
            double dx = (inside(x + small, y) - inside(x - small, y)) / (2 * small), dy = (inside(x, y + small) - inside(x, y - small)) / (2 * small);
            var rise = Math.Clamp(1 - d / round, 0, 1);
            var z = height * Math.Sqrt(1 - rise * rise);
            // The surface is a quarter ellipse from the edge up, so its normal turns from sideways to straight out.
            double side = rise / round, up = Math.Sqrt(1 - rise * rise) / height, slope = Math.Max(1e-9, Math.Sqrt(dx * dx + dy * dy));
            double nx = -dx / slope * side, ny = -dy / slope * side, length = Math.Max(1e-9, Math.Sqrt(nx * nx + ny * ny + up * up));
            points.Add((x, y, back ? -z : z));
            normals.Add((nx / length, ny / length, (back ? -up : up) / length));
            return made[key] = points.Count - 1;
        }

        for (var i = 0; i + 1 < columns; i++)
            for (var j = 0; j + 1 < rows; j++)
            {
                (int I, int J)[] corners = [(i, j), (i + 1, j), (i + 1, j + 1), (i, j + 1)];
                var face = new List<int>();
                for (var n = 0; n < 4; n++)
                {
                    var (from, to) = (corners[n], corners[(n + 1) % 4]);
                    bool starts = depth[from.I, from.J] > 0, ends = depth[to.I, to.J] > 0;
                    if (starts) face.Add(Point(from.I, from.J, from.I, from.J));
                    if (starts != ends) face.Add(Point(from.I, from.J, to.I, to.J));
                }
                for (var n = 2; n < face.Count; n++) triangles.AddRange(back ? [face[0], face[n], face[n - 1]] : [face[0], face[n - 1], face[n]]);
            }
        return new([.. points], [.. normals], [.. triangles]);
    }

    /// <summary>How far inside a closed outline a spot is.</summary>
    public static Func<double, double, double> Outline(IReadOnlyList<(double X, double Y)> outline) => (x, y) =>
    {
        var within = false;
        for (int i = 0, j = outline.Count - 1; i < outline.Count; j = i++)
            if (outline[i].Y > y != outline[j].Y > y && x < (outline[j].X - outline[i].X) * (y - outline[i].Y) / (outline[j].Y - outline[i].Y) + outline[i].X) within = !within;
        var distance = Near(outline, x, y, true);
        return within ? distance : -distance;
    };
    /// <summary>How far inside a line of some thickness a spot is.</summary>
    public static Func<double, double, double> Stroke(IReadOnlyList<(double X, double Y)> line, double radius) => (x, y) => radius - Near(line, x, y, false);
    private static double Near(IReadOnlyList<(double X, double Y)> line, double x, double y, bool closed)
    {
        var least = double.MaxValue;
        for (var i = closed ? 0 : 1; i < line.Count; i++)
        {
            var (a, b) = (line[(i + line.Count - 1) % line.Count], line[i]);
            double dx = b.X - a.X, dy = b.Y - a.Y, length = dx * dx + dy * dy, part = length == 0 ? 0 : Math.Clamp(((x - a.X) * dx + (y - a.Y) * dy) / length, 0, 1);
            double ox = x - a.X - dx * part, oy = y - a.Y - dy * part;
            least = Math.Min(least, ox * ox + oy * oy);
        }
        return Math.Sqrt(least);
    }
}
