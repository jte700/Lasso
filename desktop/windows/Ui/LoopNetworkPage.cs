using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Shapes;
using Lasso.Windows.Core;

namespace Lasso.Windows.Ui;

/// <summary>What joins the files Lasso knows, drawn as a map. Mirrors LoopNetworkView.</summary>
internal sealed class LoopNetworkPage : LoopPage
{
    private readonly LoopStore store;
    private readonly LoopNetworkMap map;
    private readonly Border heading = new(), tools = new(), frame, panel = new() { Width = 340, HorizontalAlignment = HorizontalAlignment.Right, Margin = new(0, 14, 14, 14), VerticalAlignment = VerticalAlignment.Top, Visibility = Visibility.Collapsed },
        said = new() { HorizontalAlignment = HorizontalAlignment.Left, VerticalAlignment = VerticalAlignment.Bottom, Margin = new(14), MaxWidth = 460, IsHitTestVisible = false }, empty = new();
    private readonly Action addDirectories;
    private (LoopOverview Of, string? Directory)? drawn;

    internal LoopNetworkPage(LoopStore store, Action addDirectories)
    {
        (this.store, this.addDirectories) = (store, addDirectories);
        Background = LoopLook.Page;
        map = new(store);
        map.Hovered += Say;
        map.Clicked += node =>
        {
            if (node == null) { map.Pin(null); store.CloseFile(); }
            else if (node.IsHub) store.ShowNetwork(node.DirectoryId);
            else map.Pin(node.Id);
            using var dark = LoopLook.As(true);
            Impact();
        };
        map.Moved += () => { using var dark = LoopLook.As(true); Tools(); };
        var legend = new Border { Child = Legend(), HorizontalAlignment = HorizontalAlignment.Right, VerticalAlignment = VerticalAlignment.Bottom, Margin = new(14), IsHitTestVisible = false };
        frame = new() { Background = LoopLook.Panel, BorderBrush = LoopLook.Line, BorderThickness = new(1), CornerRadius = new(14), Margin = new(28, 0, 28, 24), ClipToBounds = true, Child = new Grid { Children = { map, empty, legend, said, panel } } };
        foreach (var part in new[] { heading, tools }) DockPanel.SetDock(part, Dock.Top);
        Children.Add(new DockPanel { Children = { heading, tools, frame } });
    }

    internal override async void Refresh()
    {
        Tools();
        Heading();
        var key = (store.Overview, store.NetworkDirectory);
        if (drawn is { } last && ReferenceEquals(last.Of, key.Overview) && last.Directory == key.NetworkDirectory) { map.InvalidateVisual(); Impact(); return; }
        var moved = drawn is { } before && before.Directory != key.NetworkDirectory;
        drawn = key;
        if (map.Network.Nodes.Count == 0) empty.Child = store.HasLoaded && store.Overview.Sources.Count > 0 ? LoopParts.Empty("\uE895", "Laying Out Your Network", "Mapping how your sources connect.")
            : store.HasLoaded ? LoopParts.Empty("\uE968", "Nothing to Connect Yet", "Add a work directory and its files appear here.", LoopLook.Button("Add directory", addDirectories, true, "\uE710")) : LoopParts.Empty("\uE895", "Gathering Your Sources", "The Loop is reading Lasso’s library.");
        var made = await Task.Run(() => LoopNetwork.Make(key.Overview, key.NetworkDirectory));
        if (drawn is not { } now || !ReferenceEquals(now.Of, key.Overview) || now.Directory != key.NetworkDirectory) return;
        using var dark = LoopLook.As(true);
        if (made.Nodes.Count > 0) empty.Child = null;
        map.Show(made, moved);
        if (moved) map.Pin(null);
        Heading();
        Impact();
        Say();
    }

    internal override bool Press(Key key, ModifierKeys modifiers)
    {
        if (key == Key.Z && modifiers == ModifierKeys.Control)
        {
            if (map.IsWhole && store.NetworkDirectory == null) return store.Undo();
            map.Fit();
            if (store.NetworkDirectory != null) store.ShowNetwork(null);
            return true;
        }
        if (key == Key.Escape && map.Pinned != null) { map.Pin(null); using var dark = LoopLook.As(true); Impact(); return true; }
        if (modifiers == ModifierKeys.None && key is Key.Add or Key.OemPlus or Key.Subtract or Key.OemMinus) { map.Zoom(key is Key.Add or Key.OemPlus ? 1.25 : 0.8, new(map.ActualWidth / 2, map.ActualHeight / 2)); return true; }
        return false;
    }

