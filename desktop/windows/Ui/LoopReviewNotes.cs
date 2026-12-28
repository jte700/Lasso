using System;
using System.Collections.Generic;
using System.Linq;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using Lasso.Windows.Assist;
using Lasso.Windows.Core;

namespace Lasso.Windows.Ui;

/// <summary>Where a comment is written, or a new value suggested, or an AI asked. Mirrors LoopReviewComposer.</summary>
internal sealed class ReviewComposer : Border
{
    private readonly bool canSuggest, replying;
    private readonly Action<string, string?> send;
    private readonly TextBox words, value;
    private readonly Border valueFrame, button;
    private readonly TextBlock said;
    private readonly CheckBox? suggests;
    private readonly bool first;

    internal ReviewComposer(ReviewPlace? place, ReviewFileView? file, bool replying, Action<string, string?> send, Action cancel, bool card = false)
    {
        this.replying = replying;
        this.send = send;
        canSuggest = !replying && place is { Suggestable: true, Kind: not "file" } && place.Current != null;
        first = canSuggest && place != null && file?.SuggestsFirst(place) == true;
        (var frame, words) = LoopParts.Field(card ? "Leave a comment, or \\ to ask ChatGPT" : "Leave a comment, or start with \\ to ask ChatGPT", wraps: true);
        (valueFrame, value) = LoopParts.Field("New value", place?.Current ?? "", wraps: true);
        if (file?.Code == true) value.FontFamily = Theme.Mono;
        words.MaxHeight = value.MaxHeight = 160;
        said = LoopLook.Text("", 12, LoopLook.Ink3);
        button = LoopLook.Button("Comment", Submit, true);
        if (canSuggest)
        {
            suggests = new() { Content = LoopLook.Text("Suggest edit", 12.5, LoopLook.Ink2), IsChecked = first, VerticalContentAlignment = VerticalAlignment.Center, Focusable = false };
            suggests.Click += (_, _) => { Tell(); (suggests.IsChecked == true ? value : words).Focus(); };
        }
        foreach (var box in new[] { words, value })
        {
            box.TextChanged += (_, _) => Tell();
            box.PreviewKeyDown += (_, e) =>
            {
                if (e.Key == Key.Escape) { e.Handled = true; cancel(); }
                else if (e.Key == Key.Enter && !Keyboard.Modifiers.HasFlag(ModifierKeys.Shift)) { e.Handled = true; Submit(); }
            };
        }
        var foot = LoopParts.Row(suggests != null ? [suggests, said] : [said], null, [LoopLook.Button("Cancel", cancel), button]);
        var inside = LoopParts.Down(8, !replying && place?.Heading is { } heading ? LoopLook.Text(heading, 12, LoopLook.Ink3, FontWeights.Medium) : null, valueFrame, frame, foot);
        Child = card ? inside : LoopParts.Row([Faces.View(Faces.Me, 22, true)], inside, gap: 10);
        Padding = card ? new(0) : new(28, 10, 24, 12);
        if (Child is DockPanel row && row.Children[0] is FrameworkElement face) face.VerticalAlignment = VerticalAlignment.Top;
        Tell();
        Loaded += (_, _) => { if (IsKeyboardFocusWithin) return; var box = first && words.Text.Length == 0 ? value : words; box.Focus(); if (box == value && value.SelectionLength == 0) value.SelectAll(); };
    }

    private bool Prompts => ReviewWords.IsPrompt(words.Text);
    private bool Suggesting => suggests?.IsChecked == true && !Prompts;

    private void Tell()
    {
        if (button == null) return;
        valueFrame.Visibility = Suggesting ? Visibility.Visible : Visibility.Collapsed;
        if (suggests != null) suggests.Visibility = Prompts ? Visibility.Collapsed : Visibility.Visible;
        said.Text = Prompts ? "ChatGPT will answer here" : "";
        var name = Prompts ? "Ask ChatGPT" : replying ? "Reply" : Suggesting ? "Suggest" : "Comment";
        if (button.Child is TextBlock text) text.Text = name; else if (button.Child is Panel panel && panel.Children.OfType<TextBlock>().LastOrDefault() is { } last) last.Text = name;
        System.Windows.Automation.AutomationProperties.SetName(button, name);
        button.Opacity = Ready ? 1 : 0.45;
    }
    private bool Ready => ReviewWords.HasWords(words.Text) || Suggesting && value.Text.Length > 0;
    private void Submit() { if (!Ready) return; var text = words.Text.Trim(); send(text.Length == 0 ? "Suggested edit" : text, Suggesting ? value.Text : null); }
}

/// <summary>The conversations hanging on one place, with the box to add to them. Mirrors LoopReviewPinned and LoopReviewThreadView.</summary>
internal sealed class ReviewNotes(LoopStore store, LoopReviewDesk desk, Action redraw)
{
    private readonly HashSet<string> unfolded = [], applying = [], applied = [];
    private readonly Dictionary<string, ReviewComposer> composers = [];
    internal ReviewPlace? Composing { get; private set; }
    private string? replying;

