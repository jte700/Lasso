using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Media.Effects;
using System.Windows.Shapes;
using System.Windows.Threading;
using Lasso.Windows.Core;

namespace Lasso.Windows.Ui;

/// <summary>
/// How The Loop opens the first time: the tour's four steps, then a card of dots with Begin on it, then the
/// directories Lasso reads. Mirrors LoopOpening and LoopTour.
/// </summary>
internal sealed class LoopTour : Grid
{
    private enum Stage { Tour, Welcome, Directories, Leaving }
    private readonly LassoHost host;
    private readonly LoopStore store;
    private readonly Action done;
    private readonly Border card = new() { HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center, ClipToBounds = true, BorderThickness = new(1), RenderTransformOrigin = new(0.5, 0.5) };
    private readonly ScaleTransform spread = new(1, 1);
    private readonly DirectoryTicks ticks = new();
    private readonly DispatcherTimer again = new() { Interval = TimeSpan.FromSeconds(5) };
    private readonly Stopwatch clock = Stopwatch.StartNew();
    private Stage stage = Stage.Tour;
    private int step;
    private LoopTourDemo? demo;
    private Grid? captions;
    private DotField? dots;
    private string query = "";
    private Border? slab;

    internal LoopTour(LassoHost host, LoopStore store, Action done)
    {
        (this.host, this.store, this.done) = (host, store, done);
        (Background, Focusable, FocusVisualStyle) = (Theme.Solid(0x6B000000), true, null);
        card.RenderTransform = spread;
        Children.Add(card);
        SizeChanged += (_, _) => Fit();
        PreviewKeyDown += Pressed;
        again.Tick += (_, _) => { if (stage == Stage.Directories) store.Reload(); };
        Loaded += (_, _) => { CompositionTarget.Rendering += Tick; store.Changed += Read; if (Moves) Pop(); };
        Unloaded += (_, _) => { CompositionTarget.Rendering -= Tick; store.Changed -= Read; again.Stop(); };
        Draw();
    }

    private static bool Moves => SystemParameters.ClientAreaAnimation;
    private void Read() { if (stage == Stage.Directories) DrawDirectories(); }

    // MARK: The card

    private Size CardSize()
    {
        double wide = Math.Max(320, ActualWidth), tall = Math.Max(320, ActualHeight);
        if (stage == Stage.Tour) return new(Math.Min(456, wide - 64), Math.Min(700, tall - 56));
        double width = Math.Min(940, wide - 96), least = Math.Min(560, tall - 110);
        return new(width, stage == Stage.Welcome ? least : Math.Min(tall - 56, Math.Max(least, StepTall + 96)));
    }
    private void Fit()
    {
        var size = CardSize();
        (card.Width, card.Height, card.CornerRadius) = (size.Width, size.Height, new(30));
        card.Clip = new RectangleGeometry(new(0, 0, size.Width, size.Height), 30, 30);
        if (slab != null && stage == Stage.Directories) (slab.Width, slab.Height) = (Math.Min(560, size.Width - 96), Math.Min(StepTall, size.Height - 96));
    }
    private void Pop()
    {
        var ease = new BackEase { Amplitude = 0.25, EasingMode = EasingMode.EaseOut };
        foreach (var way in new[] { ScaleTransform.ScaleXProperty, ScaleTransform.ScaleYProperty }) spread.BeginAnimation(way, new DoubleAnimation(0.9, 1, TimeSpan.FromSeconds(0.45)) { EasingFunction = ease });
        card.BeginAnimation(OpacityProperty, new DoubleAnimation(0, 1, TimeSpan.FromSeconds(0.25)));
    }

    private void Draw()
    {
        (demo, captions, dots, slab) = (null, null, null, null);
        (card.Background, card.BorderBrush) = stage == Stage.Tour ? (TourLook.Card, (Brush)Theme.Solid(0x0F000000)) : (LoopLook.Panel, Theme.Solid(0x1AFFFFFF));
        Fit();
        card.Child = stage == Stage.Tour ? Tour() : Opening();
        clock.Restart();
        Tick(null, EventArgs.Empty);
    }
    private void Go(Stage next) { stage = next; using var dark = LoopLook.As(true); Draw(); if (Moves) card.Child.BeginAnimation(OpacityProperty, new DoubleAnimation(0, 1, TimeSpan.FromSeconds(0.35))); Focus(); }