    private void Heading() => heading.Child = new Border
    {
        Child = LoopParts.Down(6, LoopLook.Text(store.NetworkDirectory is { } id ? store.Overview.DirectoryName(id) : "Network", 40, weight: FontWeights.SemiBold), LoopLook.Text(store.HasLoaded ? map.Network.Subtitle(store.NetworkDirectory != null) : "Reading your library…", 14, LoopLook.Ink2)),
        Margin = new(28, 30, 28, 16),
    };

    private void Tools()
    {
        var back = LoopParts.Pill(LoopParts.Across(6, Theme.Icon("\uE72B", 11, LoopLook.Ink2), LoopLook.Text("Back", 12.5)), store.NetworkBack, "Back", "Back (Ctrl+[)");
        (back.IsEnabled, back.Opacity) = (store.CanGoBackInNetwork, store.CanGoBackInNetwork ? 1 : 0.4);
        var chosen = store.Overview.Directory(store.NetworkDirectory);
        var pick = LoopParts.MenuButton(chosen?.Name ?? "All directories", () => HostSettings.Current.LoopDirectoryOrder.Sorted(store.Overview.Directories)
            .Select(directory => new LoopMenu.Item(directory.Name, () => store.ShowNetwork(directory.Id), directory.Id == store.NetworkDirectory, Swatch: HostSettings.Current.ColorOf(directory.Id)))
            .Prepend(new("All directories", () => store.ShowNetwork(null), store.NetworkDirectory == null)), "Show one directory and what it connects to", chosen != null, "\uE8B7");
        var fit = LoopParts.Pill(LoopParts.Across(6, Theme.Icon("\uE9A6", 11, LoopLook.Ink2), LoopLook.Text("Fit to Window", 12.5)), map.Fit, "Fit to Window");
        var hint = LoopLook.Text("Hover a line to see what joins two files; click a file to see what depends on it", 12.5, LoopLook.Ink3);
        hint.HorizontalAlignment = HorizontalAlignment.Right;
        tools.Child = new Border { Child = LoopParts.Row([back, pick, fit], hint, gap: 10), Margin = new(28, 0, 28, 14) };
    }

    // MARK: What the pointer is over

    private void Say()
    {
        using var dark = LoopLook.As(true);
        var network = map.Network;
        UIElement? words = null;
        if (map.Over is { } over)
        {
            var node = network.Nodes[over];
            if (node.IsHub) words = LoopParts.Down(3, LoopLook.Text(node.Label, 13.5, weight: FontWeights.SemiBold), LoopLook.Text("Click to show only this directory and what it connects to.", 12.5, LoopLook.Ink2, wrap: true));
            else if (store.Overview.Source(node.Id) is { } source)
            {
                var lines = LoopParts.Down(3, LoopLook.Text(source.Name, 13.5, weight: FontWeights.SemiBold), LoopLook.Text(Place(source.Id), 12.5, LoopLook.Ink3), LoopLook.Text(source.Counts.Summary, 12.5, LoopLook.Ink2, wrap: true));
                words = LoopParts.Row([TypeIcon.View(source.Extension, 26)], lines, gap: 11);
            }
        }
        else if (map.OverPair is { } pair)
        {
            var parts = new List<UIElement?> { LoopLook.Text(network.Nodes[pair.One].Label + "  ↔  " + network.Nodes[pair.Two].Label, 13.5, weight: FontWeights.SemiBold), LoopLook.Text(network.Where(pair.One, pair.Two), 12.5, LoopLook.Ink3) };
            var sentences = network.Sentences(pair.One, pair.Two);
            parts.AddRange(sentences.Take(5).Select(sentence => LoopLook.Text(sentence, 12.5, LoopLook.Ink2, wrap: true)));
            if (sentences.Count > 5) parts.Add(LoopLook.Text($"and {sentences.Count - 5} more", 12, LoopLook.Ink3));
            words = LoopParts.Down(3, [.. parts]);
        }
        else if (network.Nodes.Count > 0 && network.Nodes.All(node => node.Activity <= 0) && network.Lines.All(line => line.Kind == "member"))
            words = LoopLook.Text("Nothing has been used or linked yet, so these are recently edited files. They turn lime as you Tab, open, view and share them.", 12.5, LoopLook.Ink2, wrap: true);
        said.Child = words == null ? null : new Border { Child = words, Background = Theme.Solid(0xF01F1F1C), BorderBrush = LoopLook.Line, BorderThickness = new(1), CornerRadius = new(11), Padding = new(13, 10, 13, 11) };
    }

