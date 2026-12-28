using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;

namespace Lasso.Windows.Core;

public readonly record struct Point2(double X, double Y);

public readonly record struct Point3(double X, double Y, double Z)
{
    public static Point3 operator +(Point3 a, Point3 b) => new(a.X + b.X, a.Y + b.Y, a.Z + b.Z);
    public static Point3 operator *(Point3 a, double by) => new(a.X * by, a.Y * by, a.Z * by);
    public double Dot(Point3 b) => X * b.X + Y * b.Y + Z * b.Z;
    public Point3 Cross(Point3 b) => new(Y * b.Z - Z * b.Y, Z * b.X - X * b.Z, X * b.Y - Y * b.X);
    public double Length => Math.Sqrt(Dot(this));
}

public readonly record struct ModelBounds(double MinX, double MinY, double MaxX, double MaxY)
{
    public double Width => MaxX - MinX;
    public double Height => MaxY - MinY;
    public Point2 Center => new((MinX + MaxX) / 2, (MinY + MaxY) / 2);

    public static ModelBounds? Parse(JsonElement json) =>
        json.Num("minX") is double x && json.Num("minY") is double y && json.Num("maxX") is double right && json.Num("maxY") is double bottom
        && right > x && bottom > y ? new(x, y, right, bottom) : null;
}

public readonly record struct ModelAxes(Point3 Right, Point3 Up, Point3 Toward)
{
    public Point2 Project(Point3 point) => new(point.Dot(Right), point.Dot(Up));
}

/// <summary>Which way a model is seen from. Mirrors AssistModelCamera.</summary>
public readonly record struct ModelCamera(double Azimuth, double Elevation)
{
    private const double Limit = Math.PI / 2 - Math.PI / 360;

    public ModelCamera Orbited(double turn, double tilt)
    {
        var turned = Azimuth + turn;
        return new(turned - 2 * Math.PI * Math.Floor(turned / (2 * Math.PI)), Math.Clamp(Elevation + tilt, -Limit, Limit));
    }

    public ModelAxes Axes
    {
        get
        {
            double ca = Math.Cos(Azimuth), sa = Math.Sin(Azimuth), ce = Math.Cos(Elevation), se = Math.Sin(Elevation);
            return new(new(-sa, ca, 0), new(-se * ca, -se * sa, ce), new(ce * ca, ce * sa, se));
        }
    }
}

/// <summary>A round face, whose outline depends on where it is seen from.</summary>
public sealed record ModelCylinder(Point3 Center, Point3 Axis, Point3 XDir, Point3 YDir, double Radius, double From, double To, (double Start, double Sweep)? Coverage)
{
    public static ModelCylinder? Parse(JsonElement json)
    {
        if (ModelPreview.Vector(json.Get("center")) is not { } center || ModelPreview.Vector(json.Get("axis")) is not { } axis ||
            ModelPreview.Vector(json.Get("xdir")) is not { } x || ModelPreview.Vector(json.Get("ydir")) is not { } y ||
            json.Num("radius") is not (> 0 and var radius) || json.Num("h0") is not { } from || json.Num("h1") is not { } to) return null;
        var coverage = json.Get("coverage");
        if (coverage.ValueKind == JsonValueKind.Undefined) return new(center, axis, x, y, radius, from, to, null);
        return coverage.Num("start") is { } start && coverage.Num("sweep") is { } sweep ? new(center, axis, x, y, radius, from, to, (start, sweep)) : null;
    }

