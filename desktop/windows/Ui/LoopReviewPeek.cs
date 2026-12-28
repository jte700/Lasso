using System;
using System.Collections.Generic;
using System.Linq;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Shapes;
using System.Windows.Threading;
using Lasso.Windows.Core;

namespace Lasso.Windows.Ui;

/// <summary>A review's button in the sidebar, and the card that comes out beside it while the pointer rests there. Mirrors LoopReviewPeek.</summary>
internal sealed class LoopReviewPeek
{
    private const double CardWide = 344, Indent = 17, Trunk = 8;
    private static readonly uint[] Colors = [0xFF8EC5F4, 0xFFF472B6, 0xFFA3E635, 0xFFC4B5FD, 0xFF2DD4BF, 0xFFFB923C];
    internal static Brush Color(int index) => Theme.Solid(Colors[index % Colors.Length]);

    private readonly LoopStore store;
    private readonly FrameworkElement sidebar;
    private readonly Popup popup = new() { AllowsTransparency = true, Placement = PlacementMode.Custom, StaysOpen = true, Focusable = false };
    private readonly DispatcherTimer closing = new() { Interval = TimeSpan.FromSeconds(0.22) };
    private string? shown;

    internal LoopReviewPeek(LoopStore store, FrameworkElement sidebar)
    {
        (this.store, this.sidebar) = (store, sidebar);
        closing.Tick += (_, _) => Close();
        sidebar.Unloaded += (_, _) => Close();
        popup.CustomPopupPlacementCallback = (_, target, _) => [new(new(target.Width, 0), PopupPrimaryAxis.Vertical)];
    }

    internal void Close() { closing.Stop(); popup.IsOpen = false; shown = null; }
    private void Open(ReviewMark mark) { Close(); store.Go(LoopStore.Reviews); store.Inbox.Choose(mark.Item.Id); }

    internal UIElement Chip(ReviewMark mark, double inset)
    {
        var color = ((SolidColorBrush)Color(mark.Color)).Color;
        var words = LoopLook.Text(mark.Title, 12.5, LoopLook.Ink);
        words.TextTrimming = TextTrimming.CharacterEllipsis;
        var left = new List<FrameworkElement> { Theme.Icon("\uE73E", 11, Color(mark.Color)) };
        if (People(mark).ToArray() is { Length: > 0 } people) left.Add(Stack(people, 15, 3));
        var chip = Theme.Clickable(LoopParts.Row(left, words, [Theme.Icon("\uE76C", 8, LoopParts.Quiet)], 6), () => Open(mark), "Open " + mark.Title);
        (chip.Height, chip.Padding, chip.Margin, chip.CornerRadius, chip.BorderThickness, chip.ToolTip) = (28, new(8, 0, 8, 0), new(inset, 1, 8, 4), new(8), new(1), null);
        void Lit(bool over) { chip.Background = Theme.Tint(color, over ? 0.18 : 0.10); chip.BorderBrush = Theme.Tint(color, over ? 0.6 : 0.34); }
        Lit(false);
        chip.MouseEnter += (_, _) => { Lit(true); Show(mark, chip); };
        chip.MouseLeave += (_, _) => { Lit(false); closing.Stop(); closing.Start(); };
        return chip;
    }

    /// <summary>The colours of the reviews inside a closed directory or folder.</summary>
    internal static FrameworkElement? Dots(IReadOnlyList<ReviewMark> marks)
    {
        if (marks.Count == 0) return null;
        var dots = LoopParts.Across(3, [.. marks.Take(4).Select(mark => (UIElement)new Ellipse { Width = 6, Height = 6, Fill = Color(mark.Color) })]);
        dots.ToolTip = marks.Count == 1 ? $"{marks[0].Title} waits inside" : $"{string.Join(", ", marks.Select(mark => mark.Title))} wait inside";
        return dots;
    }