    private static UIElement Legend()
    {
        var fade = new Border { Width = 70, Height = 7, CornerRadius = new(3.5), Background = new LinearGradientBrush(Color.FromRgb(0x5A, 0x5A, 0x54), Color.FromRgb(0xD4, 0xF7, 0x5C), 0) };
        var line = new Border { Width = 18, Height = 2, Background = LoopLook.Sky };
        var row = LoopParts.Across(8, LoopLook.Text("Less used", 11.5, LoopLook.Ink3), fade, LoopLook.Text("More used", 11.5, LoopLook.Ink3), new Border { Width = 6 }, line, LoopLook.Text("Across directories", 11.5, LoopLook.Ink3));
        global::System.Windows.Automation.AutomationProperties.SetName(row, "Grey for files not used yet, through to lime for the most used. Blue lines connect files in different directories. Amber lines quote a value that has since changed; red lines a source that is missing.");
        return new Border { Child = row, Background = Theme.Solid(0xD9151513), CornerRadius = new(10), Padding = new(10, 6, 10, 7) };
    }

    private string Place(string id) => store.Overview.Source(id) is not { } source ? "" : store.Overview.DirectoryName(source.DirectoryId) + (source.Folder.Length == 0 ? "" : " › " + source.Folder.Replace("/", " › "));

    // MARK: What depends on the clicked file

    private static Brush? Ink(LoopHealth health) => health switch { LoopHealth.Unverified => LoopLook.Rope, LoopHealth.Changed => LoopParts.Busy, LoopHealth.Missing => LoopLook.Bad, _ => null };

    private void Impact()
    {
        if (map.Pinned is not { } id || store.Overview.Source(id) is not { } source) { panel.Visibility = Visibility.Collapsed; panel.Child = null; return; }
        var impact = LoopImpact.Make(id, store.Overview.Edges);
        var name = LoopLook.Text(source.Name, 14, weight: FontWeights.SemiBold);
        name.ToolTip = source.Path;
        var open = LoopLook.Button("Open", () => store.Select(id));
        open.ToolTip = "Open this file’s details";
        var parts = new List<UIElement?> { LoopParts.Row([TypeIcon.View(source.Extension, 26)], LoopParts.Down(1, name, LoopLook.Text(Place(id), 12, LoopLook.Ink3)), [open, LoopParts.Tool("\uE711", () => { map.Pin(null); using var dark = LoopLook.As(true); Impact(); }, "Close", 10)], 10) };
        if (impact.QuotedIn.Length + impact.Quotes.Length == 0) parts.Add(LoopLook.Text("Nothing quotes a value from this file, and it quotes none. Values you Tab in from it show up here.", 12.5, LoopLook.Ink2, wrap: true));
        void Section(string title, LoopImpact.Row[] rows, string noun)
        {
            if (rows.Length == 0) return;
            parts.Add(LoopParts.Down(2, LoopLook.Text(title.ToUpper(CultureInfo.CurrentCulture), 11, LoopLook.Ink3, FontWeights.SemiBold), LoopLook.Text(LoopImpact.Summary(rows, noun) ?? "", 12.5, LoopLook.Ink2)));
            foreach (var row in rows) parts.Add(Row(row));
        }
        Section("Quoted in", impact.QuotedIn, "document");
        Section("Quotes from", impact.Quotes, "source");
        if (impact.Related.Length > 0)
        {
            parts.Add(LoopLook.Text("ALSO RELATED", 11, LoopLook.Ink3, FontWeights.SemiBold));
            foreach (var (other, kinds) in impact.Related)
            {
                var words = LoopParts.Row([], LoopLook.Text(store.Overview.Source(other)?.Name ?? "Removed file", 12.5, LoopLook.Ink2), [LoopLook.Text(string.Join(" · ", kinds.Select(kind => kind switch { "used-in" => "suggested while writing", "mention" => "names", "same-name" => "same name", _ => "connected" })), 12, LoopLook.Ink3)]);
                var row = LoopLook.Clickable(words, () => Pick(other), store.Overview.Source(other)?.Name);
                (row.Padding, row.CornerRadius, row.Margin) = (new(8, 4, 8, 5), new(7), new(-8, 0, -8, 0));
                parts.Add(row);
            }
        }
        panel.MaxHeight = Math.Max(180, frame.ActualHeight - 28);
        panel.Child = new Border { Child = new ScrollViewer { Content = LoopParts.Down(10, [.. parts]), VerticalScrollBarVisibility = ScrollBarVisibility.Auto, Focusable = false, Padding = new(16) }, Background = Theme.Solid(0xF7151513), BorderBrush = LoopLook.Line, BorderThickness = new(1), CornerRadius = new(14) };
        panel.Visibility = Visibility.Visible;
    }