    private void Pressed(object sender, KeyEventArgs e)
    {
        if (stage == Stage.Tour)
        {
            if (e.Key is Key.Right or Key.Enter) Next();
            else if (e.Key == Key.Left) Turn(-1);
            else if (e.Key == Key.Escape) Go(Stage.Welcome);
            else return;
        }
        else if (e.Key != Key.Enter || Keyboard.FocusedElement is TextBox) return;
        else if (stage == Stage.Welcome) Begin();
        else if (stage == Stage.Directories) Finish();
        e.Handled = true;
    }

    /// <summary>Draws the moment the demo is at.</summary>
    private void Tick(object? sender, EventArgs e)
    {
        if (!IsVisible && sender != null) return;
        dots?.Step(clock.Elapsed.TotalSeconds);
        if (stage != Stage.Tour) return;
        var at = TourStep.All[step];
        var time = new DemoTime(Moves ? clock.Elapsed.TotalSeconds % at.Loop : at.Still, at.Loop);
        demo?.Show(time);
        for (var index = 0; captions != null && index < at.Log.Length; index++)
        {
            var shown = time.Span(at.Log[index].At, index + 1 < at.Log.Length ? at.Log[index + 1].At : at.Loop, 0.3);
            captions.Children[index].Opacity = shown;
            ((TranslateTransform)captions.Children[index].RenderTransform).Y = 5 * (1 - shown);
        }
    }

    // MARK: The tour

    private void Next() { if (step == TourStep.All.Length - 1) Go(Stage.Welcome); else Turn(1); }
    private void Turn(int by)
    {
        if (step + by < 0 || step + by >= TourStep.All.Length) return;
        step += by;
        Draw();
        if (!Moves || card.Child is not DockPanel { Children: { } parts } || parts[^1] is not FrameworkElement page) return;
        var slide = new TranslateTransform();
        page.RenderTransform = slide;
        slide.BeginAnimation(TranslateTransform.XProperty, new DoubleAnimation(44 * by, 0, TimeSpan.FromSeconds(0.4)) { EasingFunction = new CubicEase { EasingMode = EasingMode.EaseOut } });
        page.BeginAnimation(OpacityProperty, new DoubleAnimation(0, 1, TimeSpan.FromSeconds(0.3)));
    }

    private static Border Round(UIElement content, Action action, string name, Brush fill, Brush over, double height, Thickness inside, Brush? edge = null)
    {
        var button = Theme.Clickable(content, action, name, focusable: true);
        (button.Background, button.Height, button.Padding, button.CornerRadius, button.BorderBrush, button.BorderThickness, button.Cursor) = (fill, height, inside, new(height / 2), edge, new(edge == null ? 0 : 1), Cursors.Arrow);
        button.MouseEnter += (_, _) => button.Background = over;
        button.MouseLeave += (_, _) => button.Background = fill;
        return button;
    }

