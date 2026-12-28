using System;
using System.Collections.Generic;
using System.Linq;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Shapes;
using Lasso.Windows.Assist;
using Lasso.Windows.Core;

namespace Lasso.Windows.Ui;

/// <summary>
/// The panel under the notification-area icon: suggestions on or off, the folders, drives and apps
/// Lasso reads, and the way to everything else. Mirrors the Mac's menu bar panel.
/// </summary>
internal sealed class TrayPanel : Window
{
    private const double PanelWidth = 296, MostHeight = 650, RowHeight = 26, FolderHeight = 32, SearchFrom = 9;
    private const int ListRows = 4;
    private readonly LassoHost host;
    private readonly StackPanel rows = new() { Margin = new(0, 6, 0, 6) };
    private readonly ScrollViewer scroller;
    private readonly Border surface;
    private readonly TextBox search = new() { FontSize = 12.5, BorderThickness = new(0), Background = Brushes.Transparent, VerticalContentAlignment = VerticalAlignment.Center };
    private readonly HashSet<string> open = [];
    private readonly Dictionary<string, double> scrolled = [];
    private FolderSelection? removing;
    private string? coloring;
    private ColorPalette? palette;
    private Rect anchor;
    private DateTime closed;
    private int held;
    private bool shut, menuOpen, stale;

    internal TrayPanel(LassoHost host)
    {
        this.host = host;
        Title = "Lasso";
        WindowStyle = WindowStyle.None;
        ResizeMode = ResizeMode.NoResize;
        ShowInTaskbar = false;
        Topmost = true;
        Width = PanelWidth;
        SizeToContent = SizeToContent.Height;
        MaxHeight = MostHeight;
        AllowsTransparency = true;
        FontFamily = Theme.Font;
        UseLayoutRounding = true;
        Background = Brushes.Transparent;
        scroller = new() { Content = rows, VerticalScrollBarVisibility = ScrollBarVisibility.Auto, Focusable = false };
        surface = new() { CornerRadius = new(8), BorderThickness = new(1), Child = scroller };
        Content = surface;
        Deactivated += (_, _) => { if (held == 0) Leave(); };
        Closing += (_, e) => { if (!shut) { e.Cancel = true; Leave(); } };
        PreviewKeyDown += Pressed;
        PreviewMouseUp += (_, _) => { if (stale) Dispatcher.BeginInvoke(new Action(Refresh)); };
        SizeChanged += (_, _) => Place();
        search.TextChanged += (_, _) => Refresh();
        AutomationProperties.SetName(search, "Search work directories");
        Theme.Changed += Refresh;
    }

    /// <summary>The panel's place on screen, in pixels, for a tip to stand by.</summary>
    internal Rect Position => new(PointToScreen(new()), PointToScreen(new(ActualWidth, ActualHeight)));

    internal void Toggle(Rect? icon)
    {
        // The click that closes the panel by leaving it is the same click that asks to toggle it.
        if (IsVisible) Leave();
        else if (DateTime.UtcNow - closed > TimeSpan.FromMilliseconds(350)) Open(icon);
    }

    internal void Open(Rect? icon)
    {
        if (icon != null) anchor = icon.Value;
        if (!IsVisible) { search.Text = ""; removing = null; coloring = null; }
        Refresh(force: true);
        Show();
        Place();
        Activate();
        AssistNative.SetForegroundWindow(new WindowInteropHelper(this).Handle);
    }

    internal void Leave()
    {
        if (!IsVisible) return;
        closed = DateTime.UtcNow;
        Hide();
        (coloring, removing, menuOpen) = (null, null, false);
        host.PanelClosed();
    }

    internal void Shut() { shut = true; Theme.Changed -= Refresh; Close(); }

    /// <summary>Keeps the panel open while a dialog it asked for is in front.</summary>
    internal IDisposable Hold() { held++; return new Release(this); }
    private sealed class Release(TrayPanel panel) : IDisposable { public void Dispose() { if (--panel.held == 0 && panel.IsVisible) panel.Activate(); } }