    private void Pick(string other) { if (map.Network.IndexOf(other) != null) { map.Pin(other); using var dark = LoopLook.As(true); Impact(); } else store.Select(other); }

    private UIElement Row(LoopImpact.Row row)
    {
        const int Named = 4;
        var source = store.Overview.Source(row.Other);
        var name = LoopLook.Text(source?.Name ?? "Removed file", 13, weight: FontWeights.Medium);
        var inside = new List<UIElement?> { LoopParts.Row([TypeIcon.View(source?.Extension ?? "", 16)], name, [LoopParts.Tag(LoopImpact.Word(row.Health), Ink(row.Health) ?? LoopLook.Ink2)]) };
        if (source != null) inside.Add(LoopLook.Text("in " + Place(row.Other), 12, LoopLook.SkyInk));
        foreach (var link in row.Links.Take(Named))
        {
            inside.Add(LoopLook.Text(link.Words, 12.5, Ink(link.Health) ?? LoopLook.Ink2, wrap: true));
            if (link.Issue is { Length: > 0 } issue && link.Health != LoopHealth.Current) inside.Add(LoopLook.Text(issue, 11.5, LoopLook.Ink3, wrap: true));
        }
        if (Math.Max(row.Count, row.Links.Length) - Math.Min(Named, row.Links.Length) is > 0 and var more && row.Links.Length > 0) inside.Add(LoopLook.Text($"and {LoopFormat.Of(more, "more value")}", 12, LoopLook.Ink3));
        var card = LoopLook.Clickable(LoopParts.Down(3, [.. inside]), () => Pick(row.Other), $"Show what depends on {source?.Name ?? "this file"}");
        (card.Padding, card.CornerRadius, card.BorderBrush, card.BorderThickness) = (new(11, 9, 11, 10), new(10), LoopLook.Line, new(1));
        return card;
    }
}

/// <summary>The drawing itself: directories in a ring, their files around them, and the lines between.</summary>
internal sealed class LoopNetworkMap : FrameworkElement
{
    private const double Padding = 52, Grid = 24, Reach = 5;
    private readonly LoopStore store;
    private double zoom = 1;
    private Vector pan;
    private Point? pressed;
    private Vector panned;
    private bool dragged;
    private HashSet<int> labelled = [];
    private Dictionary<int, LoopHealth> health = [];

    internal LoopNetwork Network { get; private set; } = LoopNetwork.Empty;
    internal int? Over { get; private set; }
    internal (int One, int Two)? OverPair { get; private set; }
    internal string? Pinned { get; private set; }
    internal bool IsWhole => zoom == 1 && pan == default;
    internal event Action? Hovered, Moved;
    internal event Action<LoopNetwork.Node?>? Clicked;

    internal LoopNetworkMap(LoopStore store) { this.store = store; ClipToBounds = true; }

    internal void Show(LoopNetwork network, bool fits)
    {
        (Network, labelled, health, Over, OverPair) = (network, network.Labelled(10), network.Health(), null, null);
        labelled.UnionWith(health.Keys);
        if (fits) (zoom, pan) = (1, default);
        InvalidateVisual();
    }
    internal void Pin(string? id) { Pinned = id; InvalidateVisual(); }
    internal void Fit() { (zoom, pan) = (1, default); InvalidateVisual(); Moved?.Invoke(); }

    /// <summary>What is under the pointer stays under it.</summary>
    internal void Zoom(double by, Point at)
    {
        var next = Math.Clamp(zoom * by, 0.5, 4);
        var from = at - new Point(ActualWidth / 2, (ActualHeight - Padding * 0.6) / 2);
        pan = from - (from - pan) * (next / zoom);
        zoom = next;
        InvalidateVisual();
        Moved?.Invoke();
    }