    private UIElement Tour()
    {
        var at = TourStep.All[step];
        var panel = new DockPanel();
        var head = new Border { Child = LoopParts.Row([Theme.Text(at.Header, 14, TourLook.Ink2, FontWeights.Medium)], null, [Theme.Text($"{step + 1} of {TourStep.All.Length}", 13, TourLook.Ink3)]), Padding = new(26, 20, 26, 6) };
        DockPanel.SetDock(head, Dock.Top);
        var spots = LoopParts.Across(6, [.. TourStep.All.Select((_, index) => (UIElement)new Rectangle { Width = index == step ? 18 : 6, Height = 6, RadiusX = 3, RadiusY = 3, Fill = index == step ? TourLook.Ink : Theme.Solid(0x2E1B1F17) })]);
        var skip = Round(Theme.Text("Skip tour", 13, TourLook.Ink3, FontWeights.Medium), () => Go(Stage.Welcome), "Go straight to Begin; the tour can be started again from there", Brushes.Transparent, TourLook.Panel, 30, new(10, 6, 10, 0));
        var back = Round(Theme.Icon("\uE72B", 12, TourLook.Ink), () => Turn(-1), "Back", TourLook.Card, TourLook.Panel, 36, new(11, 11, 11, 0), TourLook.Line);
        back.Visibility = step == 0 ? Visibility.Hidden : Visibility.Visible;
        var next = Round(LoopParts.Across(7, Theme.Text(step == TourStep.All.Length - 1 ? "Continue" : "Next", 14, Brushes.White, FontWeights.Medium), Theme.Icon("\uE72A", 10, Brushes.White)), Next, "Next", TourLook.Ink, Theme.Solid(0xDB1B1F17), 36, new(18, 8, 16, 0));
        spots.HorizontalAlignment = HorizontalAlignment.Center;
        var foot = new Border { Child = LoopParts.Row([skip], spots, [back, next]), Padding = new(16, 12, 20, 20) };
        DockPanel.SetDock(foot, Dock.Bottom);

        var page = new DockPanel { Margin = new(26, 14, 26, 0) };
        var title = Theme.Text(at.Title, step == 0 ? 32 : 27, TourLook.Ink, FontWeights.SemiBold, true);
        var words = Theme.Text(at.Body, 15, TourLook.Ink2, wrap: true);
        words.LineHeight = 22;
        var top = LoopParts.Down(10, title, words);
        DockPanel.SetDock(top, Dock.Top);
        captions = new() { Height = 22 };
        foreach (var line in at.Log)
        {
            var row = LoopParts.Across(9, new Ellipse { Width = 7, Height = 7, Fill = TourLook.Of(line.Tone) }, Theme.Text(line.Text, 14.5, TourLook.Ink, FontWeights.Medium));
            row.RenderTransform = new TranslateTransform();
            captions.Children.Add(row);
        }
        // A short window drops the caption first, so the demo keeps its room.
        var caption = LoopParts.Down(6, captions, Theme.Text(at.Hint, 13, TourLook.Ink3, wrap: true));
        caption.Visibility = CardSize().Height >= 560 ? Visibility.Visible : Visibility.Collapsed;
        DockPanel.SetDock(caption, Dock.Bottom);
        page.Children.Add(top);
        page.Children.Add(caption);
        page.Children.Add(step == 0 ? new Mascot3D { Margin = new(0, 8, 0, 8) } : demo = new LoopTourDemo(step) { Margin = new(-14, 10, -14, 10) });
        panel.Children.Add(head);
        panel.Children.Add(foot);
        panel.Children.Add(page);
        return panel;
    }

    // MARK: Begin

    private UIElement Opening()
    {
        dots = new() { Fade = stage == Stage.Welcome ? 0 : 0.6 };
        var layers = new Grid { Children = { dots } };
        if (stage == Stage.Welcome)
        {
            layers.Children.Add(new TextBlock { Text = "The Loop", FontFamily = Theme.Font, FontSize = 54, FontWeight = FontWeights.Medium, Foreground = LoopLook.Ink, HorizontalAlignment = HorizontalAlignment.Left, VerticalAlignment = VerticalAlignment.Bottom, Margin = new(34, 0, 0, 24), IsHitTestVisible = false });
            var words = Theme.Text("Begin", 18, Brushes.White, FontWeights.Medium);
            (words.HorizontalAlignment, words.VerticalAlignment) = (HorizontalAlignment.Center, VerticalAlignment.Center);
            var begin = Round(words, Begin, "Begin", Theme.Solid(0x33FFFFFF), Theme.Solid(0x4DFFFFFF), 58, new(0), Theme.Solid(0x33FFFFFF));
            (begin.Width, begin.CornerRadius, begin.HorizontalAlignment, begin.VerticalAlignment, begin.ToolTip) = (136, new(20), HorizontalAlignment.Center, VerticalAlignment.Center, null);
            layers.Children.Add(begin);
            var link = Round(LoopParts.Across(6, Theme.Icon("\uE768", 11, Brushes.White), Theme.Text("How Lasso works", 13, Brushes.White, FontWeights.Medium)), () => { step = 0; Go(Stage.Tour); }, "Show the tour again", Theme.Solid(0x14FFFFFF), Theme.Solid(0x24FFFFFF), 30, new(12, 6, 12, 0));
            (link.HorizontalAlignment, link.VerticalAlignment, link.Margin) = (HorizontalAlignment.Right, VerticalAlignment.Bottom, new(0, 0, 30, 34));
            layers.Children.Add(link);
            return layers;
        }
        slab = new() { HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center, CornerRadius = new(28), Background = Theme.Solid(0xEB242421), BorderBrush = Theme.Solid(0x33FFFFFF), BorderThickness = new(1), Effect = new DropShadowEffect { BlurRadius = 40, ShadowDepth = 12, Direction = 270, Opacity = 0.35 } };
        layers.Children.Add(slab);
        Fit();
        DrawDirectories();
        return layers;
    }

    private void Begin() { store.Reload(); Go(Stage.Directories); again.Start(); }

