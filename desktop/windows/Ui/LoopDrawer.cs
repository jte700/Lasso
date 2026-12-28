using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Effects;
using Lasso.Windows.Assist;
using Lasso.Windows.Core;

namespace Lasso.Windows.Ui;

/// <summary>The chosen file over the page: what it is, what can be done with it, why it needs review, and the file itself. Mirrors LoopFileDrawer and LoopSourceDetail.</summary>
internal sealed class LoopDrawer : Grid
{
    private readonly LoopStore store;
    private readonly DockPanel body = new() { Background = LoopLook.Page };
    private readonly Border panel, findBar = new() { Visibility = Visibility.Collapsed };
    private readonly Border viewer = new(), problem = new(), head = new(), facts = new();
    private readonly TextBox finder;
    private readonly Border close;
    private LoopFileView? view;
    private string? shownKey;
    private LoopCellPlace? cell;
    private CancellationTokenSource opening = new();

    internal bool IsOpen => Visibility == Visibility.Visible;

    internal LoopDrawer(LoopStore store)
    {
        this.store = store;
        Visibility = Visibility.Collapsed;
        var scrim = new Border { Background = Theme.Solid(0x73000000) };
        scrim.MouseLeftButtonDown += (_, e) => { e.Handled = true; store.CloseFile(); };
        Children.Add(scrim);
        (var frame, finder) = LoopParts.Field("Find in this file", glyph: "\uE721");
        findBar.Child = frame;
        findBar.Padding = new(16, 8, 16, 8);
        finder.KeyDown += (_, e) =>
        {
            if (e.Key == Key.Enter && finder.Text.Trim().Length > 0) { e.Handled = true; view?.Find(finder.Text.Trim()); }
            else if (e.Key == Key.Escape) { e.Handled = true; findBar.Visibility = Visibility.Collapsed; body.Focus(); }
        };
        foreach (var part in new[] { head, facts, problem, findBar }) { DockPanel.SetDock(part, Dock.Top); body.Children.Add(part); }
        body.Children.Add(viewer);
        body.Focusable = true;
        body.FocusVisualStyle = null;
        panel = new() { Child = body, HorizontalAlignment = HorizontalAlignment.Right, BorderBrush = LoopLook.Line, BorderThickness = new(1, 0, 0, 0), Effect = new DropShadowEffect { BlurRadius = 30, Opacity = 0.5, Direction = 180, ShadowDepth = 8 } };
        // The shadow is drawn apart, or everything in the drawer would be drawn softly with it.
        panel.Effect = null;
        close = LoopLook.Clickable(Theme.Icon("\uE711", 12, LoopLook.Ink), store.CloseFile, "Close (Esc)");
        (close.Width, close.Height, close.CornerRadius, close.Background, close.HorizontalAlignment, close.VerticalAlignment) = (30, 30, new(15), LoopLook.Raise, HorizontalAlignment.Right, VerticalAlignment.Top);
        Children.Add(panel);
        Children.Add(close);
        SizeChanged += (_, _) => Fit();
    }

    private void Fit()
    {
        panel.Width = Math.Max(Math.Min(420, ActualWidth), Math.Min(ActualWidth - 72, ActualWidth * 0.56));
        close.Margin = new(0, 11, panel.Width + 12, 0);
    }

    /// <summary>A web or Office preview is a window of its own and would show through what covers The Loop.</summary>
    internal void Covered(bool covered) => viewer.Visibility = covered ? Visibility.Hidden : Visibility.Visible;
    internal void Pause() => Empty();
    private void Empty() { opening.Cancel(); view?.Dispose(); view = null; viewer.Child = null; shownKey = null; }

    internal bool Find()
    {
        if (view?.CanFind != true) return false;
        findBar.Visibility = Visibility.Visible;
        finder.Focus();
        finder.SelectAll();
        return true;
    }

    internal void Show(bool allowed)
    {
        var source = allowed ? store.Overview.Source(store.Selected) : null;
        var item = allowed ? store.Focus : null;
        if (source == null && item == null) { Visibility = Visibility.Collapsed; Empty(); return; }
        var opened = !IsOpen;
        Visibility = Visibility.Visible;
        Fit();
        if (opened) body.Focus();
        if (source == null) { Missing(item!); return; }
        var key = $"{source.Id}|{source.ContentHash}|{store.FocusLink}|{store.FileOf(source) != null}";
        if (key != shownKey)
        {
            Empty();
            shownKey = key;
            cell = null;
            findBar.Visibility = Visibility.Collapsed;
            _ = Load(source, key);
        }
        Head(source);
        Facts(source);
        Problem(item, source);
    }