    internal void Expand(params string[] groups) => open.UnionWith(groups);

    private void Place()
    {
        if (!IsVisible || PresentationSource.FromVisual(this)?.CompositionTarget is not { } target) return;
        var scale = target.TransformToDevice.M11;
        var area = AssistNative.WorkArea(new() { Left = (int)anchor.Left, Top = (int)anchor.Top, Right = (int)anchor.Right, Bottom = (int)anchor.Bottom });
        double width = ActualWidth * scale, height = ActualHeight * scale, gap = 12 * scale;
        var left = Math.Clamp(anchor.Left + anchor.Width / 2 - width / 2, area.Left + gap, Math.Max(area.Left + gap, area.Right - width - gap));
        // Beside the taskbar, whichever edge of the screen it is on.
        var top = anchor.Top + anchor.Height / 2 > (area.Top + area.Bottom) / 2.0 ? area.Bottom - height - gap : area.Top + gap;
        AssistNative.SetWindowPos(new WindowInteropHelper(this).Handle, new IntPtr(-1), (int)left, (int)top, 0, 0, 0x0011);
    }

    private void Pressed(object sender, KeyEventArgs e)
    {
        var control = Keyboard.Modifiers == ModifierKeys.Control;
        if (e.Key == Key.Escape)
        {
            if (removing != null) { removing = null; Refresh(); }
            else if (search.Text.Length > 0) search.Text = "";
            else Leave();
        }
        else if (control && e.Key == Key.OemComma) host.OpenSettings();
        else if (control && e.Key == Key.Q) host.Quit();
        else if (e.Key is Key.Down or Key.Up) (Keyboard.FocusedElement as UIElement ?? this).MoveFocus(new(e.Key == Key.Down ? FocusNavigationDirection.Next : FocusNavigationDirection.Previous));
        else return;
        e.Handled = true;
    }

    internal void Refresh() => Refresh(force: false);

    private void Refresh(bool force)
    {
        if (!force && !IsVisible) return;
        // Nothing under a pressed button or an open menu is swapped out.
        if (!force && (menuOpen || palette?.IsDragging == true || Mouse.LeftButton == MouseButtonState.Pressed)) { stale = true; return; }
        stale = false;
        surface.Background = Theme.Surface;
        surface.BorderBrush = Theme.Outline;
        var focused = Keyboard.FocusedElement as DependencyObject;
        var name = focused is null or Window ? null : AutomationProperties.GetName(focused);
        rows.Children.Clear();
        Header();
        Folders();
        Connected();
        Commands();
        if (string.IsNullOrEmpty(name) || focused == search) { if (focused == search) search.Focus(); return; }
        UpdateLayout();
        Find(rows, name)?.Focus();
    }

    private static UIElement? Find(DependencyObject parent, string name)
    {
        for (var i = 0; i < VisualTreeHelper.GetChildrenCount(parent); i++)
        {
            var child = VisualTreeHelper.GetChild(parent, i);
            if (child is UIElement { Focusable: true } element && AutomationProperties.GetName(child) == name) return element;
            if (Find(child, name) is { } found) return found;
        }
        return null;
    }

    // MARK: Rows