    private Point Place(LoopNetwork.Node node) => new(ActualWidth / 2 + pan.X + node.X * Math.Max(1, ActualWidth - Padding * 2) / 2 * zoom, (ActualHeight - Padding * 0.6) / 2 + pan.Y + node.Y * Math.Max(1, ActualHeight - Padding * 2.6) / 2 * zoom);
    private double Radius(LoopNetwork.Node node) => node.Radius * (node.IsHub ? 1.35 : 1) * Math.Clamp(zoom, 0.8, 1.6);
    private static Point Bend(Point from, Point to) => new((from.X + to.X) / 2 - (to.Y - from.Y) * 0.12, (from.Y + to.Y) / 2 + (to.X - from.X) * 0.12);

    protected override HitTestResult HitTestCore(PointHitTestParameters hit) => new PointHitTestResult(this, hit.HitPoint);

    // MARK: The pointer

    private int? Hit(Point at)
    {
        int? best = null;
        var nearest = double.MaxValue;
        for (var i = 0; i < Network.Nodes.Count; i++) if ((Place(Network.Nodes[i]) - at).Length is var far && far < nearest) (best, nearest) = (i, far);
        return best is { } node && nearest <= Radius(Network.Nodes[node]) + 6 ? node : null;
    }

    private (int, int)? HitLine(Point at)
    {
        (int, int)? best = null;
        var nearest = Reach;
        foreach (var line in Network.Lines.Where(line => line.Kind != "member"))
        {
            Point from = Place(Network.Nodes[line.From]), to = Place(Network.Nodes[line.To]), control = Bend(from, to), before = from;
            if (!Rect.Inflate(new(from, to), Reach * 6, Reach * 6).Contains(at)) continue;
            for (var step = 1; step <= 14; step++)
            {
                double t = step / 14.0, u = 1 - t;
                var next = new Point(u * u * from.X + 2 * u * t * control.X + t * t * to.X, u * u * from.Y + 2 * u * t * control.Y + t * t * to.Y);
                var way = next - before;
                var along = way.LengthSquared == 0 ? 0 : Math.Clamp((at - before) * way / way.LengthSquared, 0, 1);
                var gap = (at - (before + way * along)).Length;
                if (gap <= nearest) (best, nearest) = ((line.From, line.To), gap);
                before = next;
            }
        }
        return best;
    }

    protected override void OnMouseMove(MouseEventArgs e)
    {
        var at = e.GetPosition(this);
        if (pressed is { } from && e.LeftButton == MouseButtonState.Pressed)
        {
            if (!dragged && (at - from).Length < 4) return;
            dragged = true;
            pan = panned + (at - from);
            InvalidateVisual();
            return;
        }
        var node = Hit(at);
        var line = node == null ? HitLine(at) : null;
        if (node == Over && line == OverPair) return;
        (Over, OverPair) = (node, line);
        Cursor = node != null ? Cursors.Hand : Cursors.Arrow;
        InvalidateVisual();
        Hovered?.Invoke();
    }
    protected override void OnMouseLeave(MouseEventArgs e) { if (Over == null && OverPair == null) return; (Over, OverPair) = (null, null); InvalidateVisual(); Hovered?.Invoke(); }
    protected override void OnMouseLeftButtonDown(MouseButtonEventArgs e) { (pressed, panned, dragged) = (e.GetPosition(this), pan, false); CaptureMouse(); }
    protected override void OnMouseLeftButtonUp(MouseButtonEventArgs e)
    {
        if (pressed == null) return;
        pressed = null;
        ReleaseMouseCapture();
        if (dragged) { Moved?.Invoke(); return; }
        Clicked?.Invoke(Hit(e.GetPosition(this)) is { } node ? Network.Nodes[node] : null);
    }
    protected override void OnMouseWheel(MouseWheelEventArgs e) { e.Handled = true; Zoom(Math.Pow(1.0014, e.Delta), e.GetPosition(this)); }

    // MARK: Drawing

