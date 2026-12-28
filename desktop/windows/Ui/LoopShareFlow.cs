using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Threading;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using Lasso.Windows.Assist;
using Lasso.Windows.Core;

namespace Lasso.Windows.Ui;

/// <summary>Makes a share link in two steps: what they see, then how long and to whom. Mirrors LoopShareFlow.</summary>
internal sealed class LoopShareFlow : Grid
{
    private sealed record Way(ShareScope Scope, string Glyph, string Title, string Detail, string Promise, string Missing);
    private static readonly Way[] Ways =
    [
        new(ShareScope.Document, "\uE8A5", "Whole file", "They see all of it, as it is now.", "They get a link to the whole file, with where it came from. Nothing else in your folders is shared.", "This file can’t be shared as a link."),
        new(ShareScope.Redacted, "\uED1A", "Redacted", "Cover what they shouldn’t see first.", "They get a link to the file with the parts you covered hidden, and nothing else from your folders.", "There is nothing in this file to cover."),
        new(ShareScope.Marked, "\uE7E6", "Marked up", "Draw and highlight on its pages first.", "They get a link to a copy of its pages with your markings drawn on, and nothing else from your folders.", "Only PDFs, Word files and slides."),
    ];
    private static readonly (int Hours, string Label)[] Lengths = [(1, "1 hour"), (6, "6 hours"), (24, "24 hours"), (48, "48 hours")];

    private readonly LoopStore store;
    private readonly LoopSource source;
    private readonly Action closed;
    private readonly ShareScope[] offered;
    private readonly Border card = new() { Width = 460, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center, Background = LoopLook.Panel, BorderBrush = LoopLook.Line, BorderThickness = new(1), CornerRadius = new(18), Padding = new(22) };
    private readonly CancellationTokenSource closing = new();
    private readonly List<string> people = [];
    private Way way;
    private int hours = 48;
    private bool sending, working;
    private string? failure, done, draft;
    private ShareRequest? request;
    private LoopShareTarget? target;
    private ShareComposer? composer;
    private TextBox? address;

    internal LoopShareFlow(LoopStore store, LoopSource source, Action closed)
    {
        (this.store, this.source, this.closed) = (store, source, closed);
        offered = source.CanShareLink ? ShareScopes.Offered(source.Name, false) : [];
        way = Ways.FirstOrDefault(each => offered.Contains(each.Scope)) ?? Ways[0];
        Background = Theme.Solid(0x80000000);
        (Focusable, FocusVisualStyle) = (true, null);
        MouseLeftButtonDown += (_, e) => { if (e.OriginalSource == this) Close(); };
        Children.Add(card);
        KeyDown += Pressed;
        Draw();
        Find();
    }

    private void Close() { closing.Cancel(); composer?.Cancel(); closed(); }

    private async void Find()
    {
        try { target = await store.ShareTarget(source, closing.Token); }
        catch (Exception error) when (LassoApi.IsExpected(error)) { if (closing.IsCancellationRequested) return; failure = error is ApiException ? error.Message : "Lasso couldn’t get this file ready to share."; }
        if (closing.IsCancellationRequested) return;
        using var dark = LoopLook.As(true);
        Draw();
    }