    private void Header()
    {
        var on = host.Directories.Count(folder => host.IsOn(folder.Id, folder.Active) && folder.Available) + host.Connections.Count(app => host.IsOn(app.Id, app.Active));
        var words = host.State switch
        {
            ServerState.Starting => "Starting…", ServerState.Failed => "The server is unavailable.",
            _ when host.Locked => host.Busy!,
            _ when host.Directories.Count + host.Connections.Count == 0 => "Add a folder of your work files to get source suggestions.",
            _ when HostSettings.Current.RecordOnly => "Recording AI writing. Suggestions are off.",
            _ when !host.SuggestsNow => "Suggestions are off.",
            _ when on == 0 => "Switch on a work directory to get suggestions.",
            _ => $"Suggesting from {(on == 1 ? "1 directory" : $"{on} directories")}",
        };
        var title = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
        title.Children.Add(Theme.Text("Lasso", 14, weight: FontWeights.SemiBold));
        title.Children.Add(Theme.Text(words, 11.5, Theme.Secondary, wrap: true));
        var toggle = Theme.Switch(host.SuggestsNow, _ => host.ToggleSuggestions(), name: "Suggest While Typing");
        toggle.IsEnabled = host.IsReady && !HostSettings.Current.RecordOnly;
        toggle.ToolTip = "Suggest While Typing";
        toggle.Margin = new(10, 0, 0, 0);
        var row = new DockPanel { Margin = new(14, 6, 14, 6) };
        DockPanel.SetDock(toggle, Dock.Right);
        row.Children.Add(toggle);
        row.Children.Add(title);
        rows.Children.Add(row);
        if (host.AssistantProblem is { } problem) { Note(problem, Theme.Critical); Command("Retry Suggestions", host.RetrySuggestions); }
        if (host.WorkspaceError is { } error) Note(error, Theme.Critical);
        if (host.State == ServerState.Failed)
        {
            Command("Restart Server", host.RestartServer);
            Command("Open Log Folder", () => SourceOpener.OpenFolder(HostPaths.Logs));
        }
        Line();
    }

    private void Folders()
    {
        var folders = host.Directories;
        var names = host.Names();
        if (!Section("Work Directories", folders.Count)) return;
        if (folders.Count >= SearchFrom) SearchField();
        var query = folders.Count >= SearchFrom ? search.Text.Trim() : "";
        var shown = folders.Select((folder, index) => (Folder: folder, Name: names[index])).Where(row => query.Length == 0 || row.Name.Contains(query, StringComparison.CurrentCultureIgnoreCase) || row.Folder.RootPath.Contains(query, StringComparison.CurrentCultureIgnoreCase)).ToArray();
        var order = shown.Select(row => row.Folder.Id).ToArray();
        removing = removing?.Pruned(folders.Select(folder => folder.Id).ToArray());
        var list = new StackPanel();
        foreach (var (folder, name) in shown) list.Children.Add(FolderRow(folder, name, order));
        if (shown.Length == 0 && query.Length > 0) list.Children.Add(Words($"No directory matches “{query}”.", Theme.Secondary));
        Listed("folders", list, shown.Length, FolderHeight);
        if (removing == null) { AddFolders(); return; }
        var chosen = removing.Ordered(folders.Select(folder => folder.Id));
        Command(WorkspaceText.RemovalCommand(chosen.Length), () => { if (host.RemoveDirectories(chosen)) { removing = null; Refresh(); } }, enabled: chosen.Length > 0 && !host.Locked, brush: Theme.Critical);
        var all = removing.ContainsAll(order);
        Command(all ? "Deselect All" : "Select All", () => { removing = all ? FolderSelection.None : removing!.All(order); Refresh(); });
        Command("Cancel", () => { removing = null; Refresh(); });
    }

