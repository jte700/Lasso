using System;
using System.Collections.Generic;
using System.Linq;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Documents;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Media.Effects;
using System.Windows.Shapes;
using System.Windows.Threading;
using Lasso.Windows.Core;
using Lasso.Windows.Ui;

namespace Lasso.Windows.Assist;

/// <summary>Shows each tip once, when it is first useful. Mirrors FeatureTipController and FeatureTipCard.</summary>
internal sealed class FeatureTips
{
    private readonly TipLedger ledger = new(HostSettings.Current.TipsSeen ?? [], seen => HostSettings.Current.Update(settings => settings.TipsSeen = seen));
    private readonly TipCard card = new();
    private FeatureTip? showing;

    /// <summary>Where the tray icon is, which the first tip stands by.</summary>
    internal static Func<Rect?> TrayIcon { get; set; } = () => null;
    internal bool IsShowing => showing != null;

    internal FeatureTips() => card.Finished += Close;

    /// <summary>Notes what the person did before there were tips, so none teaches it to them.</summary>
    internal void Begin(bool acceptedBefore, bool writerChosen)
    {
        if (HostSettings.Current.TipsSeen != null) return;
        HostSettings.Current.Update(settings => settings.TipsSeen = []);
        if (acceptedBefore) ledger.MarkSeen(FeatureTip.Typing);
        if (writerChosen) ledger.MarkSeen(FeatureTip.Writer);
    }
    internal bool WouldShow(FeatureTip tip) => showing == null && ledger.Offers(tip, DateTime.UtcNow);

    internal void SuggestionsAreOn() { if (WouldShow(FeatureTip.Typing)) Show(FeatureTip.Typing, TrayIcon()); }
    internal void PausedWriting(Rect caret) { if (WouldShow(FeatureTip.Writer)) Show(FeatureTip.Writer, caret); }
    internal void SwitchedFromMenu(Rect? menu) { if (WouldShow(FeatureTip.Folders)) Show(FeatureTip.Folders, menu); }
    internal void OpenedLoopByHand() { if (WouldShow(FeatureTip.Loop)) Show(FeatureTip.Loop, null); }