    private void Pressed(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.Escape) Close();
        else if (e.Key == Key.Enter && Keyboard.FocusedElement is not TextBox) { if (sending) Send(); else Next(); }
        else if (!sending && e.Key is Key.Up or Key.Down)
        {
            var open = Ways.Where(each => offered.Contains(each.Scope)).ToList();
            var at = open.IndexOf(way) + (e.Key == Key.Up ? -1 : 1);
            if (at >= 0 && at < open.Count) Choose(open[at]);
        }
        else return;
        e.Handled = true;
    }

    private void Choose(Way next) { if (next == way) return; (way, request, failure) = (next, null, null); using var dark = LoopLook.As(true); Draw(); }
    private void Next() { if (!offered.Contains(way.Scope)) return; if (way.Scope == ShareScope.Document) request = new("DOCUMENT", [], null, false, null); sending = true; using var dark = LoopLook.As(true); Draw(); }
    private void Back() { (sending, failure, done) = (false, null, null); using var dark = LoopLook.As(true); Draw(); }

    private void Draw()
    {
        var icon = new Border { Child = TypeIcon.View(source.Extension, 24), Width = 42, Height = 42, CornerRadius = new(10), Background = LoopLook.Raise };
        var title = LoopLook.Text("Share " + source.Name, 16, weight: FontWeights.SemiBold);
        title.ToolTip = source.Name;
        var head = LoopParts.Row([icon], LoopParts.Down(3, title, LoopLook.Text(sending ? way.Promise : "Choose how it is shared. You can stop a link any time.", 12.5, LoopLook.Ink2, wrap: true)), [LoopParts.Tool("\uE711", Close, "Close", 11)], 12);
        var parts = new List<UIElement?> { head };
        if (sending) Settings(parts); else Choices(parts);
        if (failure != null) parts.Add(LoopLook.Text(failure, 12.5, LoopLook.Bad, wrap: true));
        var main = LoopLook.Button(!sending ? "Next" : working ? "Making the link…" : done ?? (people.Count > 0 || IsAddress(draft) ? "Send" : "Copy Link"), sending ? Send : Next, true, done != null ? "\uE73E" : null);
        main.IsEnabled = sending ? request != null && target != null && !working && done == null : offered.Contains(way.Scope);
        main.Opacity = main.IsEnabled || done != null ? 1 : 0.45;
        var foot = LoopParts.Across(8, sending ? LoopLook.Button("Back", Back) : LoopLook.Button("Cancel", Close), main);
        foot.HorizontalAlignment = HorizontalAlignment.Right;
        parts.Add(foot);
        card.Child = LoopParts.Down(18, [.. parts]);
    }

    private UIElement? Warning()
    {
        if (target == null) return null;
        var lines = target.KeyLines.ValueKind == global::System.Text.Json.JsonValueKind.Array ? target.KeyLines.EnumerateArray().Select(line => new KeyLine(line.Int("line") ?? 0, line.Str("kind") ?? "key")).Where(line => line.Line > 0).ToArray() : [];
        string? words;
        if (way.Scope != ShareScope.Redacted) words = KeyWarning.Text(lines) is { } text ? text + (lines.Length == 1 ? " Redacted covers it first." : " Redacted covers them first.") : null;
        else if (!source.IsCode || request == null) words = null;
        else
        {
            var left = lines.Where(line => !request.Blocks.Contains(line.Line - 1)).ToArray();
            words = KeyWarning.Text(left) is { } text ? text + (left.Length == 1 ? " It isn’t covered." : " They aren’t covered.") : null;
        }
        return words == null ? null : LoopParts.Row([Theme.Icon("\uE7BA", 13, LoopParts.Busy)], LoopLook.Text(words, 12.5, LoopLook.Ink2, wrap: true));
    }

    private void Choices(List<UIElement?> parts)
    {
        var rows = new StackPanel();
        foreach (var each in Ways)
        {
            var reason = offered.Contains(each.Scope) ? null : each.Missing;
            var mark = new Border { Child = Theme.Icon(each.Glyph, 15, each == way ? LoopLook.Ink : LoopLook.Ink2), Width = 32, Height = 32, CornerRadius = new(8), Background = LoopLook.Lift };
            var tick = Theme.Icon("\uE73E", 13, LoopLook.Sky);
            tick.Opacity = each == way ? 1 : 0;
            var row = LoopLook.Clickable(LoopParts.Row([mark], LoopParts.Down(1, LoopLook.Text(each.Title, 13.5, weight: FontWeights.Medium), LoopLook.Text(reason ?? each.Detail, 12, LoopLook.Ink2, wrap: true)), [tick], 12), () => Choose(each), each.Title, each == way);
            (row.Padding, row.CornerRadius, row.IsEnabled, row.Opacity, row.ToolTip) = (new(10), new(10), reason == null, reason == null ? 1 : 0.45, null);
            rows.Children.Add(row);
        }
        parts.Add(LoopParts.Down(8, LoopLook.Text("Share as", 12, LoopLook.Ink3, FontWeights.Medium), rows, Warning()));
    }

    private void Settings(List<UIElement?> parts)
    {
        UIElement Setting(string glyph, string title, FrameworkElement control) => new Border { Child = LoopParts.Row([Theme.Icon(glyph, 14, LoopLook.Ink2)], LoopLook.Text(title, 13), [control], 10), Padding = new(12, 7, 8, 7) };
        var rows = new StackPanel();
        rows.Children.Add(Setting("\uE823", "Link works for", LoopParts.MenuButton(Lengths.First(each => each.Hours == hours).Label, () => Lengths.Select(each => new LoopMenu.Item(each.Label, () => { hours = each.Hours; using var dark = LoopLook.As(true); Draw(); }, each.Hours == hours)), "How long this link stays active")));
        if (way.Scope != ShareScope.Document)
        {
            var redacts = way.Scope == ShareScope.Redacted;
            var label = request == null ? redacts ? "Choose…" : "Draw…" : redacts ? LoopFormat.Of(request.Redactions.Length, "part") + " · Change" : "Drawn · Change";
            var edit = LoopParts.Pill(LoopLook.Text(label, 12.5, LoopLook.Sky, FontWeights.Medium), Compose, label, redacts ? "Opens the file to cover what they shouldn’t see" : "Opens the file to draw on its pages");
            edit.IsEnabled = target != null;
            rows.Children.Add(LoopLook.Rule(12));
            rows.Children.Add(Setting(way.Glyph, redacts ? "Covered parts" : "Markings", edit));
        }
        parts.Add(new Border { Child = rows, Background = LoopLook.Raise, CornerRadius = new(12), BorderBrush = LoopLook.Line, BorderThickness = new(1) });
        parts.Add(Warning());
        var (frame, box) = LoopParts.Field(people.Count == 0 ? "Add an email" : "Add another", draft ?? "", "\uE715");
        address = box;
        box.TextChanged += (_, _) => { draft = box.Text; if (box.Text.IndexOfAny([',', ';', ' ', '\n']) >= 0) Take(false); };
        box.KeyDown += (_, e) =>
        {
            if (e.Key == Key.Enter) { e.Handled = true; if (string.IsNullOrWhiteSpace(draft)) Send(); else Take(true); }
            else if (e.Key == Key.Back && box.Text.Length == 0 && people.Count > 0) { e.Handled = true; people.RemoveAt(people.Count - 1); Again(); }
        };
        box.LostKeyboardFocus += (_, _) => { if (IsAddress(draft)) Dispatcher.BeginInvoke(() => Take(true)); };
        var chips = new WrapPanel();
        foreach (var person in people)
        {
            var chip = LoopParts.Pill(LoopParts.Across(6, LoopLook.Text(person, 12.5), Theme.Icon("\uE711", 8, LoopLook.Ink2)), () => { people.Remove(person); Again(); }, "Remove " + person);
            chip.Margin = new(0, 0, 6, 6);
            chips.Children.Add(chip);
        }
        parts.Add(LoopParts.Down(8, LoopLook.Text("Send to", 12, LoopLook.Ink3, FontWeights.Medium), people.Count > 0 ? chips : null, frame, LoopLook.Text("Adding emails opens a draft in your mail app. Anyone with the link can open it.", 12, LoopLook.Ink3, wrap: true)));
    }

    // MARK: Addresses

    internal static bool IsAddress(string? text) => text?.Trim() is { Length: > 5 and < 255 } typed && global::System.Text.RegularExpressions.Regex.IsMatch(typed, @"^[^\s@,;<>""]+@[^\s@,;<>""]+\.[^\s@,;<>""]{2,}$");

    /// <summary>Turns typed or pasted addresses into chips, leaving what is not one in the box.</summary>
    private void Take(bool final)
    {
        var left = "";
        var before = people.Count;
        foreach (var part in (draft ?? "").Split([',', ';', ' ', '\n', '\r', '\t'], StringSplitOptions.RemoveEmptyEntries))
        {
            if (!IsAddress(part)) { left = part; continue; }
            var found = part.ToLowerInvariant();
            if (!people.Contains(found)) people.Add(found);
        }
        if (people.Count == before && !final) return;
        draft = left;
        Again();
    }

    private void Again() { if (closing.IsCancellationRequested) return; using var dark = LoopLook.As(true); Draw(); address?.Focus(); if (address != null) address.CaretIndex = address.Text.Length; }

    // MARK: Covering, drawing and sending

    private void Compose()
    {
        if (target == null) return;
        composer ??= new(store.Api);
        var middle = PointToScreen(new(ActualWidth / 2, ActualHeight / 2));
        var row = new Suggestion { InsertText = "", Label = target.Label, Path = target.Path, ProjectId = target.ProjectId, ObjectId = target.ObjectId, VersionId = target.VersionId };
        composer.Open(row, new(middle.X, middle.Y, 1, 1), "Use This", made => { request = made; failure = null; Refocus(); }, Refocus, way.Scope);
        void Refocus() { if (closing.IsCancellationRequested) return; Window.GetWindow(this)?.Activate(); using var dark = LoopLook.As(true); Draw(); Focus(); }
    }

    private async void Send()
    {
        if (draft is { Length: > 0 }) Take(true);
        if (request == null || target == null || working || done != null) return;
        (working, failure) = (true, null);
        using (LoopLook.As(true)) Draw();
        try
        {
            var share = request with { ExpiresAt = hours == 48 ? null : DateTimeOffset.UtcNow.AddHours(hours).ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", CultureInfo.InvariantCulture) };
            var (_, url) = await Assistant.MakeShare(store.Api, target.ProjectId, target.ObjectId, target.VersionId, null, share, null);
            if (closing.IsCancellationRequested) return;
            LoopParts.Copy(url);
            if (people.Count > 0) Mail(url);
            store.Reload();
            (working, done) = (false, people.Count > 0 ? "Opened in Mail · Link Copied" : "Link Copied");
            using (LoopLook.As(true)) Draw();
            await global::System.Threading.Tasks.Task.Delay(1400, closing.Token);
            Close();
        }
        catch (OperationCanceledException) when (closing.IsCancellationRequested) { }
        catch (Exception error) when (LassoApi.IsExpected(error)) { working = false; failure = error is ApiException ? error.Message : "The link couldn’t be made. Try again."; using var dark = LoopLook.As(true); Draw(); }
    }

    private void Mail(string url)
    {
        var body = $"{source.Name}, shared from Lasso:\r\n{url}\r\n\r\nThe link works for {Lengths.First(each => each.Hours == hours).Label}.";
        var address = $"mailto:{string.Join(",", people.Select(Uri.EscapeDataString))}?subject={Uri.EscapeDataString(source.Name)}&body={Uri.EscapeDataString(body)}";
        try { using var _ = global::System.Diagnostics.Process.Start(new global::System.Diagnostics.ProcessStartInfo(address) { UseShellExecute = true }); }
        catch (Exception error) when (error is global::System.ComponentModel.Win32Exception or InvalidOperationException) { HostPaths.Log("Mail draft: " + error.Message); store.Fail("The link is on the clipboard, but Windows has no mail app set up to open a draft in."); }
    }
}