    protected override void OnRender(DrawingContext drawing)
    {
        using var dark = LoopLook.As(true);
        if (ActualWidth < 10 || Network.Nodes.Count == 0) return;
        var dot = Theme.Tint(((SolidColorBrush)LoopLook.Ink).Color, 0.07);
        for (var y = pan.Y % Grid; y < ActualHeight; y += Grid) for (var x = pan.X % Grid; x < ActualWidth; x += Grid) drawing.DrawRectangle(dot, null, new(x, y, 1.5, 1.5));
        var nodes = Network.Nodes;
        var pinned = Network.IndexOf(Pinned ?? store.Selected);
        var query = store.SearchText.Trim();
        HashSet<int>? lit = Over is { } over ? [.. Network.Neighbours(over), over] : OverPair is { } two ? [two.One, two.Two]
            : query.Length > 0 ? Enumerable.Range(0, nodes.Count).Where(i => nodes[i].IsHub || nodes[i].Label.Contains(query, StringComparison.CurrentCultureIgnoreCase)).ToHashSet()
            : Pinned != null && Network.IndexOf(Pinned) is { } held ? [.. Network.Neighbours(held), held] : null;
        Color Own(LoopNetwork.Node node) => HostSettings.Current.ColorOf(node.DirectoryId).Wpf();
        Color ink = ((SolidColorBrush)LoopLook.Ink).Color, sky = ((SolidColorBrush)LoopLook.Sky).Color;
        Color? Trouble(LoopHealth state) => state switch { LoopHealth.Unverified => ((SolidColorBrush)LoopLook.Rope).Color, LoopHealth.Changed => Color.FromRgb(0xF2, 0xB8, 0x4B), LoopHealth.Missing => Color.FromRgb(0xE5, 0x65, 0x4B), _ => null };

        foreach (var line in Network.Lines)
        {
            Point from = Place(nodes[line.From]), to = Place(nodes[line.To]);
            var bright = lit == null || lit.Contains(line.From) && lit.Contains(line.To);
            if (line.Kind == "member") { drawing.DrawLine(new(Theme.Tint(Own(nodes[line.From]), bright ? lit != null ? 0.4 : 0.22 : 0.05), 1), from, to); continue; }
            var trouble = line.Kind == "link" ? Trouble(line.Health) : null;
            var pair = OverPair is { } both && (both == (line.From, line.To) || both == (line.To, line.From));
            var focused = pair || Over is { } hot && (line.From == hot || line.To == hot);
            var opacity = focused ? 0.95 : OverPair != null ? 0.05 : bright ? Over != null ? 0.9 : trouble != null ? 0.85 : line.Crosses ? 0.5 : 0.28 : trouble != null ? 0.15 : 0.05;
            var pen = new Pen(Theme.Tint(trouble ?? (line.Crosses ? sky : ink), opacity), 1 + 0.55 * Math.Min(3, line.Weight) + (pair ? 1.5 : 0) + (trouble != null ? 0.5 : 0)) { StartLineCap = PenLineCap.Round, EndLineCap = PenLineCap.Round };
            if (line.Kind == "same-name") pen.DashStyle = new([2, 2.6], 0);
            var curve = new StreamGeometry();
            using (var path = curve.Open()) { path.BeginFigure(from, false, false); path.QuadraticBezierTo(Bend(from, to), to, true, false); }
            curve.Freeze();
            drawing.DrawGeometry(null, pen, curve);
        }

        Rect Box(int index) { var center = Place(nodes[index]); var radius = Radius(nodes[index]); return new(center.X - radius, center.Y - radius, radius * 2, radius * 2); }
        for (var i = 0; i < nodes.Count; i++)
        {
            var node = nodes[i];
            var center = Place(node);
            var radius = Radius(node);
            if (lit != null && !lit.Contains(i)) drawing.PushOpacity(0.22); else drawing.PushOpacity(1);
            if (node.IsHub)
            {
                var own = Own(node);
                drawing.DrawEllipse(Theme.Tint(own, 0.1), null, center, radius + 7, radius + 7);
                drawing.DrawEllipse(LoopLook.Raise, new(Theme.Solid(own), 2), center, radius, radius);
                var letters = Words(LoopActivity.Monogram(node.Label), 13, Theme.Solid(own), FontWeights.Bold);
                drawing.DrawText(letters, new(center.X - letters.Width / 2, center.Y - letters.Height / 2));
            }
            else
            {
                var amount = double.IsFinite(node.Activity) ? Math.Clamp(node.Activity, 0, 1) : 0;
                byte Mix(byte from, byte to) => (byte)Math.Round(from + (to - from) * amount);
                drawing.DrawEllipse(Theme.Solid(Color.FromRgb(Mix(0x5A, 0xD4), Mix(0x5A, 0xF7), Mix(0x54, 0x5C))), new(LoopLook.Panel, 1.5), center, radius, radius);
                if (health.TryGetValue(i, out var state) && Trouble(state) is { } trouble) drawing.DrawEllipse(null, new(Theme.Solid(trouble), 1.5), center, radius + 2.5, radius + 2.5);
                if (i == Over || i == pinned) drawing.DrawEllipse(null, new(LoopLook.Ink, 1.5), center, radius + 4, radius + 4);
            }
            drawing.Pop();
        }

        int[] ends = OverPair is { } joined ? [joined.One, joined.Two] : [];
        int[] first = [.. new[] { Over, pinned }.OfType<int>(), .. ends];
        var focus = first.ToHashSet();
        var taken = Enumerable.Range(0, nodes.Count).Where(i => nodes[i].IsHub || focus.Contains(i)).Select(Box).ToList();
        foreach (var i in first.Concat(Enumerable.Range(0, nodes.Count).Where(i => nodes[i].IsHub)).Concat(labelled.OrderByDescending(i => nodes[i].Activity)).Distinct())
        {
            var node = nodes[i];
            var special = focus.Contains(i);
            if (!special && lit != null && !lit.Contains(i)) continue;
            var text = Words(node.Label, node.IsHub ? 13 : 12, node.IsHub || special ? LoopLook.Ink : LoopLook.Ink2, node.IsHub ? FontWeights.SemiBold : FontWeights.Normal);
            (text.MaxTextWidth, text.MaxLineCount, text.Trimming) = (220, 1, TextTrimming.CharacterEllipsis);
            var shape = Box(i);
            var place = new Rect(Math.Clamp(shape.X + shape.Width / 2 - text.Width / 2, 6, Math.Max(6, ActualWidth - text.Width - 6)), shape.Bottom + (node.IsHub ? 7 : 5), text.Width, text.Height);
            if (!special && taken.Any(other => Rect.Inflate(other, 4, 1).IntersectsWith(place))) continue;
            taken.Add(place);
            if (node.IsHub || special) drawing.DrawRoundedRectangle(Theme.Tint(((SolidColorBrush)LoopLook.Panel).Color, 0.85), null, Rect.Inflate(place, 5, 2), 6, 6);
            drawing.DrawText(text, place.TopLeft);
        }

        // What joins them, on the lines being pointed at.
        var tags = OverPair is { } asked ? [(asked.One, asked.Two)] : Over is { } from2 ? Network.Neighbours(from2).Where(i => !nodes[i].IsHub).Order().Select(i => (from2, i)).ToArray() : [];
        if (OverPair == null) taken.AddRange(Enumerable.Range(0, nodes.Count).Select(Box));
        foreach (var (a, b) in tags)
        {
            if (Network.Tag(a, b) is not { } tag) continue;
            Point start = Place(nodes[a]), end = Place(nodes[b]), control = Bend(start, end);
            var middle = new Point(0.25 * start.X + 0.5 * control.X + 0.25 * end.X, 0.25 * start.Y + 0.5 * control.Y + 0.25 * end.Y);
            var text = Words(tag.Text, 11, tag.Crosses ? LoopLook.Sky : LoopLook.Ink, FontWeights.Medium);
            var back = new Rect(middle.X - text.Width / 2 - 7, middle.Y - text.Height / 2 - 3, text.Width + 14, text.Height + 6);
            if (OverPair == null && taken.Any(other => other.IntersectsWith(back))) continue;
            taken.Add(back);
            drawing.DrawRoundedRectangle(LoopLook.Raise, new(Theme.Tint(tag.Crosses ? sky : ink, 0.35), 1), back, back.Height / 2, back.Height / 2);
            drawing.DrawText(text, new(back.X + 7, back.Y + 3));
        }
    }

    private FormattedText Words(string text, double size, Brush ink, FontWeight weight) => new(text, CultureInfo.CurrentCulture, FlowDirection.LeftToRight, new Typeface(Theme.Font, FontStyles.Normal, weight, FontStretches.Normal), size, ink, VisualTreeHelper.GetDpi(this).PixelsPerDip);
}