    private async global::System.Threading.Tasks.Task Load(LoopSource source, string key)
    {
        opening = new();
        var token = opening.Token;
        viewer.Child = LoopParts.Loading("Reading the file…");
        try
        {
            var file = await store.Resolve(source, token);
            if (token.IsCancellationRequested || key != shownKey) return;
            using var dark = LoopLook.As(true);
            view = new(store, source, file, store.Focus?.FileId == source.Id ? store.Cited : null);
            view.Found += place => { cell = place; if (store.Overview.Source(source.Id) is { } now) { using var held = LoopLook.As(true); Problem(store.Focus, now); } };
            viewer.Child = view;
        }
        catch (Exception error) when (LassoApi.IsExpected(error) || error is UnauthorizedAccessException)
        {
            if (token.IsCancellationRequested) return;
            using var dark = LoopLook.As(true);
            viewer.Child = LoopParts.Empty("\uEDA2", "Can’t Show This File", error is ApiException ? error.Message : "Lasso couldn’t read it.");
        }
    }

    private void Missing(LoopReviewItem item)
    {
        Empty();
        var directory = store.Overview.Directory(item.DirectoryId);
        head.Child = facts.Child = null;
        head.BorderThickness = facts.BorderThickness = new(0);
        viewer.Child = LoopParts.Empty(item.Kind == "directory" ? "\uE8B7" : "\uE9CE", item.Path is { } path ? LoopFormat.Name(path) : store.Overview.DirectoryName(item.DirectoryId),
            item.Kind == "directory" ? directory?.RootPath ?? "" : "Lasso can’t find this file where it was linked.");
        Problem(item, null);
    }

    private async void Told(string words)
    {
        using (LoopLook.As(true)) facts.Child = LoopParts.Banner(words, LoopLook.Sky);
        await global::System.Threading.Tasks.Task.Delay(2500);
        using var dark = LoopLook.As(true);
        if (IsOpen && store.Overview.Source(store.Selected) is { } now) Facts(now);
    }

    // MARK: The head and what is known

    private void Head(LoopSource source)
    {
        var file = store.FileOf(source);
        var tools = new List<FrameworkElement>();
        if (file != null)
        {
            var primary = SourceOpener.ProgramFor("." + source.Extension);
            var name = primary == null ? null : AppName(primary);
            Border more = null!;
            var edit = LoopLook.Button(name == null ? "Edit" : panel.Width > 620 ? $"Edit in {name}" : "Edit", () => store.Edit(source), true, "\uE70F");
            AutomationProperties.SetName(edit, name == null ? "Edit" : $"Edit in {name} (Ctrl+E)");
            edit.ToolTip = "Ctrl+E";
            more = LoopParts.Tool("\uE70D", () => LoopMenu.Show(more, OpenWith(file, source, primary)), "Open With", 10);
            tools.Add(LoopParts.Across(2, edit, more));
        }
        else tools.Add(new Border { Child = LoopLook.Text("Edit", 12.5, LoopLook.Ink3), ToolTip = "Connect the drive this file is on to edit it", Padding = new(12, 4, 12, 5), Background = LoopLook.Raise, CornerRadius = new(14) });
        if (view != null || file != null) tools.Add(LoopParts.Tool("\uE724", () => SendCopy(source), "Send a copy: puts the file on the clipboard, ready to paste into Mail, Teams or a folder"));
        if (source.Size > 0) tools.Add(LoopParts.Tool("\uE71B", () => store.AskShare(source), "Share a Lasso link to this file. Links stop working after 48 hours. (Ctrl+Alt+L)"));
        if (file != null) tools.Add(LoopParts.Tool("\uE838", () => SourceOpener.Reveal(file), "Show in File Explorer (Ctrl+Alt+R)"));
        tools.Add(LoopParts.Tool("\uE8F2", () => store.RequestReview(source), "Ask people to review this file"));
        var title = LoopLook.Text(source.Name, 14.5, weight: FontWeights.SemiBold);
        title.ToolTip = source.Name;
        head.Child = LoopParts.Row([TypeIcon.View(source.Extension, 22)], title, tools, 6);
        (head.Height, head.Padding, head.BorderBrush, head.BorderThickness) = (52, new(16, 0, 10, 0), LoopLook.Line, new(0, 0, 0, 1));
    }