    private void Finish()
    {
        if (stage != Stage.Directories) return;
        foreach (var (id, on) in ticks.Changes(Listed)) host.SetDirectory(id, on);
        stage = Stage.Leaving;
        again.Stop();
        if (!Moves) { done(); return; }
        // The card spreads outward and is gone, and the library comes into focus.
        var ease = new CubicEase { EasingMode = EasingMode.EaseIn };
        foreach (var way in new[] { ScaleTransform.ScaleXProperty, ScaleTransform.ScaleYProperty }) spread.BeginAnimation(way, new DoubleAnimation(1.4, TimeSpan.FromSeconds(0.45)) { EasingFunction = ease });
        var gone = new DoubleAnimation(0, TimeSpan.FromSeconds(0.45)) { EasingFunction = ease };
        gone.Completed += (_, _) => done();
        BeginAnimation(OpacityProperty, gone);
    }

    // MARK: Directories

    private const double RowTall = 60, RowGap = 6, HeadTall = 112, FootTall = 84, FilterTall = 44;
    private const int RowsInView = 5, FilterOver = 8;
    private List<LoopDirectory> Listed => [.. store.Folders(false), .. store.Folders(true)];
    /// <summary>Half of the next row shows when there are more, so the list reads as one that scrolls.</summary>
    private double StepTall { get { var rows = Listed.Count; return !store.HasLoaded || rows == 0 ? HeadTall + 96 + FootTall : HeadTall + (rows > FilterOver ? FilterTall : 0) + Math.Min(rows, RowsInView) * (RowTall + RowGap) + (rows > RowsInView ? RowTall / 2 : 0) + FootTall; } }

    private ScrollViewer? listing;
    private TextBox? filter;
    private void DrawDirectories()
    {
        if (slab == null) return;
        using var dark = LoopLook.As(true);
        Fit();
        var all = Listed;
        ticks.Meet(all);
        var typing = filter?.IsKeyboardFocused == true;
        var at = listing?.VerticalOffset ?? 0;
        var panel = new DockPanel();
        var said = !store.HasLoaded ? "Lasso is opening its library." : all.Count == 0 ? "Pick the folders Lasso should read. Their files become sources you can cite from any app." : "Lasso reads the ones you tick and pauses the rest. Nothing in a folder is changed.";
        var head = new Border { Height = HeadTall, Padding = new(28, 24, 28, 0), Child = LoopParts.Down(6, LoopParts.Row([Theme.Text(all.Count == 0 ? "Choose your directories" : "Your directories", 26, Brushes.White, FontWeights.Medium)], null, all.Count == 0 ? [] : [Theme.Text($"{ticks.Count(all)} of {all.Count} ticked", 13, Theme.Solid(0x99FFFFFF))]), Theme.Text(said, 13.5, Theme.Solid(0xA8FFFFFF), wrap: true)) };
        DockPanel.SetDock(head, Dock.Top);
        panel.Children.Add(head);
        var add = all.Count == 0 ? null : Pill("Add More…", host.AddDirectories, false, "Choose more folders for Lasso to read");
        var foot = new Border { Height = FootTall, Padding = new(22, 0, 22, 0), Child = LoopParts.Row(add == null ? [] : [add], null, [Pill(all.Count == 0 ? "Skip" : "Next", Finish, all.Count > 0, null)]) };
        DockPanel.SetDock(foot, Dock.Bottom);
        panel.Children.Add(foot);

        var shown = all.Where(each => query.Trim().Length == 0 || each.Name.Contains(query.Trim(), StringComparison.CurrentCultureIgnoreCase) || each.RootPath.Contains(query.Trim(), StringComparison.CurrentCultureIgnoreCase)).ToArray();
        if (all.Count > FilterOver)
        {
            var (frame, box) = LoopParts.Field($"Filter {all.Count} directories…", query, "\uE721");
            box.TextChanged += (_, _) => { query = box.Text; DrawDirectories(); };
            filter = box;
            var folders = shown.Where(each => !each.IsApp).ToArray();
            var every = folders.Length > 0 && folders.All(ticks.Has);
            var tool = LoopLook.Button(every ? "Deselect All" : "Select All", () => { ticks.Set(folders, !every); DrawDirectories(); });
            var row = new Border { Child = LoopParts.Row([], frame, folders.Length == 0 ? [] : [tool]), Height = FilterTall, Padding = new(18, 0, 18, 10) };
            DockPanel.SetDock(row, Dock.Top);
            panel.Children.Add(row);
            if (typing) { box.Loaded += (_, _) => { box.Focus(); box.CaretIndex = box.Text.Length; }; }
        }
        if (!store.HasLoaded) panel.Children.Add(LoopParts.Loading(store.Problem == null ? "Reading your library…" : "Waiting for Lasso’s library…"));
        else if (all.Count == 0)
        {
            var words = LoopParts.Down(8, Theme.Icon("\uE8F4", 22, Brushes.White), Theme.Text("Add Directories…", 14, Brushes.White, FontWeights.Medium));
            (words.HorizontalAlignment, words.VerticalAlignment) = (HorizontalAlignment.Center, VerticalAlignment.Center);
            var pick = Theme.Clickable(new Grid { Children = { new Rectangle { RadiusX = 18, RadiusY = 18, Stroke = Theme.Solid(0x4DFFFFFF), StrokeThickness = 1.2, StrokeDashArray = [4, 4] }, words } }, host.AddDirectories, "Choose folders for Lasso to read", focusable: true);
            (pick.Margin, pick.Background) = (new(20, 0, 20, 4), Brushes.Transparent);
            panel.Children.Add(pick);
        }
        else if (shown.Length == 0) { var none = Theme.Text("No matching directories", 13.5, Theme.Solid(0x99FFFFFF)); (none.HorizontalAlignment, none.VerticalAlignment) = (HorizontalAlignment.Center, VerticalAlignment.Center); panel.Children.Add(none); }
        else
        {
            var rows = new StackPanel { Margin = new(16, 0, 16, 0) };
            foreach (var directory in shown) rows.Children.Add(Row(directory));
            var next = new ScrollViewer { Content = rows, VerticalScrollBarVisibility = ScrollBarVisibility.Auto, Focusable = false };
            next.Loaded += (_, _) => next.ScrollToVerticalOffset(at);
            listing = next;
            panel.Children.Add(next);
        }
        slab.Child = panel;
    }