    private UIElement FolderRow(WorkDirectory folder, string name, string[] order)
    {
        var color = HostSettings.Current.ColorOf(folder.Id);
        var title = name + (!folder.Available ? " (unavailable)" : folder.NeedsAttention ? " (needs attention)" : "");
        var on = host.IsOn(folder.Id, folder.Active);
        var row = new DockPanel { MinHeight = FolderHeight, LastChildFill = true };
        UIElement lead;
        if (removing != null)
        {
            var picked = removing.Ids.Contains(folder.Id);
            var mark = Theme.Icon(picked ? "\uEC61" : "\uEA3A", 16, picked ? Theme.Critical : Theme.Tertiary);
            AutomationProperties.SetItemStatus(mark, picked ? "Selected" : "Not selected");
            mark.Margin = new(12, 0, 12, 0);
            lead = mark;
        }
        else
        {
            var toggle = Theme.Switch(on, _ => host.ToggleDirectory(folder.Id), color.Wpf(), name);
            toggle.IsEnabled = host.IsReady && !host.Locked && (folder.Available || on);
            toggle.LayoutTransform = new ScaleTransform(0.85, 0.85);
            toggle.Margin = new(0, 0, 10, 0);
            lead = toggle;
            var dot = Theme.Clickable(new Ellipse { Width = 11, Height = 11, Fill = Theme.Solid(color.Wpf()) }, () => { coloring = coloring == folder.Id ? null : folder.Id; Refresh(); }, $"Highlight color for {name}", focusable: true);
            dot.ToolTip = "Highlight color for text inserted from this folder";
            dot.Padding = new(5);
            dot.VerticalAlignment = VerticalAlignment.Center;
            DockPanel.SetDock(dot, Dock.Right);
            row.Children.Add(dot);
        }
        DockPanel.SetDock(lead, Dock.Left);
        row.Children.Insert(0, lead);
        Ending(row, folder.Progress, folder.Issue, color.Wpf(), name, () => host.FixDirectory(folder.Id));
        var label = Theme.Text(title, 13, folder.Available && !folder.NeedsAttention ? Theme.Label : Theme.Secondary);
        label.VerticalAlignment = VerticalAlignment.Center;
        row.Children.Add(label);
        Action act = removing != null ? () => { removing = removing!.Toggling(folder.Id, order, Keyboard.Modifiers.HasFlag(ModifierKeys.Shift)); Refresh(); } : () => host.ToggleDirectory(folder.Id);
        var area = Area(row, act, removing != null ? $"Select {name}" : null, host.IsReady && !host.Locked, removing != null);
        area.ToolTip = folder.Progress is { } progress ? progress.Activity + "…" : string.Join("\n", new[] { folder.RootPath, folder.Note, folder.Error, WorkspaceText.CloudNote(folder.OnlyInCloud) }.Where(part => !string.IsNullOrEmpty(part)));
        area.ContextMenu = Menu(
            ("Show in File Explorer", folder.Available ? () => host.RevealDirectory(folder.Id) : null),
            folder.OnlyInCloud > 0 ? (WorkspaceText.CloudAction(folder.OnlyInCloud), () => host.DownloadCloudFiles(folder.Id)) : default,
            ("Remove from Lasso", host.Locked ? null : () => host.RemoveDirectories([folder.Id])));
        if (coloring != folder.Id) return area;
        palette = new(color, chosen => ColorPalette.Keep(folder.Id, chosen)) { Margin = new(14, 2, 14, 10) };
        return new StackPanel { Children = { area, palette } };
    }