    private void Facts(LoopSource source)
    {
        var place = string.Join(" › ", source.Folder.Split('/', StringSplitOptions.RemoveEmptyEntries).Prepend(store.Overview.DirectoryName(source.DirectoryId)));
        var first = LoopLook.Text($"{place} · Edited {LoopFormat.Full(source.ModifiedAt)} · {LoopFormat.Size(source.Size)}", 12, LoopLook.Ink2, wrap: true);
        var used = LoopLook.Text(source.Counts.Total == 0 ? "Not used yet" : source.Counts.Summary + (source.LastUsedAt == null ? "" : " · last used " + LoopFormat.Ago(source.LastUsedAt)), 12, LoopLook.Ink3, wrap: true);
        UIElement? banner = store.FileOf(source) == null ? source.ContentHash == null ? null : LoopParts.Banner("The drive this file is on isn’t connected. This is the copy Lasso saved.", LoopParts.Busy)
            : SourceOpener.ProgramFor("." + source.Extension) == null ? LoopParts.Banner(LoopFiles.NoEditor(source.Extension), LoopLook.Sky) : null;
        facts.Child = LoopParts.Down(4, first, used, banner);
        (facts.Padding, facts.BorderBrush, facts.BorderThickness) = (new(16, 10, 16, 10), LoopLook.Line, new(0, 0, 0, 1));
    }

    // MARK: Why it needs review

    private void Problem(LoopReviewItem? item, LoopSource? source)
    {
        if (item == null || source != null && item.FileId != source.Id) { problem.Child = null; problem.Padding = new(0); return; }
        var name = item.Path is { } path ? LoopFormat.Name(path) : "its source";
        var turns = new List<FrameworkElement>();
        var at = Array.FindIndex(item.Links, link => link.Id == store.FocusLink);
        if (item.Links.Length > 1 && at >= 0)
        {
            turns.Add(LoopLook.Text($"{at + 1} of {item.Links.Length}", 11.5, LoopLook.Ink3));
            if (at > 0) turns.Add(LoopParts.Tool("\uE76B", () => store.FocusOn(item.Links[at - 1].Id), "Previous link", 10));
            if (at < item.Links.Length - 1) turns.Add(LoopParts.Tool("\uE76C", () => store.FocusOn(item.Links[at + 1].Id), "Next link", 10));
        }
        var parts = new List<UIElement?> { LoopParts.Row([Theme.Icon("\uE7BA", 13, LoopParts.Busy)], LoopLook.Text(item.Title.Length > 0 ? item.Title : item.KindName, 13, weight: FontWeights.SemiBold), turns, 6) };
        var actions = new WrapPanel();
        void Add(string title, string glyph, Action act, string? help = null, bool enabled = true) { var button = LoopLook.Button(title, act, glyph: glyph); (button.Margin, button.ToolTip, button.IsEnabled) = (new(0, 0, 6, 6), help, enabled); actions.Children.Add(button); }
        UIElement Value(string title, string value) => new Border { Child = LoopParts.Across(5, LoopLook.Text(title, 11.5, LoopLook.Ink3), LoopLook.Text(value, 12.5, weight: FontWeights.Medium)), Background = LoopLook.Raise, CornerRadius = new(10), Padding = new(9, 3, 9, 4), Margin = new(0, 0, 6, 0) };
        if (store.Cited is { } link)
        {
            if (link.Label is { Length: > 0 } label) parts.Add(LoopLook.Text(label, 12.5, LoopLook.Ink2, wrap: true));
            if (link.Health == LoopHealth.Changed && link.Linked is { } linked && link.Current is { } now) parts.Add(LoopParts.Across(0, Value("Linked", linked), Value("Now", now)));
            else if (link.Linked is { Length: > 0 } only && only != link.Label) parts.Add(LoopParts.Across(0, Value("Linked", only)));
            if (link.Issue is { Length: > 0 } issue) parts.Add(LoopLook.Text(issue, 12, LoopLook.Ink2, wrap: true));
            if (link.DocumentPath != null) parts.Add(LoopLook.Text($"In {link.DocumentName}: “{link.Text}”", 12, LoopLook.Ink2, wrap: true));
        }
        else if (item.Detail.Length > 0) parts.Add(LoopLook.Text(item.Detail, 12.5, LoopLook.Ink2, wrap: true));
        switch (item.Kind)
        {
            case "changed" or "missing" or "unverified":
                if (store.Cited is not { } cited) break;
                Add("Open " + cited.DocumentName, "\uE8A7", () => store.OpenDocument(cited), "Open the document at these words, to change them yourself", store.DocumentOf(cited) != null);
                if (cell is { Name: { } spot } place && source != null && store.FileOf(source) is { } file) Add("Open at " + spot, "\uE80A", () => SourceOpener.Open(file, new(place.SheetName, spot, null, null, null)), $"Open {name} in its app at the cited cell");
                if (cited.Health == LoopHealth.Changed) Add("Keep Linked Value", "\uE73E", () => store.KeepLinked(cited), "Keep citing the value the document linked. The document doesn’t change.");
                Add("Remove Link…", "\uE738", () =>
                {
                    if (LassoHost.Current?.Confirm("Remove This Link?", $"“{cited.Text}” stays in {cited.DocumentName} as it is written. Lasso stops checking it against {name}.", "Remove Link") == true) store.RemoveLink(cited);
                }, "Stop tracking this link. The document’s words stay as they are.");
                break;
            case "drifted":
                if (source is { Size: > 0 }) Add("Share Again", "\uE71B", () => store.AskShare(source), "Make a new share link to the file as it is now");
                if (store.Overview.Outgoing.FirstOrDefault(share => "share:" + share.Id == item.Id) is { Status: "active" } shared) Add("Stop Sharing", "\uE711", () => store.StopSharing(shared));
                break;
            case "directory":
                Add("Try Again", "\uE72C", () => store.RetryDirectory(item.DirectoryId));
                if (store.Overview.Directory(item.DirectoryId) is { IsApp: false, Available: true } directory) Add("Show in File Explorer", "\uE838", () => SourceOpener.OpenFolder(directory.RootPath));
                break;
            default:
                if (item.Kind == "unreadable") Add("Retry Reading", "\uE72C", () => store.RetryDirectory(item.DirectoryId), "Read this directory again and retry the file");
                Add("Dismiss", "\uE73E", () => { store.Dismiss([item.Id]); store.CloseFile(); }, "Hide this from Needs Review and notifications");
                break;
        }
        actions.Margin = new(0, 2, 0, -6);
        parts.Add(actions);
        problem.Child = new Border { Child = LoopParts.Down(8, [.. parts]), Background = Theme.Solid(0x12F5A623), BorderBrush = Theme.Solid(0x47F5A623), BorderThickness = new(1), CornerRadius = new(10), Padding = new(12, 10, 12, 10) };
        problem.Padding = new(12, 10, 12, 10);
    }