    /// <summary>Those asked to look at a review; for a folder's own, who edited in it.</summary>
    private static IEnumerable<(string Name, bool You)> People(ReviewMark mark) => mark.Item.IsRequest ? mark.Item.Reviewers.Select(person => (person.Name, false)) : mark.Item.From.Select(person => (person.Shown, person.IsMe));
    private static FrameworkElement Stack(IEnumerable<(string Name, bool You)> people, double size, int limit)
    {
        var row = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
        foreach (var (name, you) in people.Take(limit)) { var face = Faces.View(name, size, you); if (row.Children.Count > 0) face.Margin = new(-size * 0.2, 0, 0, 0); row.Children.Add(face); }
        return row;
    }
    private static string Names((string Name, bool You)[] people) => string.Join(", ", people.Take(2).Select(person => person.Name)) + (people.Length > 2 ? $" +{people.Length - 2}" : "");

    private void Show(ReviewMark mark, FrameworkElement chip)
    {
        closing.Stop();
        if (shown == mark.Item.Id && popup.IsOpen) return;
        Close();
        shown = mark.Item.Id;
        using var dark = LoopLook.As(true);
        var card = Card(mark);
        popup.Child = card;
        // Out from the sidebar's edge, its title level with the button.
        popup.PlacementTarget = sidebar;
        (popup.HorizontalOffset, popup.VerticalOffset) = (6, chip.TranslatePoint(new(0, 0), sidebar).Y - 12);
        popup.IsOpen = true;
        if (!SystemParameters.ClientAreaAnimation) return;
        var scale = new ScaleTransform(0.55, 0.92);
        (card.RenderTransform, card.RenderTransformOrigin) = (scale, new(0, 0.5));
        var ease = new CubicEase { EasingMode = EasingMode.EaseOut };
        scale.BeginAnimation(ScaleTransform.ScaleXProperty, new DoubleAnimation(1, TimeSpan.FromSeconds(0.24)) { EasingFunction = ease });
        scale.BeginAnimation(ScaleTransform.ScaleYProperty, new DoubleAnimation(1, TimeSpan.FromSeconds(0.24)) { EasingFunction = ease });
        card.BeginAnimation(UIElement.OpacityProperty, new DoubleAnimation(0, 1, TimeSpan.FromSeconds(0.16)));
    }

    private Border Card(ReviewMark mark)
    {
        var item = mark.Item;
        var title = LoopLook.Text(mark.Title, 14, Color(mark.Color), FontWeights.SemiBold);
        title.TextTrimming = TextTrimming.CharacterEllipsis;
        var stack = new StackPanel { Children = { LoopParts.Row([Theme.Icon("\uE73E", 14, Color(mark.Color))], title) } };
        var sources = store.Overview.Sources.Where(source => source.DirectoryId == item.DirectoryId).GroupBy(source => source.Path).ToDictionary(group => group.Key, group => group.First());
        foreach (var row in ReviewTree.Rows(item.Paths)) stack.Children.Add(TreeRow(row, sources.GetValueOrDefault(row.Path), item.DirectoryId));
        if (item.Files > item.Paths.Length) { var more = LoopLook.Text($"+{LoopFormat.Count(item.Files - item.Paths.Length)} more", 12, LoopLook.Ink3); more.Margin = new(Trunk + Indent, 4, 0, 0); stack.Children.Add(more); }
        var rule = LoopLook.Rule();
        rule.Margin = new(0, 12, 0, 11);
        stack.Children.Add(rule);
        var people = People(mark).ToArray();
        if (!item.IsRequest) stack.Children.Add(LoopParts.Across(8, people.Length > 0 ? Stack(people, 20, 4) : null, LoopLook.Text(people.Length == 0 ? "Edited since last approved" : "Edited by " + Names(people), 12.5, LoopLook.Ink2)));
        else
        {
            var asker = item.From.FirstOrDefault();
            var said = item.At == null ? "suggested" : $"suggested {LoopFormat.Age(item.At)} ago";
            var who = LoopParts.Across(8, asker == null ? null : ReviewNotes.Face(asker, 20), asker == null ? null : LoopLook.Text(asker.Shown, 12.5, weight: FontWeights.Medium), LoopLook.Text(asker == null ? LoopFormat.Capitalized(said) : said, 12.5, LoopLook.Ink3));
            stack.Children.Add(LoopParts.Row([who], null, [(FrameworkElement)LoopReviewsPage.PriorityMark(item.Priority)]));
            if (people.Length > 0) { var asked = LoopParts.Across(8, Stack(people, 18, 4), LoopLook.Text(Names(people), 12.5, LoopLook.Ink2)); asked.Margin = new(0, 9, 0, 0); stack.Children.Add(asked); }
        }
        var card = new Border { Child = stack, Width = CardWide, Padding = new(14), Background = LoopLook.Panel, BorderBrush = LoopLook.Line, BorderThickness = new(1), CornerRadius = new(14), Margin = new(0, 0, 12, 12) };
        card.MouseEnter += (_, _) => closing.Stop();
        card.MouseLeave += (_, _) => closing.Start();
        card.MouseLeftButtonDown += (_, _) => Open(mark);
        return card;
    }

