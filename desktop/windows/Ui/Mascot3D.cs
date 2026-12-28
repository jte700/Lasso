using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Media3D;
using Lasso.Windows.Core;

namespace Lasso.Windows.Ui;

/// <summary>
/// Lasso's mascot in 3D: it sways, turns to follow the pointer, blinks and spins, coming round in the next colour and
/// expression. Mirrors LoopMascot3D. The shape and eyes are the open-bot-avatar kit's (MIT, Dominik Scholz).
/// </summary>
internal sealed class Mascot3D : Border
{
    private const string Shape = "M33 18C37 15 42 22 50 22C58 22 63 15 67 18C71 21 72 29 74 34C78 36 82 33 85 31C89 28 92 32 90 37C87 43 80 46 75 47L75 65C75 78 65 86 50 86C35 86 25 78 25 65L25 47C20 46 13 43 10 37C8 32 11 28 15 31C18 33 22 36 26 34C28 29 29 21 33 18Z";
    private const double CentreX = 50, CentreY = 52, Half = 11.5, Auto = 7;
    private static readonly (uint Body, uint Eye)[] Palettes = [(0xFF8EC5F4, 0xFF0B1A28), (0xFFD4F75C, 0xFF20281B), (0xFFC96749, 0xFF201A17), (0xFFD7BD85, 0xFF30291E), (0xFF91A984, 0xFF20281B), (0xFF2F4322, 0xFFF1EACB), (0xFF252923, 0xFFF1EACB)];
    private static readonly Random Chance = new();
    private static MeshGeometry3D? body;

    private readonly GeometryModel3D skin = new(), eyes = new();
    private readonly AxisAngleRotation3D turn = new(new(0, 1, 0), 0), nod = new(new(1, 0, 0), 0), lean = new(new(0, 0, 1), 0);
    private readonly ScaleTransform3D size = new(), lids = new();
    private readonly TranslateTransform3D float_ = new();
    private readonly Stopwatch clock = Stopwatch.StartNew();
    private double angle, velocity, target, pop = 1, popVelocity, lookX, lookY, tilt, blink = 1, blinkUntil, nextBlink = 2.2, lastInput, last;
    private int index, lastHalf = HalfOf(0);
    private bool ticking;

    internal Mascot3D()
    {
        (Background, Cursor) = (Brushes.Transparent, Cursors.Hand);
        System.Windows.Automation.AutomationProperties.SetName(this, "Lasso’s mascot. Click to spin it");
        body ??= Solid(Relief.Outline(Outline()), (6, 12, 94, 90), 1.25, 8.5, Half, true);
        skin.Geometry = body;
        var tilted = new Model3DGroup { Transform = new RotateTransform3D(lean), Children = { skin, eyes } };
        eyes.Transform = lids;
        var figure = new Model3DGroup { Children = { tilted }, Transform = new Transform3DGroup { Children = { size, new RotateTransform3D(nod), new RotateTransform3D(turn), float_ } } };
        var scene = new Model3DGroup { Children = { new AmbientLight(Color.FromRgb(0x70, 0x70, 0x70)), new DirectionalLight(Color.FromRgb(0xA8, 0xA8, 0xA8), new(60, -90, -120)), new DirectionalLight(Color.FromRgb(0x60, 0x60, 0x60), new(-80, -40, 120)), figure } };
        Child = new Viewport3D { Camera = new PerspectiveCamera(new(0, 0, 228), new(0, 0, -1), new(0, 1, 0), 28), Children = { new ModelVisual3D { Content = scene } }, ClipToBounds = false, IsHitTestVisible = false };
        Dress();
        Loaded += (_, _) => { if (ticking) return; ticking = true; last = clock.Elapsed.TotalSeconds; CompositionTarget.Rendering += Tick; };
        Unloaded += (_, _) => { ticking = false; CompositionTarget.Rendering -= Tick; };
        MouseLeftButtonDown += (_, e) => { e.Handled = true; Spin(velocity < -0.5 ? -1 : 1); };
    }

    private static int HalfOf(double angle) => (int)Math.Floor((angle + Math.PI / 2) / Math.PI);
    private void Spin(int way) { target += way * Math.PI * 2; lastInput = clock.Elapsed.TotalSeconds; }

    // MARK: Shapes

    private static List<(double, double)> Outline()
    {
        var points = new List<(double, double)>();
        foreach (var figure in PathGeometry.CreateFromGeometry(Geometry.Parse(Shape)).GetFlattenedPathGeometry(0.1, ToleranceType.Absolute).Figures)
        {
            points.Add((figure.StartPoint.X, figure.StartPoint.Y));
            foreach (var segment in figure.Segments)
                if (segment is PolyLineSegment many) points.AddRange(many.Points.Select(point => (point.X, point.Y)));
                else if (segment is LineSegment one) points.Add((one.Point.X, one.Point.Y));
        }
        return points;
    }