    internal void Forget() { (Composing, replying) = (null, null); composers.Clear(); }
    internal void Compose(ReviewPlace? place) { if (Composing is { } old && old.Key != place?.Key) composers.Remove(old.Key); if (place != null) composers.Remove(place.Key); Composing = place; redraw(); }

    private static T Detached<T>(T element) where T : FrameworkElement
    {
        if (element.Parent is Panel panel) panel.Children.Remove(element);
        else if (element.Parent is Border border) border.Child = null;
        return element;
    }

    /// <summary>What hangs on a place, or null when nothing does.</summary>
    internal UIElement? Pinned(ReviewFileView file, IEnumerable<ReviewThread> threads, ReviewPlace? place)
    {
        var stack = new StackPanel();
        foreach (var thread in threads) stack.Children.Add(Thread(file, thread));
        if (place != null && desk.Asking.Contains(place.Key)) stack.Children.Add(Working(file.Writable ? "ChatGPT is making the change…" : "ChatGPT is writing a suggestion…"));
        if (place != null && Composing is { } open && open.Key == place.Key)
        {
            if (!composers.TryGetValue(open.Key, out var box))
                composers[open.Key] = box = new(open, file, false, (words, after) => { composers.Remove(open.Key); Composing = null; desk.Send(open, words, after); redraw(); }, () => Compose(null));
            stack.Children.Add(Detached(box));
        }
        return stack.Children.Count == 0 ? null : new Border { Child = stack, Background = Theme.Solid(0xFF191917), BorderBrush = LoopLook.Line, BorderThickness = new(0, 1, 0, 1) };
    }

    internal static UIElement Working(string words)
    {
        var bar = new ProgressBar { IsIndeterminate = true, Width = 70, Height = 3, Foreground = LoopLook.Sky, Background = LoopLook.Raise, BorderThickness = new(0) };
        var row = LoopParts.Across(12, Faces.View("ChatGPT", 22, agent: AgentColor("ChatGPT")), LoopLook.Text(words, 13, LoopLook.Ink2), bar);
        row.Margin = new(28, 11, 24, 12);
        return row;
    }

    private static Color AgentColor(string name) => name.Contains("Claude", StringComparison.OrdinalIgnoreCase) ? Color.FromRgb(0xD9, 0x77, 0x57) : name.Contains("Copilot", StringComparison.OrdinalIgnoreCase) ? Color.FromRgb(0x6E, 0x54, 0x94) : Color.FromRgb(0x10, 0xA3, 0x7F);
    internal static FrameworkElement Face(ReviewActor? person, double size) => Faces.View(person?.Shown ?? "Someone", size, person?.IsYou == true, person?.IsAI == true ? AgentColor(person.Shown) : null);
    internal static UIElement Stack(IEnumerable<ReviewActor> people, double size, int limit = 3)
    {
        var row = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
        foreach (var person in people.Take(limit)) { var face = Face(person, size); face.Margin = new(row.Children.Count == 0 ? 0 : -size * 0.3, 0, 0, 0); row.Children.Add(face); }
        return row;
    }

    private UIElement Thread(ReviewFileView file, ReviewThread thread)
    {
        var holding = applied.Contains(thread.Id);
        if (thread.IsClosed && !unfolded.Contains(thread.Id) && !holding)
        {
            var (lead, detail) = thread.Summary();
            var words = LoopParts.Across(5, LoopLook.Text(lead, 12.5, LoopLook.Ink2), detail.Length > 0 ? LoopLook.Text("· " + detail, 12.5, LoopLook.Ink3) : null);
            var row = LoopLook.Clickable(LoopParts.Row([Theme.Icon(thread.EditedByAI ? "\uE945" : "\uE73E", 13, LoopLook.Ink3)], words, [(FrameworkElement)Stack(thread.People, 18)]), () => { unfolded.Add(thread.Id); redraw(); }, lead);
            (row.Padding, row.CornerRadius) = (new(28, 9, 24, 10), new(0));
            return row;
        }
        var parts = new List<UIElement?>();
        var chips = new List<FrameworkElement>();
        if (thread.State == "outdated") chips.Add(LoopParts.Tag("Outdated", LoopLook.Rope));
        if (thread.Pending) chips.Add(LoopParts.Tag("Pending", LoopLook.Sky));
        var fold = thread.IsClosed ? new[] { (FrameworkElement)LoopParts.Tool("\uE70E", () => { unfolded.Remove(thread.Id); redraw(); }, "Fold this conversation", 10) } : [];
        if (chips.Count + fold.Length > 0) parts.Add(LoopParts.Row(chips, null, fold));
        parts.AddRange(thread.Comments.Select(comment => Comment(comment, file.Code)));
        if (desk.Asking.Contains(LoopReviewDesk.PlaceOf(thread).Key)) parts.Add(Working("ChatGPT is making the change…"));
        if (replying == thread.Id)
        {
            var key = "reply:" + thread.Id;
            if (!composers.TryGetValue(key, out var box))
                composers[key] = box = new(null, file, true, (words, _) => { composers.Remove(key); replying = null; desk.Reply(thread, words); redraw(); }, () => { composers.Remove(key); replying = null; redraw(); });
            box.Padding = new(0, 4, 0, 0);
            parts.Add(Detached(box));
        }
        else parts.Add(Actions(file, thread, holding));
        var full = LoopParts.Down(9, [.. parts]);
        full.Margin = new(28, 11, 24, 12);
        return full;
    }