    private UIElement TreeRow(ReviewTree.Row row, LoopSource? source, string directory)
    {
        var change = source == null ? null : store.Activity.Files.GetValueOrDefault(source.Id);
        var name = LoopLook.Text(row.Name, 13, LoopLook.Ink, row.IsFolder ? null : FontWeights.Medium);
        name.TextTrimming = TextTrimming.CharacterEllipsis;
        var status = change == null ? "To review" : ChangeWords.Status(change.Change).Title;
        TextBlock? under = null;
        if (!row.IsFolder && change != null)
        {
            var detail = ChangeWords.Detail(change, store.Overview.DirectoryName(directory));
            if (string.Equals(detail, status, StringComparison.CurrentCultureIgnoreCase)) detail = null;
            under = LoopLook.Text(string.Join(" · ", new[] { detail, LoopActivity.EditorName(change, Faces.Me), LoopFormat.Age(change.At) }.Where(part => !string.IsNullOrEmpty(part))), 11.5, LoopLook.Ink3);
            under.TextTrimming = TextTrimming.CharacterEllipsis;
        }
        FrameworkElement icon = row.IsFolder ? Theme.Icon("\uE8B7", 13, LoopLook.Ink2) : TypeIcon.View(LoopFormat.Extension(row.Name), 15);
        var line = LoopParts.Row([icon], LoopParts.Down(2, LoopParts.Row([], name, row.IsFolder ? [] : [LoopLook.Text(status, 11.5, LoopLook.Ink3)], 6), under), gap: 7);
        icon.VerticalAlignment = VerticalAlignment.Top;
        line.Margin = new(Trunk + (row.Depth + 1) * Indent, 5, 0, 4);
        return new Grid { Children = { new Branch(row), line } };
    }

    /// <summary>The lines beside a row: one down from each folder above with more below, and an elbow into the row.</summary>
    private sealed class Branch : FrameworkElement
    {
        private const double Middle = 13, Bend = 6;
        private readonly ReviewTree.Row row;
        internal Branch(ReviewTree.Row row) { this.row = row; IsHitTestVisible = false; }
        protected override void OnRender(DrawingContext drawing)
        {
            var pen = new Pen(Theme.Solid(0x33FFFFFF), 1);
            void Down(double x, double from, double to) => drawing.DrawLine(pen, new(x + 0.5, from), new(x + 0.5, to));
            for (var level = 0; level < row.Continues.Length; level++) if (row.Continues[level]) Down(Trunk + level * Indent, 0, ActualHeight);
            var x = Trunk + row.Depth * Indent;
            Down(x, 0, row.IsLast ? Middle - Bend : ActualHeight);
            var shape = new StreamGeometry();
            using (var path = shape.Open()) { path.BeginFigure(new(x + 0.5, Middle - Bend), false, false); path.QuadraticBezierTo(new(x + 0.5, Middle), new(x + Bend, Middle), true, false); path.LineTo(new(x + Indent - 4, Middle), true, false); }
            drawing.DrawGeometry(null, pen, shape);
        }
    }
}
