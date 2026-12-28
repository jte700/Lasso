using System;
using System.Collections.Generic;
using System.Linq;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using Lasso.Windows.Core;
using Lasso.Windows.Ui;

namespace Lasso.Windows.Assist;

/// <summary>The source switcher at the caret: where suggestions come from, and which AI writes. Mirrors ScopeSwitcher.swift.</summary>
internal sealed class ScopePill(SourceScope scope, WriterChoice writers) : Popover(22)
{
    private const int VisibleRows = 10;
    private Rect caret;
    private IReadOnlyList<int> rows = [];
    private int highlighted;

    internal bool OnWriters { get; private set; }
    internal bool IsListing { get; private set; }
    internal string Query { get; private set; } = "";
    internal int FolderIndex { get; private set; }
    internal int WriterIndex { get; set; }
    /// <summary>A folder in the held list was clicked.</summary>
    internal event Action? Chosen;

    internal void Open(Rect at)
    {
        caret = at;
        OnWriters = IsListing = false;
        Query = "";
        FolderIndex = scope.ChosenIndex;
        WriterIndex = writers.ChosenIndex;
        Draw();
    }

    internal void MoveTo(Rect at) { caret = at; Settle(at); }

    internal void Move(int by)
    {
        if (IsListing)
        {
            if (rows.Count == 0) return;
            highlighted = ((highlighted + by) % rows.Count + rows.Count) % rows.Count;
            FolderIndex = rows[highlighted];
        }
        else if (OnWriters) WriterIndex = writers.Index(WriterIndex, by);
        else FolderIndex = scope.Index(FolderIndex, by);
        Draw();
    }

    internal void SwitchRow(int by) { if (by == 0) return; IsListing = false; Query = ""; OnWriters = !OnWriters; Draw(); }

    /// <summary>Holding the key shows every folder at once, filtered by typing.</summary>
    internal void List(string query)
    {
        if (OnWriters) return;
        rows = scope.FilteredIndexes(query);
        highlighted = IsListing ? 0 : Math.Max(0, rows.ToList().IndexOf(FolderIndex));
        IsListing = true;
        Query = query;
        if (rows.Count > 0) FolderIndex = rows[highlighted];
        Draw();
    }

    internal override void Dismiss() { IsListing = false; Query = ""; base.Dismiss(); }
    internal new void Hide() => Dismiss();

    private static FrameworkElement Label(string title, string? projectId, bool writer)
    {
        var row = new StackPanel { Orientation = Orientation.Horizontal };
        Brush ink = projectId != null ? Theme.Solid(HostSettings.Current.ColorOf(projectId).Wpf()) : Theme.Label;
        var icon = Theme.Icon(writer ? title == WriterAgent.None.Title ? "\uE711" : "\uE8BD" : projectId == null ? "\uE74C" : "\uE8B7", 14, ink);
        icon.Margin = new(0, 1, 7, 0);
        var text = Theme.Text(title, 13, weight: FontWeights.SemiBold);
        text.MaxWidth = 220;
        row.Children.Add(icon);
        row.Children.Add(text);
        return row;
    }

    private void Draw()
    {
        if (IsListing) { Present(ListView(), caret); return; }
        var line = new StackPanel { Orientation = Orientation.Horizontal, Margin = new(16, 5, 12, 5), Height = 32 };
        var name = Theme.Text(OnWriters ? "Write with" : "Suggest from", 13, Theme.Secondary);
        name.VerticalAlignment = VerticalAlignment.Center;
        line.Children.Add(name);
        var label = OnWriters ? Label(writers.Entries[WriterIndex].Title, null, true) : Label(scope.Entries[FolderIndex].Title, scope.Entries[FolderIndex].ProjectId, false);
        label.VerticalAlignment = VerticalAlignment.Center;
        line.Children.Add(new Border { Child = label, Background = Theme.Hover, CornerRadius = new(16), Padding = new(12, 0, 12, 0), Margin = new(8, 0, 8, 0) });
        var current = OnWriters ? WriterIndex == writers.ChosenIndex : FolderIndex == scope.ChosenIndex;
        line.Children.Add(Theme.Icon(current ? "\uE73E" : "\uE751", 12, current ? Theme.Secondary : Theme.Tertiary));
        var dots = new StackPanel { Margin = new(9, 0, 0, 0), VerticalAlignment = VerticalAlignment.Center };
        foreach (var on in new[] { !OnWriters, OnWriters })
            dots.Children.Add(new System.Windows.Shapes.Ellipse { Width = 4, Height = 4, Margin = new(0, 2, 0, 2), Fill = on ? Theme.Secondary : Theme.Outline });
        line.Children.Add(dots);
        System.Windows.Automation.AutomationProperties.SetName(line, $"{name.Text} {(OnWriters ? writers.Entries[WriterIndex].Title : scope.Entries[FolderIndex].Title)}");
        System.Windows.Automation.AutomationProperties.SetLiveSetting(line, System.Windows.Automation.AutomationLiveSetting.Assertive);
        Present(line, caret);
    }