    /// <summary>A mesh centred on the figure and the right way up, with a back when it is turned round.</summary>
    private static MeshGeometry3D Solid(Func<double, double, double> inside, (double, double, double, double) box, double step, double round, double height, bool both, double lift = 0)
    {
        var mesh = new MeshGeometry3D();
        foreach (var back in both ? new[] { false, true } : [false])
        {
            var made = Relief.Make(inside, box, step, round, height, back);
            var from = mesh.Positions.Count;
            foreach (var (x, y, z) in made.Points) mesh.Positions.Add(new(x - CentreX, CentreY - y, z + lift));
            foreach (var (x, y, z) in made.Normals) mesh.Normals.Add(new(x, -y, z));
            // Turning the drawing the right way up turns every triangle over, so each is wound the other way.
            for (var i = 0; i < made.Triangles.Length; i += 3) { mesh.TriangleIndices.Add(from + made.Triangles[i]); mesh.TriangleIndices.Add(from + made.Triangles[i + 2]); mesh.TriangleIndices.Add(from + made.Triangles[i + 1]); }
        }
        mesh.Freeze();
        return mesh;
    }

    private static MeshGeometry3D Eyes(int expression)
    {
        (double, double)[] Pill(double x, double y, double tall) => [(x, y - tall / 2 + 3.19), (x, y + tall / 2 - 3.19)];
        (double, double)[] Arc(double x) => Enumerable.Range(0, 17).Select(step => { var t = step / 16.0; return (x - 4.59 + 9.18 * t, 61.75 - 2 * (1 - t) * t * 9.12); }).ToArray();
        var (lines, radius) = expression switch { 1 => (new[] { Arc(41.5), Arc(58.5) }, 1.915), 2 => ([Pill(42.8, 58.4, 16), Pill(59.8, 58.6, 15.3)], 3.19), _ => ([Pill(41.5, 60, 17.54), Pill(58.5, 60, 17.54)], 3.19) };
        var strokes = lines.Select(line => Relief.Stroke(line, radius)).ToArray();
        return Solid((x, y) => Math.Max(strokes[0](x, y), strokes[1](x, y)), (32, 48, 68, 72), 0.4, radius, radius / 2, false, Half - 0.35);
    }

    private static Material Paint(uint color, double shine)
    {
        var paint = new MaterialGroup { Children = { new DiffuseMaterial(Theme.Solid(color)), new SpecularMaterial(new SolidColorBrush(Color.FromScRgb(1, (float)shine, (float)shine, (float)shine)), 38) } };
        paint.Freeze();
        return paint;
    }
    private int Expression => index % 3;
    private void Dress()
    {
        var (bodyColor, eyeColor) = Palettes[index % Palettes.Length];
        (skin.Material, eyes.Geometry, eyes.Material) = (Paint(bodyColor, 0.16), Eyes(Expression), Paint(eyeColor, 0.1));
    }

    // MARK: Moving

    private void Tick(object? sender, EventArgs e)
    {
        if (!IsVisible) return;
        double now = clock.Elapsed.TotalSeconds, dt = Math.Min(0.05, now - last);
        if (dt <= 0) return;
        last = now;
        var still = !SystemParameters.ClientAreaAnimation;
        if (!still && now - lastInput > Auto && Math.Abs(target - angle) < 0.01) Spin(1);
        // A spring toward the target: quick, and never overshooting much.
        const double k = 34;
        velocity += (k * (target - angle) - 2 * Math.Sqrt(k) * 0.92 * velocity) * dt;
        angle += velocity * dt;
        var half = HalfOf(angle);
        if (half != lastHalf)
        {
            lastHalf = half;
            var looks = Palettes.Length * 3;
            index = (index + (velocity >= 0 ? 1 : looks - 1)) % looks;
            Dress();
            popVelocity -= 2.2;
        }
        popVelocity += (-90 * (pop - 1) - 12 * popVelocity) * dt;
        pop += popVelocity * dt;

        double aimX = 0, aimY = 0;
        if (Window.GetWindow(this) is { ActualWidth: > 0 } window)
        {
            var mouse = Mouse.GetPosition(this);
            (aimX, aimY) = (Math.Clamp((mouse.X - ActualWidth / 2) / (window.ActualWidth * 0.5), -1, 1), Math.Clamp((mouse.Y - ActualHeight / 2) / (window.ActualHeight * 0.6), -1, 1));
        }
        lookX += (aimX - lookX) * Math.Min(1, dt * 4);
        lookY += (aimY - lookY) * Math.Min(1, dt * 4);
        const double degrees = 180 / Math.PI;
        turn.Angle = (angle + (still ? 0 : Math.Sin(now * 0.7) * 0.12) + lookX * 0.42) * degrees;
        nod.Angle = (lookY * 0.28 + (still ? 0 : Math.Sin(now * 0.9) * 0.03)) * degrees;
        float_.OffsetY = still ? 0 : Math.Sin(now * 1.5) * 1.6;
        var squash = 1 / Math.Sqrt(Math.Max(0.2, pop));
        (size.ScaleX, size.ScaleY, size.ScaleZ) = (squash, pop, squash);
        tilt += ((Expression == 2 ? 0.09 : 0) - tilt) * Math.Min(1, dt * 6);
        lean.Angle = tilt * degrees;
        if (!still && Expression != 1)
        {
            if (now > nextBlink) { blinkUntil = now + 0.13; nextBlink = now + (Chance.NextDouble() < 0.25 ? 0.32 : 2.4 + Chance.NextDouble() * 2.8); }
            blink += ((now < blinkUntil ? 0.12 : 1) - blink) * Math.Min(1, dt * 28);
        }
        else blink = 1;
        (lids.ScaleY, lids.CenterY) = (blink, CentreY - 60);
    }
}
