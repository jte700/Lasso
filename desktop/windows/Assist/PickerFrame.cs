using System;
using System.Threading;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using Lasso.Windows.Core;
using Lasso.Windows.Ui;

namespace Lasso.Windows.Assist;

/// <summary>What the passage and sheet pickers share: the file's name over it, its footer under it, and loading between them.</summary>
internal abstract class PickerFrame(LassoApi api, Size size) : Popover(12)
{
    protected const double Side = 18;
    protected LassoApi Api => api;
    protected CancellationTokenSource Loading { get; private set; } = new();
    protected Suggestion Row { get; private set; } = null!;
    protected Color Accent { get; private set; }
    protected ContentControl Body { get; } = new() { Focusable = false };
    protected new TextBlock Title { get; } = Theme.Text("", 13, weight: FontWeights.SemiBold);
    protected TextBlock Hint { get; } = Theme.Text("", 11.5, Theme.Secondary);
    protected DockPanel Bar { get; } = new() { LastChildFill = false, Height = 32 };
    protected DockPanel Extra { get; } = new();
    private Action? cancelled;
    internal event Action? Closed2;

    /// <summary>Opens in the middle of the caret's screen, with the row's document on its way.</summary>
    protected void Open(Suggestion row, Rect caret, Action cancel)
    {
        Loading.Cancel();
        Loading = new();
        (Row, cancelled) = (row, cancel);
        Accent = HostSettings.Current.ColorOf(row.ProjectId).Wpf();
        var name = System.IO.Path.GetFileName(row.Path.Replace('\\', '/'));
        Title.Text = name;
        Title.Foreground = Theme.Label;
        Hint.Foreground = Theme.Secondary;
        Body.Content = Note($"Opening {(name.Length > 0 ? name : "the source")}…");
        Bar.Children.Clear();
        Extra.Children.Clear();
        BuildFooter();

        var header = new DockPanel { Height = 56, Margin = new(Side, 0, Side, 0), Background = Brushes.Transparent, Cursor = Cursors.SizeAll };
        header.MouseLeftButtonDown += (_, e) => { e.Handled = true; try { DragMove(); } catch (InvalidOperationException) { } };
        var icon = FileIcons.View(name);
        icon.Margin = new(0, 0, 12, 0);
        DockPanel.SetDock(icon, Dock.Left);
        var close = Theme.Clickable(Theme.Icon("\uE711", 12, Theme.Secondary), Cancel, "Back to suggestions (Esc)");
        close.Width = close.Height = 28;
        close.CornerRadius = new(14);
        close.VerticalAlignment = VerticalAlignment.Center;
        DockPanel.SetDock(close, Dock.Right);
        DockPanel.SetDock(Extra, Dock.Right);
        Extra.VerticalAlignment = VerticalAlignment.Center;
        Extra.Margin = new(12, 0, 8, 0);
        header.Children.Add(icon);
        header.Children.Add(close);
        Detach(Extra); Detach(Title); Detach(Hint); Detach(Body); Detach(Bar);
        header.Children.Add(Extra);
        header.Children.Add(new StackPanel { VerticalAlignment = VerticalAlignment.Center, Children = { Title, Hint } });
        var layout = new DockPanel { Width = size.Width, Height = size.Height };
        DockPanel.SetDock(header, Dock.Top);
        DockPanel.SetDock(Bar, Dock.Bottom);
        Bar.Margin = new(Side, 16, Side, 16);
        Body.Margin = new(Side, 0, Side, 0);
        layout.Children.Add(header);
        layout.Children.Add(Bar);
        layout.Children.Add(Body);
        Present(layout, caret, size, centre: true);
        Update();
    }

    protected static void Detach(FrameworkElement view)
    {
        switch (view.Parent) { case Panel panel: panel.Children.Remove(view); break; case ContentControl holder: holder.Content = null; break; case Decorator decorator: decorator.Child = null; break; }
    }

    protected static UIElement Note(string text)
    {
        var note = Theme.Text(text, 13, Theme.Secondary, wrap: true);
        note.TextAlignment = TextAlignment.Center;
        note.HorizontalAlignment = HorizontalAlignment.Center;
        note.VerticalAlignment = VerticalAlignment.Center;
        note.Margin = new(Side);
        return note;
    }

    protected static Border Framed(UIElement content) => new() { Child = content, Background = Theme.Sunken, BorderBrush = Theme.Line, BorderThickness = new(1), CornerRadius = new(8), ClipToBounds = true };

    protected abstract void BuildFooter();
    protected abstract void Update();

    internal void Cancel()
    {
        if (!IsOpen) return;
        var back = cancelled;
        Dismiss();
        back?.Invoke();
    }

    internal override void Dismiss()
    {
        if (!IsOpen) return;
        Loading.Cancel();
        cancelled = null;
        Stop();
        base.Dismiss();
        Closed2?.Invoke();
    }

    protected virtual void Stop() { }
}