    private UIElement ListView()
    {
        var stack = new StackPanel { Width = 298, Margin = new(6) };
        var heading = Theme.Text("Suggest from", 12, Theme.Secondary, FontWeights.Medium);
        heading.Margin = new(12, 8, 0, 4);
        stack.Children.Add(heading);
        if (scope.ListIsTrimmed || Query.Length > 0)
        {
            var filter = Theme.Text(Query.Length == 0 ? "Type to filter…" : Query, 12, Query.Length == 0 ? Theme.Tertiary : Theme.Label);
            stack.Children.Add(new Border { Child = filter, Background = Theme.Hover, CornerRadius = new(8), Padding = new(10, 5, 10, 6), Margin = new(6, 2, 6, 5) });
        }
        if (rows.Count == 0)
        {
            var none = Theme.Text("No matching folders", 12, Theme.Secondary);
            none.Margin = new(12, 6, 0, 8);
            stack.Children.Add(none);
        }
        else
        {
            var list = new StackPanel();
            Border? shown = null;
            for (var i = 0; i < rows.Count; i++)
            {
                var position = i;
                var entry = scope.Entries[rows[i]];
                var line = new DockPanel { Height = 30, Margin = new(10, 0, 10, 0) };
                if (rows[i] == scope.ChosenIndex) { var check = Theme.Icon("\uE73E", 12, Theme.Secondary); DockPanel.SetDock(check, Dock.Right); line.Children.Add(check); }
                var label = Label(entry.Title, entry.ProjectId, false);
                label.VerticalAlignment = VerticalAlignment.Center;
                line.Children.Add(label);
                var row = Theme.Clickable(line, () => { FolderIndex = rows[position]; Chosen?.Invoke(); }, entry.Title);
                row.ToolTip = null;
                if (i == highlighted) { shown = row; row.Background = Theme.Hover; row.MouseLeave += (_, _) => row.Background = Theme.Hover; }
                list.Children.Add(row);
            }
            var scroll = new ScrollViewer { Content = list, MaxHeight = VisibleRows * 30, VerticalScrollBarVisibility = rows.Count > VisibleRows ? ScrollBarVisibility.Auto : ScrollBarVisibility.Disabled, Focusable = false };
            scroll.Loaded += (_, _) => { if (shown != null) scroll.ScrollToVerticalOffset(highlighted * 30 - VisibleRows * 15); };
            stack.Children.Add(scroll);
        }
        if (scope.ListIsTrimmed && Query.Length == 0)
        {
            var note = Theme.Text($"Type to filter {scope.Entries.Count - 1:N0} folders, or scroll.", 11, Theme.Tertiary);
            note.Margin = new(12, 5, 0, 6);
            stack.Children.Add(note);
        }
        return stack;
    }
}

/// <summary>The writer's pill at the caret: offered, working, or why it could not.</summary>
internal sealed class WriterPill : Popover
{
    private readonly System.Windows.Threading.DispatcherTimer lineTimer = new() { Interval = TimeSpan.FromMilliseconds(100) };
    private readonly System.Windows.Threading.DispatcherTimer hideTimer = new();
    private ThinkingLines lines = new(0);
    private WriterAgent agent = WriterAgent.None;
    private TextBlock? shown;
    private Rect caret;
    private static double Now => Environment.TickCount64 / 1000.0;
    internal bool IsThinking { get; private set; }

    internal WriterPill() : base(18, clickThrough: true)
    {
        lineTimer.Tick += (_, _) => { if (lines.Advance(Now)) ShowLine(); };
        hideTimer.Tick += (_, _) => Dismiss();
    }

    internal new void Hide() => Dismiss();

    internal void Offer(WriterAgent writer, Rect at) => Draw(writer, at, $"Write with {writer.Title}", "Tab", "\uE8BD");

    internal void Think(WriterAgent writer, Rect at)
    {
        lines = new(Now);
        Draw(writer, at, lines.Shown, "Esc", "\uE8BD");
        IsThinking = true;
        lineTimer.Start();
        if (shown != null && !Theme.ReducesMotion)
            shown.BeginAnimation(OpacityProperty, new System.Windows.Media.Animation.DoubleAnimation(1, 0.45, TimeSpan.FromMilliseconds(800)) { AutoReverse = true, RepeatBehavior = System.Windows.Media.Animation.RepeatBehavior.Forever });
    }

    internal void Lookup(string status, string detail) { if (IsThinking && lines.Lookup(ThinkingLines.Line(status, detail), Now)) ShowLine(); }
    private void ShowLine() { if (shown == null) return; shown.Text = lines.Shown; Settle(); }
    internal void MoveTo(Rect at) { caret = at; if (IsOpen) Settle(at); }

    internal void Fail(string why, WriterAgent writer, Rect at, double seconds = 5)
    {
        Draw(writer, at, why, null, "\uE783");
        hideTimer.Interval = TimeSpan.FromSeconds(seconds);
        hideTimer.Start();
    }

    private void Draw(WriterAgent writer, Rect at, string text, string? key, string glyph)
    {
        hideTimer.Stop();
        lineTimer.Stop();
        IsThinking = false;
        agent = writer;
        caret = at;
        var row = new StackPanel { Orientation = Orientation.Horizontal, Margin = new(12, 6, key == null ? 14 : 8, 6), MinHeight = 24 };
        var icon = Theme.Icon(glyph, 13, key == null ? Theme.Secondary : Theme.Label);
        icon.Margin = new(0, 1, 8, 0);
        shown = Theme.Text(text, 13, weight: key == null ? FontWeights.Normal : FontWeights.Medium, wrap: true);
        shown.MaxWidth = 340;
        shown.VerticalAlignment = VerticalAlignment.Center;
        row.Children.Add(icon);
        row.Children.Add(shown);
        if (key != null) { var cap = Theme.Keycap(key); cap.Margin = new(9, 0, 0, 0); row.Children.Add(cap); }
        System.Windows.Automation.AutomationProperties.SetLiveSetting(shown, System.Windows.Automation.AutomationLiveSetting.Polite);
        Present(row, caret);
    }

    internal override void Dismiss() { hideTimer.Stop(); lineTimer.Stop(); IsThinking = false; base.Dismiss(); }
}