    private static Border Pill(string title, Action action, bool filled, string? help)
    {
        var button = Round(Theme.Text(title, 14, filled ? Theme.Solid(0xFF161614) : Brushes.White, FontWeights.Medium), action, title, filled ? LoopLook.Ink : Theme.Solid(0x1FFFFFFF), filled ? Theme.Solid(0xDEF6F4EC) : Theme.Solid(0x33FFFFFF), 40, new(filled ? 26 : 18, 10, filled ? 26 : 18, 0), filled ? null : Theme.Solid(0x29FFFFFF));
        button.ToolTip = help;
        return button;
    }

    private UIElement Row(LoopDirectory directory)
    {
        var ticked = ticks.Has(directory);
        var mark = new Border { Width = 24, Height = 24, CornerRadius = new(12), Background = ticked ? LoopLook.Sky : Brushes.Transparent, BorderBrush = Theme.Solid(0x57FFFFFF), BorderThickness = new(ticked ? 0 : 1.4), Opacity = directory.IsApp ? 0.55 : 1, Child = ticked ? Theme.Icon("\uE73E", 11, LoopLook.OnSky) : null };
        if (mark.Child is FrameworkElement check) (check.HorizontalAlignment, check.VerticalAlignment) = (HorizontalAlignment.Center, VerticalAlignment.Center);
        var home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        var path = home.Length > 0 && directory.RootPath.StartsWith(home, StringComparison.OrdinalIgnoreCase) ? "~" + directory.RootPath[home.Length..] : directory.RootPath;
        // Where it is, and what going on will do to it when its tick was changed.
        var place = directory.IsApp ? "Connected app" : ticked != directory.Active ? $"{(ticked ? "Will be read" : "Will be paused")} · {path}" : !directory.Active ? $"Paused · {path}" : directory.Offline ? $"Offline · {path}" : path;
        var under = Theme.Text(place, 12, Theme.Solid(0x8CFFFFFF));
        under.TextTrimming = TextTrimming.CharacterEllipsis;
        var icon = LoopParts.Monogram(directory, 22);
        icon.Opacity = ticked ? 1 : 0.5;
        var row = Theme.Clickable(LoopParts.Row([mark, icon], LoopParts.Down(2, Theme.Text(directory.Name, 15, Brushes.White, FontWeights.Medium), under), [Theme.Text(LoopFormat.Of(directory.ListedCount, "file"), 12.5, Theme.Solid(ticked ? 0xA8FFFFFFu : 0x66FFFFFF))], 13), () => { if (directory.IsApp) return; ticks.Toggle(directory); DrawDirectories(); }, directory.Name, focusable: true);
        Brush rest = Theme.Solid(0x12FFFFFF), over = directory.IsApp ? rest : Theme.Solid(0x1CFFFFFF);
        (row.Height, row.Margin, row.Padding, row.CornerRadius, row.Background, row.ToolTip) = (RowTall, new(0, 0, 0, RowGap), new(14, 0, 14, 0), new(16), rest, directory.IsApp ? "Connected apps are switched on and off where they were connected" : ticked ? "Untick to pause this directory" : "Tick for Lasso to read this directory");
        row.MouseEnter += (_, _) => row.Background = over;
        row.MouseLeave += (_, _) => row.Background = rest;
        System.Windows.Automation.AutomationProperties.SetItemStatus(row, ticked ? "Ticked" : "Not ticked");
        return row;
    }
}