    /// <summary>The person did what a tip is about, so it is never shown, or closes if it is up.</summary>
    internal void Learned(FeatureTip tip)
    {
        ledger.MarkSeen(tip);
        if (showing != tip) return;
        var timer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(0.5) };
        timer.Tick += (_, _) => { timer.Stop(); if (showing == tip) Close(); };
        timer.Start();
    }

    internal void ShowAgain() { Close(); ledger.Reset(); SuggestionsAreOn(); }

    private void Show(FeatureTip tip, Rect? near)
    {
        ledger.MarkSeen(tip);
        showing = tip;
        card.Show(TipPage.Of(tip), near);
    }

    internal void Close()
    {
        if (showing == null) return;
        showing = null;
        ledger.ClosedAt = DateTime.UtcNow;
        card.Leave();
    }

    /// <summary>A paper card with the keys it is about, a line about them and one button.</summary>
    private sealed class TipCard : FloatingPanel
    {
        private const double CardWidth = 344, CardHeight = 400, Margin2 = 36, Gap = 14;
        private static readonly Brush Paper = Theme.Solid(0xFFF5F5F3), Ink = Theme.Solid(0xFF11110F), Soft = Theme.Solid(0xFF6B6B66);
        private readonly ContentControl body = new();
        private readonly ScaleTransform scale = new(1, 1);
        private TipPage[] pages = [];
        private int index;
        private bool leaving;
        internal event Action? Finished;

        internal TipCard()
        {
            Content = new Border
            {
                Width = CardWidth, Height = CardHeight, Margin = new(Margin2), CornerRadius = new(44), Background = Paper, Child = body, RenderTransform = scale, RenderTransformOrigin = new(0.5, 0.5),
                Effect = new DropShadowEffect { BlurRadius = 34, ShadowDepth = 7, Direction = 270, Opacity = 0.2 },
            };
        }

        internal void Show(TipPage[] shown, Rect? near)
        {
            (pages, index, leaving) = (shown, 0, false);
            Draw();
            var anchor = near ?? new Rect(MouseWatch.Cursor, new Size(1, 1));
            var unit = ScaleAt(anchor);
            var area = WorkArea(anchor);
            double width = CardWidth * unit, height = CardHeight * unit, gap = Gap * unit;
            // Beside what it is about, and in the corner by the tray when there is nothing to stand by.
            double left = area.Right - width - gap, top = area.Bottom - height - gap;
            if (near is { } at)
            {
                left = Math.Clamp(at.Left + at.Width / 2 - width / 2, area.Left + gap, Math.Max(area.Left + gap, area.Right - width - gap));
                if (at.Top - gap - height >= area.Top) top = at.Top - gap - height;
                else if (at.Bottom + gap + height <= area.Bottom) top = at.Bottom + gap;
                else
                {
                    top = Math.Clamp(at.Top + at.Height / 2 - height / 2, area.Top + gap, Math.Max(area.Top + gap, area.Bottom - height - gap));
                    left = at.Right + gap + width <= area.Right ? at.Right + gap : at.Left - gap - width >= area.Left ? at.Left - gap - width : area.Right - width - gap;
                }
            }
            PlaceAt(left - Margin2 * unit, top - Margin2 * unit, new((CardWidth + Margin2 * 2) * unit, (CardHeight + Margin2 * 2) * unit));
            Show();
            if (Theme.ReducesMotion) { BeginAnimation(OpacityProperty, null); Opacity = 1; return; }
            BeginAnimation(OpacityProperty, new DoubleAnimation(0, 1, TimeSpan.FromMilliseconds(180)));
            var spring = new DoubleAnimation(0.9, 1, TimeSpan.FromMilliseconds(460)) { EasingFunction = new BackEase { Amplitude = 0.5, EasingMode = EasingMode.EaseOut } };
            scale.BeginAnimation(ScaleTransform.ScaleXProperty, spring);
            scale.BeginAnimation(ScaleTransform.ScaleYProperty, spring);
        }

        internal void Leave()
        {
            if (!IsVisible || leaving) return;
            if (Theme.ReducesMotion) { Hide(); return; }
            leaving = true;
            var fade = new DoubleAnimation(0, TimeSpan.FromMilliseconds(160));
            fade.Completed += (_, _) => { if (leaving) { leaving = false; Hide(); } };
            BeginAnimation(OpacityProperty, fade);
        }

        private void Draw()
        {
            var page = pages[index];
            var stack = new DockPanel { Margin = new(28, 30, 28, 24), LastChildFill = true };
            var last = index == pages.Length - 1;
            var button = new Border { Background = Ink, CornerRadius = new(21), Height = 42, MinWidth = 134, HorizontalAlignment = HorizontalAlignment.Center, Cursor = System.Windows.Input.Cursors.Hand };
            var words = Theme.Text(last ? "Got it" : "Next", 14.5, Paper, FontWeights.SemiBold);
            var arrow = Theme.Icon("\uE72A", 12, Paper);
            arrow.Margin = new(9, 1, 0, 0);
            button.Child = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center, Children = { words, arrow } };
            System.Windows.Automation.AutomationProperties.SetName(button, words.Text);
            button.MouseEnter += (_, _) => button.Opacity = 0.86;
            button.MouseLeave += (_, _) => button.Opacity = 1;
            button.MouseLeftButtonUp += (_, e) => { e.Handled = true; if (last) Finished?.Invoke(); else { index++; Draw(); } };
            DockPanel.SetDock(button, Dock.Bottom);
            stack.Children.Add(button);
            var text = new StackPanel { Margin = new(0, 0, 0, 22) };
            var title = Theme.Text(page.Title, 17, Ink, FontWeights.SemiBold, wrap: true);
            var line = Theme.Text(page.Body, 12.5, Soft, wrap: true);
            title.TextAlignment = line.TextAlignment = TextAlignment.Center;
            line.LineHeight = 19;
            line.Width = 272;
            line.Margin = new(0, 8, 0, 0);
            text.Children.Add(title);
            text.Children.Add(line);
            DockPanel.SetDock(text, Dock.Bottom);
            stack.Children.Add(text);
            var keys = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center };
            foreach (var key in page.Keys) keys.Children.Add(Key(key, keys.Children.Count));
            stack.Children.Add(keys);
            body.Content = stack;
            System.Windows.Automation.AutomationProperties.SetName(this, $"Lasso tip. {page.Title}. {page.Body}");
        }

        /// <summary>A key that presses itself now and then, in the order they are pressed.</summary>
        private static UIElement Key(string name, int order)
        {
            var move = new TranslateTransform();
            var key = new Border
            {
                MinWidth = 58, Height = 58, Padding = new(16, 0, 16, 2), Margin = new(5), CornerRadius = new(14), Background = Brushes.White, BorderBrush = Theme.Solid(0x22000000), BorderThickness = new(1, 1, 1, 4), RenderTransform = move,
                Child = new TextBlock { Text = name, FontFamily = Theme.Font, FontSize = 19, FontWeight = FontWeights.SemiBold, Foreground = Ink, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center },
            };
            if (Theme.ReducesMotion) return key;
            var press = new DoubleAnimationUsingKeyFrames { Duration = TimeSpan.FromSeconds(3.6), RepeatBehavior = RepeatBehavior.Forever };
            var start = 1.0 + order * 0.28;
            foreach (var (time, value) in new[] { (0.0, 0.0), (start, 0.0), (start + 0.09, 5.0), (start + 0.3, 0.0) }) press.KeyFrames.Add(new EasingDoubleKeyFrame(value, KeyTime.FromTimeSpan(TimeSpan.FromSeconds(time))));
            key.Loaded += (_, _) => move.BeginAnimation(TranslateTransform.YProperty, press);
            return key;
        }
    }
}

internal sealed partial class Assistant
{
    private static readonly TimeSpan WritingPause = TimeSpan.FromSeconds(1.4);
    private readonly DispatcherTimer tipPause = new() { Interval = WritingPause };
    private readonly FeatureTips tips = new();
    internal FeatureTips Tips => tips;

    /// <summary>A pause in writing, with nothing of Lasso's on screen, is when the writer tip is shown.</summary>
    private void NoteWritingForTips(AutomationReader.Snapshot seen)
    {
        tipPause.Stop();
        if (!tips.WouldShow(FeatureTip.Writer) || !writers.HasInstalled) return;
        tipPause.Tag = seen;
        tipPause.Start();
    }

    private void BuildTips() => tipPause.Tick += (_, _) =>
    {
        tipPause.Stop();
        if (tipPause.Tag is AutomationReader.Snapshot seen && enabled && !TransientOpen && !SurfaceOpen && !scopePill.IsVisible && session == null && !IsListening && DateTime.UtcNow - lastTypedAt >= WritingPause &&
            AssistNative.GetForegroundWindow() == seen.Foreground) tips.PausedWriting(seen.CaretBounds);
    };
}