    /// <summary>What a row says on its right: how far reading has come, or what is wrong.</summary>
    private void Ending(DockPanel row, ReadProgress? progress, FolderIssue? issue, Color tint, string name, Action fix)
    {
        if (progress != null)
        {
            var percent = Theme.Text($"{progress.Percent}%", 11, Theme.Secondary);
            percent.Width = 32;
            percent.TextAlignment = TextAlignment.Right;
            var bar = new Border { Width = 56, Height = 4, CornerRadius = new(2), Background = Theme.Line, VerticalAlignment = VerticalAlignment.Center,
                Child = new Border { Width = 56 * progress.Percent / 100.0, CornerRadius = new(2), Background = Theme.Solid(tint), HorizontalAlignment = HorizontalAlignment.Left } };
            AutomationProperties.SetName(bar, $"Indexing {name}, {progress.Percent} percent");
            var pair = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center, Margin = new(8, 0, 0, 0), Children = { bar, percent } };
            DockPanel.SetDock(pair, Dock.Right);
            row.Children.Add(pair);
        }
        else if (issue != null)
        {
            var badge = Theme.Icon("\uE7BA", 13, Theme.Warning);
            badge.Margin = new(8, 0, 4, 0);
            AutomationProperties.SetName(badge, "Issue: " + issue.Message);
            DockPanel.SetDock(badge, Dock.Right);
            row.Children.Add(badge);
            HoverCard(badge, issue, fix);
        }
    }

    /// <summary>What went wrong and the button that mends it, for as long as the pointer is on either.</summary>
    private void HoverCard(FrameworkElement badge, FolderIssue issue, Action fix)
    {
        var words = new StackPanel { Width = 232, Margin = new(12) };
        words.Children.Add(Theme.Text(issue.Message, 12, wrap: true));
        var card = new System.Windows.Controls.Primitives.Popup { PlacementTarget = badge, Placement = System.Windows.Controls.Primitives.PlacementMode.Bottom, AllowsTransparency = true, StaysOpen = true,
            Child = new Border { Background = Theme.Card, BorderBrush = Theme.Outline, BorderThickness = new(1), CornerRadius = new(8), Child = words } };
        if (issue.Fix != null)
        {
            var button = Theme.Pill(issue.Fix, () => { card.IsOpen = menuOpen = false; fix(); }, prominent: true);
            button.Margin = new(0, 10, 0, 0);
            button.HorizontalAlignment = HorizontalAlignment.Left;
            words.Children.Add(button);
        }
        var wait = new System.Windows.Threading.DispatcherTimer { Interval = TimeSpan.FromMilliseconds(250) };
        wait.Tick += (_, _) => { wait.Stop(); card.IsOpen = badge.IsMouseOver || card.Child.IsMouseOver; menuOpen = card.IsOpen; if (!menuOpen && stale) Refresh(); };
        foreach (var part in new UIElement[] { badge, card.Child }) { part.MouseEnter += (_, _) => wait.Start(); part.MouseLeave += (_, _) => wait.Start(); }
        badge.Unloaded += (_, _) => { wait.Stop(); if (card.IsOpen) card.IsOpen = menuOpen = false; };
    }

    private void AddFolders()
    {
        if (host.Addition is { } addition)
        {
            var (title, detail, percent, failed) = addition.State(host.Directories);
            var words = new StackPanel { VerticalAlignment = VerticalAlignment.Center, Margin = new(0, 4, 0, 4) };
            words.Children.Add(Theme.Text(title, 13, failed ? Theme.Critical : Theme.Label));
            if (detail.Length > 0) words.Children.Add(Theme.Text(percent is { } done ? $"{detail}  ·  {done}%" : detail, 11.5, Theme.Secondary));
            var row = new DockPanel { Margin = new(14, 0, 14, 0) };
            var glyph = Theme.Icon(failed ? "\uE7BA" : addition.Succeeded == true ? "\uE73E" : "\uE895", 14, failed ? Theme.Critical : addition.Succeeded == true ? Theme.Success : Theme.Accent);
            glyph.Margin = new(0, 0, 10, 0);
            DockPanel.SetDock(glyph, Dock.Left);
            row.Children.Add(glyph);
            row.Children.Add(words);
            rows.Children.Add(row);
            return;
        }
        Command("Add Work Directories…", host.AddDirectories, glyph: "\uE710", enabled: host.IsReady && !host.Locked);
    }

    private void Connected()
    {
        foreach (var (title, cloud) in new[] { ("Cloud Drives", true), ("Connected Apps", false) })
        {
            var apps = host.Connections.Where(app => app.IsCloud == cloud).ToArray();
            var offers = cloud ? host.Offers.Where(offer => !offer.Connected && offer.Available && host.Connections.All(app => app.Provider != offer.Provider)).ToArray() : [];
            if (apps.Length + offers.Length == 0) continue;
            Line();
            if (!Section(title, apps.Length)) continue;
            var list = new StackPanel();
            foreach (var app in apps) list.Children.Add(AppRow(app));
            Listed(title, list, apps.Length, FolderHeight);
            foreach (var offer in offers) Command(offer.Title, () => host.ConnectCloud(offer), offer.Help, enabled: host.IsReady && !host.Locked);
        }
    }

    private UIElement AppRow(ConnectedApp app)
    {
        var color = HostSettings.Current.ColorOf(app.ProjectId);
        var on = host.IsOn(app.Id, app.Active);
        var row = new DockPanel { MinHeight = FolderHeight };
        var toggle = Theme.Switch(on, _ => host.ToggleConnection(app.Id), color.Wpf(), app.Name);
        toggle.IsEnabled = host.IsReady && !host.Locked && app.ProjectId != null;
        toggle.LayoutTransform = new ScaleTransform(0.85, 0.85);
        toggle.Margin = new(0, 0, 10, 0);
        DockPanel.SetDock(toggle, Dock.Left);
        row.Children.Add(toggle);
        Ending(row, app.Progress ?? (app.IsBusy ? new(0, "fetching", "") : null), app.Issue, color.Wpf(), app.Name, () => host.SyncConnection(app.Id));
        var label = Theme.Text(app.Name + (app.Status == "error" ? " (needs attention)" : ""), 13, app.Status == "error" ? Theme.Secondary : Theme.Label);
        label.VerticalAlignment = VerticalAlignment.Center;
        row.Children.Add(label);
        var area = Area(row, () => host.ToggleConnection(app.Id), null, host.IsReady && !host.Locked && app.ProjectId != null, false);
        var synced = app.LastSynced is { } when ? $"{app.ItemCount:N0} items, read {WorkspaceText.Ago(when, DateTime.UtcNow)}" : null;
        area.ToolTip = string.Join("\n", new[] { app.Progress?.Activity + (app.Progress != null ? "…" : ""), app.Account, synced, app.Error, WorkspaceText.CloudNote(app.OnlyInCloud) }.Where(part => !string.IsNullOrEmpty(part)));
        area.ContextMenu = Menu(("Sync Now", app.IsBusy ? null : () => host.SyncConnection(app.Id)),
            app.OnlyInCloud > 0 && app.ProjectId != null ? (WorkspaceText.CloudAction(app.OnlyInCloud), () => host.DownloadCloudFiles(app.ProjectId)) : default,
            ("Open Connect Window…", () => host.OpenConnect()), ("Disconnect…", host.Locked ? null : () => host.Disconnect(app.Id)));
        return area;
    }

    private void Commands()
    {
        Line();
        if (Section("More", null))
        {
            var drives = host.Drives;
            if (drives.Count > 0 && Section("External Drives", drives.Count, inset: 12))
            {
                var names = host.DriveNames();
                for (var i = 0; i < drives.Count; i++) DriveRows(drives[i], names[i]);
            }
            Command("Connect 3rd Party Apps…", () => host.OpenConnect(), "Mail, calendars, notes and cloud drives", host.IsReady);
            if (host.Directories.Count > 0) Command("Remove Work Directories…", () => { removing = FolderSelection.None; open.Remove("-Work Directories"); Refresh(); }, "The folders and their files are not changed.", host.IsReady && !host.Locked && removing == null);
        }
        Line();
        Command("Open The Loop", host.OpenLoopByHand, enabled: host.IsReady, keys: "Ctrl+Shift+L", badge: host.Waiting);
        Command("Check a Document…", () => host.CheckDocument(), "Who wrote each part of a document, from its AI record", host.IsReady);
        Command("Settings…", () => host.OpenSettings(), keys: "Ctrl+,");
        Command("Quit Lasso", host.Quit, "Turns Lasso off. Press Ctrl+L to start it again.", keys: "Ctrl+Q");
    }

    private void DriveRows(ExternalDrive drive, string name)
    {
        if (!Section("Drive " + drive.Id, null, drive.Title(name), 24, drive.Summary)) return;
        var ready = host.IsReady && !host.Locked;
        if (drive.Connected)
        {
            Command("Index Entire Drive", () => host.IndexDrive(drive, true), enabled: ready, inset: 36);
            Command("Choose Folders…", () => host.IndexDrive(drive, false), enabled: ready, inset: 36);
            if (drive.Decision == "connected") Command("Not Now", () => host.DecideDrive(drive, "dismiss"), enabled: ready, inset: 36);
        }
        if (drive.Decision == "disconnected") Command("Keep Saved Index", () => host.DecideDrive(drive, "keep"), enabled: ready, inset: 36);
        if (drive.Workspaces.Length > 0) Command("Remove Saved Data…", () => host.DecideDrive(drive, "remove"), enabled: ready, inset: 36);
    }

    // MARK: Parts

    /// <summary>A heading that folds its rows away. More, drives and each drive begin folded; the lists begin open.</summary>
    private bool Section(string key, int? count, string? title = null, double inset = 0, string? help = null)
    {
        var folds = key is "More" or "External Drives" || key.StartsWith("Drive ", StringComparison.Ordinal);
        var shown = folds ? open.Contains(key) : !HostSettings.Current.CollapsedSections.Contains(key);
        var chevron = Theme.Icon(shown ? "\uE70D" : "\uE76C", 9, Theme.Secondary);
        chevron.Margin = new(0, 1, 8, 0);
        var row = new DockPanel { MinHeight = RowHeight };
        DockPanel.SetDock(chevron, Dock.Left);
        row.Children.Add(chevron);
        if (count is > 0) { var number = Theme.Text(count.Value.ToString(), 11.5, Theme.Tertiary); number.VerticalAlignment = VerticalAlignment.Center; DockPanel.SetDock(number, Dock.Right); row.Children.Add(number); }
        var label = Theme.Text(title ?? key, folds ? 13 : 12, folds ? Theme.Label : Theme.Secondary, folds ? null : FontWeights.SemiBold);
        label.VerticalAlignment = VerticalAlignment.Center;
        row.Children.Add(label);
        var area = Area(row, () =>
        {
            if (folds) { if (!open.Remove(key)) open.Add(key); Refresh(); }
            else HostSettings.Current.Update(settings => { if (!settings.CollapsedSections.Remove(key)) settings.CollapsedSections.Add(key); });
        }, $"{(shown ? "Collapse" : "Expand")} {title ?? key}", true, true);
        area.Padding = new(area.Padding.Left + inset, 0, area.Padding.Right, 0);
        area.ToolTip = help;
        rows.Children.Add(area);
        return shown;
    }

    private void Command(string title, Action action, string? help = null, bool enabled = true, string? glyph = null, string? keys = null, Brush? brush = null, double inset = 0, int badge = 0)
    {
        var row = new DockPanel { MinHeight = RowHeight };
        if (glyph != null) { var icon = Theme.Icon(glyph, 12, Theme.Accent); icon.Margin = new(0, 0, 10, 0); DockPanel.SetDock(icon, Dock.Left); row.Children.Add(icon); }
        if (keys != null) { var hint = Theme.Text(keys, 11.5, Theme.Tertiary); hint.VerticalAlignment = VerticalAlignment.Center; DockPanel.SetDock(hint, Dock.Right); row.Children.Add(hint); }
        if (badge > 0)
        {
            var number = new Border { Background = Theme.Critical, CornerRadius = new(8), Padding = new(5, 0, 5, 1), Margin = new(0, 0, 8, 0), VerticalAlignment = VerticalAlignment.Center, Child = Theme.Text(badge.ToString(), 10.5, Theme.IsDark ? Brushes.Black : Brushes.White, FontWeights.SemiBold) };
            DockPanel.SetDock(number, Dock.Right);
            row.Children.Add(number);
        }
        var label = Theme.Text(title, 13, enabled ? brush ?? Theme.Label : Theme.Tertiary);
        label.VerticalAlignment = VerticalAlignment.Center;
        row.Children.Add(label);
        var area = Area(row, action, title, enabled, true);
        area.Padding = new(area.Padding.Left + inset, 0, area.Padding.Right, 0);
        area.ToolTip = help;
        rows.Children.Add(area);
    }

    private static Border Area(UIElement content, Action action, string? name, bool enabled, bool focusable)
    {
        var area = Theme.Clickable(content, () => { if (enabled) action(); }, name, focusable && enabled);
        area.IsHitTestVisible = true;
        area.IsEnabled = true;
        area.Margin = new(5, 0, 5, 0);
        area.Padding = new(9, 0, 9, 0);
        area.Cursor = Cursors.Arrow;
        return area;
    }

    private ContextMenu Menu(params (string? Title, Action? Action)[] items)
    {
        var menu = new ContextMenu();
        foreach (var (title, action) in items.Where(item => item.Title != null))
        {
            var item = new MenuItem { Header = title!.Replace("_", "__"), IsEnabled = action != null };
            item.Click += (_, _) => { menuOpen = false; action?.Invoke(); };
            menu.Items.Add(item);
        }
        menu.Opened += (_, _) => menuOpen = true;
        menu.Closed += (_, _) => { menuOpen = false; if (stale) Refresh(); };
        return menu;
    }

    /// <summary>More than four rows scroll in place, keeping where they were scrolled to.</summary>
    private void Listed(string key, StackPanel list, int count, double height)
    {
        if (count <= ListRows || coloring != null && list.Children.OfType<StackPanel>().Any()) { rows.Children.Add(list); return; }
        var view = new ScrollViewer { Content = list, Height = height * ListRows, VerticalScrollBarVisibility = ScrollBarVisibility.Auto, Focusable = false };
        view.Loaded += (_, _) => view.ScrollToVerticalOffset(scrolled.GetValueOrDefault(key));
        view.ScrollChanged += (_, e) =>
        {
            if (view.IsLoaded) scrolled[key] = view.VerticalOffset;
            double top = view.VerticalOffset > 0.5 ? 14 : 0, bottom = view.VerticalOffset < view.ScrollableHeight - 0.5 ? 14 : 0, tall = height * ListRows;
            view.OpacityMask = new LinearGradientBrush(new([new(top > 0 ? Colors.Transparent : Colors.Black, 0), new(Colors.Black, top / tall), new(Colors.Black, 1 - bottom / tall), new(bottom > 0 ? Colors.Transparent : Colors.Black, 1)]), 90);
        };
        // At an end, the wheel goes on to the panel.
        view.PreviewMouseWheel += (_, e) => { if (e.Delta > 0 ? view.VerticalOffset <= 0 : view.VerticalOffset >= view.ScrollableHeight) { e.Handled = true; scroller.ScrollToVerticalOffset(scroller.VerticalOffset - e.Delta / 3.0); } };
        rows.Children.Add(view);
    }

    private void SearchField()
    {
        search.Foreground = search.CaretBrush = Theme.Label;
        (search.Parent as DockPanel)?.Children.Remove(search);
        var row = new DockPanel();
        var glass = Theme.Icon("\uE721", 11, Theme.Tertiary);
        glass.Margin = new(0, 0, 7, 0);
        DockPanel.SetDock(glass, Dock.Left);
        row.Children.Add(glass);
        row.Children.Add(search);
        rows.Children.Add(new Border { Child = row, Height = 26, CornerRadius = new(5), Background = Theme.Hover, Margin = new(14, 2, 14, 4), Padding = new(8, 0, 8, 0) });
    }

    private void Note(string text, Brush brush) => rows.Children.Add(Words(text, brush));
    private static TextBlock Words(string text, Brush brush) { var words = Theme.Text(text, 12, brush, wrap: true); words.Margin = new(14, 2, 14, 6); return words; }
    private void Line() => rows.Children.Add(Theme.Divider(new(14, 5, 14, 5)));
}