/// <summary>A quiet grid of dots that gather in colour round the pointer, or a slow wanderer without one. Mirrors LoopDotField.</summary>
internal sealed class DotField : FrameworkElement
{
    private const double Spacing = 22, Rest = 1.15, Growth = 3.1, Reach = 170, Lean = 7, Follow = 0.16;
    private static readonly Color[] Colors = [Color.FromRgb(0xD4, 0xF7, 0x5C), Color.FromRgb(0x8E, 0xC5, 0xF4), Color.FromRgb(0xD7, 0xBD, 0x85), Color.FromRgb(0x91, 0xA9, 0x84), Color.FromRgb(0xE5, 0x93, 0x7C)];
    private Point? current;
    private double strength, time;
    internal double Fade { get; init; }

    internal void Step(double now)
    {
        if (ActualWidth <= 0) return;
        var moves = SystemParameters.ClientAreaAnimation;
        time = moves ? now : 0;
        var pointer = Mouse.GetPosition(this);
        var over = new Rect(0, 0, ActualWidth, ActualHeight).Contains(pointer) && Window.GetWindow(this)?.IsMouseOver == true;
        var goal = over ? pointer : new(ActualWidth * (0.5 + 0.32 * Math.Sin(time * 0.23)), ActualHeight * (0.5 + 0.28 * Math.Sin(time * 0.31 + 1.2)));
        var from = current ?? goal;
        current = new(from.X + (goal.X - from.X) * Follow, from.Y + (goal.Y - from.Y) * Follow);
        strength += ((over ? 1 : 0.55) - strength) * Follow;
        InvalidateVisual();
    }

    protected override void OnRender(DrawingContext drawing)
    {
        if (current is not { } focus || Fade >= 1) return;
        drawing.PushOpacity(1 - Fade);
        // A slow breath across the resting dots keeps the field alive between visits.
        var quiet = new SolidColorBrush(Color.FromArgb((byte)(255 * (0.1 + 0.025 * Math.Sin(time * 0.9))), 0xF6, 0xF4, 0xEC));
        quiet.Freeze();
        var resting = new StreamGeometry();
        int columns = (int)(ActualWidth / Spacing) + 1, rows = (int)(ActualHeight / Spacing) + 1;
        double left = (ActualWidth - (columns - 1) * Spacing) / 2, top = (ActualHeight - (rows - 1) * Spacing) / 2;
        using (var path = resting.Open())
            for (var row = 0; row < rows; row++)
                for (var column = 0; column < columns; column++)
                {
                    double x = left + column * Spacing, y = top + row * Spacing, dx = x - focus.X, dy = y - focus.Y, distance = Math.Max(1, Math.Sqrt(dx * dx + dy * dy));
                    var near = Math.Max(0, 1 - distance / Reach);
                    var pull = near * near * (3 - 2 * near) * strength;
                    if (pull <= 0.02) { path.BeginFigure(new(x - Rest, y), true, true); path.ArcTo(new(x + Rest, y), new(Rest, Rest), 0, false, SweepDirection.Clockwise, false, false); path.ArcTo(new(x - Rest, y), new(Rest, Rest), 0, false, SweepDirection.Clockwise, false, false); continue; }
                    var color = Colors[(row * 7 + column * 3) % Colors.Length];
                    color.A = (byte)Math.Min(255, 255 * (0.18 + 0.8 * pull));
                    var fill = new SolidColorBrush(color);
                    fill.Freeze();
                    drawing.DrawEllipse(fill, null, new(x + dx / distance * Lean * pull, y + dy / distance * Lean * pull), Rest + Growth * pull, Rest + Growth * pull);
                }
        drawing.DrawGeometry(quiet, null, resting);
        drawing.Pop();
    }
}