    // MARK: Other apps

    private static string? AppName(string program)
    {
        try { var info = FileVersionInfo.GetVersionInfo(program); return info.FileDescription is { Length: > 0 and < 40 } name ? name.Trim() : Path.GetFileNameWithoutExtension(program); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { return null; }
    }

    private static List<LoopMenu.Item> OpenWith(string file, LoopSource source, string? primary)
    {
        var items = new List<LoopMenu.Item>();
        foreach (var program in Programs("." + source.Extension).Where(program => !string.Equals(program, primary, StringComparison.OrdinalIgnoreCase) && (!OpenRules.IsScript(file) || OpenRules.IsEditor(program))).Take(8))
            if (AppName(program) is { } name) items.Add(new("Open in " + name, () => Run(program, file)));
        if (items.Count > 0) items.Add(LoopMenu.Line);
        items.Add(new("Choose Another App…", () => { try { using var _ = Process.Start(new ProcessStartInfo("rundll32.exe", $"shell32.dll,OpenAs_RunDLL {file}")); } catch (System.ComponentModel.Win32Exception error) { HostPaths.Log("Open With: " + error.Message); } }));
        return items;
    }

    private static void Run(string program, string file)
    {
        var start = new ProcessStartInfo(program) { UseShellExecute = false };
        start.ArgumentList.Add(file);
        try { using var _ = Process.Start(start); }
        catch (Exception error) when (error is System.ComponentModel.Win32Exception or InvalidOperationException) { HostPaths.Log("Open With: " + error.Message); }
    }

    /// <summary>The programs Windows lists for a kind of file.</summary>
    private static List<string> Programs(string extension)
    {
        var found = new List<string>();
        try
        {
            using var listed = Microsoft.Win32.Registry.CurrentUser.OpenSubKey($@"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\{extension}\OpenWithList");
            foreach (var letter in listed?.GetValue("MRUList") as string ?? "")
                if (listed!.GetValue(letter.ToString()) is string name && SourceOpener.Installed(name) is { } program) found.Add(program);
        }
        catch (Exception error) when (error is System.Security.SecurityException or UnauthorizedAccessException or IOException) { }
        return found.Distinct(StringComparer.OrdinalIgnoreCase).ToList();
    }

    private async void SendCopy(LoopSource source)
    {
        try
        {
            var file = await store.Resolve(source, default);
            Clipboard.SetFileDropList([file]);
            Told("Copied. Paste it into a message or a folder.");
        }
        catch (Exception error) when (LassoApi.IsExpected(error) || error is ExternalException) { store.Say("The file couldn’t be copied.", error); }
    }
}