    private UIElement Actions(ReviewFileView file, ReviewThread thread, bool holding)
    {
        var row = new List<UIElement?>();
        if (thread.Suggestion is { } change && (thread.State == "open" || holding))
        {
            if (file.Writable && thread.AnchorKind != "file")
            {
                var apply = LoopLook.Button(holding ? "Applied" : "Apply suggestion", () => Apply(thread), true, holding ? "\uE73E" : null);
                apply.IsEnabled = !holding && !applying.Contains(thread.Id);
                row.Add(apply);
            }
            else if (store.Overview.Source(file.FileId) is { } source && store.FileOf(source) != null && SourceOpener.ProgramFor("." + source.Extension) != null)
            {
                var open = LoopLook.Button("Open the File", () => store.Edit(source), true, "\uE8A7");
                open.ToolTip = $"Make the change there: “{(change.After.Length > 80 ? change.After[..80] + "…" : change.After)}”. It shows as applied once the file is saved.";
                row.Add(open);
            }
        }
        if (!thread.IsClosed || holding) { row.Add(LoopLook.Button("Reply", () => { replying = thread.Id; redraw(); })); row.Add(LoopLook.Button("Resolve", () => desk.Resolve(thread, true))); }
        else if (thread.State == "resolved") row.Add(LoopLook.Button("Reopen", () => { unfolded.Remove(thread.Id); desk.Resolve(thread, false); }));
        var actions = LoopParts.Across(6, [.. row]);
        actions.Margin = new(32, 0, 0, 0);
        return actions;
    }

    private async void Apply(ReviewThread thread)
    {
        if (!applying.Add(thread.Id)) return;
        // Held as applied for a moment, so the click is answered before the conversation folds.
        applied.Add(thread.Id);
        var done = await desk.Apply(thread);
        applying.Remove(thread.Id);
        if (done) { redraw(); await System.Threading.Tasks.Task.Delay(800); }
        applied.Remove(thread.Id);
        redraw();
    }

    private static UIElement Comment(ReviewComment comment, bool code)
    {
        var head = LoopParts.Across(8, LoopLook.Text(comment.Author.Shown, 13, weight: FontWeights.SemiBold), comment.AskedBy is { } asker ? LoopLook.Text($"asked by {asker.Shown}", 12, LoopLook.Ink3) : null, LoopLook.Text(ReviewWords.Ago(comment.At, DateTime.Now), 12, LoopLook.Ink3));
        UIElement body = comment.Prompt is { } prompt ? LoopParts.Row([Theme.Icon("\uE945", 12, LoopLook.Sky)], LoopChangeView.Selectable(prompt.TrimStart('\\', ' '), 13, LoopLook.Ink2), gap: 6) : LoopChangeView.Selectable(comment.Body, 13, LoopLook.Ink);
        UIElement? box = null;
        if (comment.Suggestion is { } change)
        {
            var lines = new List<LoopChange.Line>();
            if (!string.IsNullOrEmpty(change.Before)) lines.AddRange(change.Before.Split('\n').Select(line => new LoopChange.Line("remove", line, null, null)));
            lines.AddRange(change.After.Split('\n').Select(line => new LoopChange.Line("add", line, null, null)));
            var title = comment.Executed ? $"{comment.Author.Shown}’s edit" : comment.Author.IsAI ? $"{comment.Author.Shown}’s suggestion" : "Suggested change";
            var name = LoopLook.Text(title, 12, LoopLook.Ink3, FontWeights.Medium);
            name.Margin = new(12, 7, 12, 7);
            box = new Border { Child = LoopParts.Down(0, name, LoopChangeView.Lines([[.. lines]], code)), BorderBrush = LoopLook.Line, BorderThickness = new(1), CornerRadius = new(10), Background = LoopLook.Page, ClipToBounds = true, Margin = new(0, 4, 0, 0) };
        }
        var face = Face(comment.Author, 22);
        var row = LoopParts.Row([face], LoopParts.Down(3, head, body, box), gap: 10);
        face.VerticalAlignment = VerticalAlignment.Top;
        return row;
    }
}