    public IEnumerable<Point3[]> Silhouettes(Point3 toward)
    {
        var normal = Axis.Cross(toward);
        if (normal.Length < 1e-6) yield break;
        foreach (var sign in new[] { 1.0, -1.0 })
        {
            var direction = normal * (sign / normal.Length);
            if (Coverage is { } coverage)
            {
                var angle = Math.Atan2(direction.Dot(YDir), direction.Dot(XDir)) - coverage.Start;
                if (((angle % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI) > coverage.Sweep) continue;
            }
            var foot = Center + direction * Radius;
            yield return [foot + Axis * From, foot + Axis * To];
        }
    }
}

public sealed record ModelElement(string Label, string Role, bool Selected, Point2[][] Polygons, Point2[][] Lines, Point3[][]? Edges, ModelCylinder[] Cylinders)
{
    public Point2[][] LinesFrom(ModelAxes axes) => Edges == null ? Lines
        : [.. Edges.Select(edge => edge.Select(axes.Project).ToArray()), .. Cylinders.SelectMany(face => face.Silhouettes(axes.Toward)).Select(edge => edge.Select(axes.Project).ToArray())];
}

public sealed record ModelPath(Point2[] Points, bool Closed, double? Weight);
public sealed record ModelLabel(Point2 At, string Text, double Height, double Rotation, string Align, string VerticalAlign, double WidthScale);

/// <summary>A building plan, a drawing or a part, as geometry. Mirrors desktop/ModelPreview.swift and ModelOrbit.swift.</summary>
public sealed record ModelPreview(ModelBounds Bounds, ModelBounds Focus, ModelElement[] Elements, ModelPath[] Paths, ModelLabel[] Labels,
    string SelectedLabel, string Storey, string View, string[] Warnings, (ModelCamera Camera, Point3 Pivot)? Orbit)
{
    public const double RadiansPerPoint = Math.PI / 360;

    public static ModelPreview? Parse(JsonElement json)
    {
        if (ModelBounds.Parse(json.Get("bounds")) is not { } bounds) return null;
        var elements = json.Items("elements").Select(item =>
        {
            Point3[][]? edges = item.Get("edges").ValueKind == JsonValueKind.Array && item.Get("cylinders").ValueKind == JsonValueKind.Array
                ? item.Items("edges").Select(line => Points(line, Vector, 2)).OfType<Point3[]>().ToArray() : null;
            return new ModelElement(item.Str("label") ?? "", item.Str("role") ?? "context", item.Bool("selected") == true,
                item.Items("polygons").Select(ring => Points(ring, Flat, 3)).OfType<Point2[]>().ToArray(),
                item.Items("lines").Select(line => Points(line, Flat, 2)).OfType<Point2[]>().ToArray(),
                edges, item.Items("cylinders").Select(ModelCylinder.Parse).OfType<ModelCylinder>().ToArray());
        }).Where(element => element.Polygons.Length + element.Lines.Length > 0).ToArray();

        var remaining = 400_000;
        var paths = new List<ModelPath>();
        var labels = new List<ModelLabel>();
        foreach (var item in json.Items("drawing").Take(25_000))
        {
            if (item.Str("type") == "path" && Points(item.Get("points"), Flat, 2) is { } points && points.Length <= remaining)
            {
                remaining -= points.Length;
                paths.Add(new(points, item.Bool("closed") == true, item.Num("lineweight")));
            }
            else if (item.Str("type") == "text" && Flat(item.Get("point")) is { } at && item.Str("text") is { Length: > 0 and <= 16_384 } text && item.Num("height") is > 0 and var height)
                labels.Add(new(at, text, height, (item.Num("rotation") ?? 0) % 360, item.Str("align") ?? "start",
                    item.Str("verticalAlign") ?? "baseline", item.Num("widthScale") is > 0 and <= 1000 and var width ? width : 1));
        }
        if (elements.Length + paths.Count + labels.Count == 0) return null;

        var rotatable = elements.Any(element => element.Edges != null) && elements.All(element => element.Lines.Length == 0 || element.Edges != null);
        var orbit = json.Get("orbit");
        return new(bounds, ModelBounds.Parse(json.Get("focusBounds")) ?? bounds, elements, [.. paths], [.. labels],
            json.Get("selected").Str("label") ?? "", json.Get("storey").Str("label") ?? "", json.Str("view") ?? "Plan view", json.Strings("warnings"),
            rotatable && orbit.Num("azimuth") is { } azimuth && orbit.Num("elevation") is { } elevation && Math.Abs(elevation) <= Math.PI / 2 &&
            Vector(orbit.Get("pivot")) is { } pivot ? (new(azimuth, elevation), pivot) : null);
    }

    /// <summary>How the model is drawn in a view: its scale, the drawing point at the view's middle, and the lines seen from there.</summary>
    public (double Scale, Point2 Center, ModelAxes? Axes)? Fit(double width, double height, ModelCamera? camera = null, double zoom = 1, double padding = 10)
    {
        double w = width - 2 * padding, h = height - 2 * padding;
        if (w <= 0 || h <= 0) return null;
        var scale = Math.Min(w / Focus.Width, h / Focus.Height);
        if (Orbit is not { } orbit || camera is not { } from) return (scale * zoom, Focus.Center, null);
        // Turned about the middle of the view, in the plane the part's own middle is in.
        var sent = orbit.Camera.Axes;
        var pivot = sent.Project(orbit.Pivot);
        var target = orbit.Pivot + sent.Right * (Focus.Center.X - pivot.X) + sent.Up * (Focus.Center.Y - pivot.Y);
        return (scale * zoom, from.Axes.Project(target), from == orbit.Camera ? null : from.Axes);
    }

    public (double Least, double Most) ZoomRange(double width, double height)
    {
        if (Fit(width, height)?.Scale is not { } focus) return (1, 1);
        var whole = Math.Min((width - 20) / Bounds.Width, (height - 20) / Bounds.Height);
        return (Math.Min(1, whole / focus / 2), Math.Max(1, 10 * Math.Max(focus, whole) / focus));
    }

    public string Caption(bool turned, bool moved)
    {
        if (Warnings.Length > 0) return Warnings[0];
        var caption = string.Join(" · ", new[] { Storey, View }.Where(text => text.Length > 0));
        if (Orbit == null) return caption;
        return moved ? (turned ? "Rotated view" : caption) + " · Double-click to reset" : caption + " · Drag to rotate, scroll to zoom";
    }

    private static T[]? Points<T>(JsonElement json, Func<JsonElement, T?> read, int least) where T : struct
    {
        if (json.ValueKind != JsonValueKind.Array || json.GetArrayLength() < least) return null;
        var points = new T[json.GetArrayLength()];
        var index = 0;
        foreach (var item in json.EnumerateArray())
        {
            if (read(item) is not { } point) return null;
            points[index++] = point;
        }
        return points;
    }

    private static double[]? Numbers(JsonElement json, int count)
    {
        if (json.ValueKind != JsonValueKind.Array || json.GetArrayLength() != count) return null;
        var numbers = new double[count];
        for (var i = 0; i < count; i++)
            if (json[i].ValueKind != JsonValueKind.Number || !json[i].TryGetDouble(out numbers[i]) || !double.IsFinite(numbers[i]) || Math.Abs(numbers[i]) > 1e12) return null;
        return numbers;
    }

    private static Point2? Flat(JsonElement json) => Numbers(json, 2) is { } n ? new(n[0], n[1]) : null;
    internal static Point3? Vector(JsonElement json) => Numbers(json, 3) is { } n ? new(n[0], n[1], n[2]) : null;
}
