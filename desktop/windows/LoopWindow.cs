using System;
using System.Collections.Generic;
using System.Linq;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using Lasso.Windows.Assist;
using Lasso.Windows.Core;
using Lasso.Windows.Ui;

namespace Lasso.Windows;

/// <summary>A page of The Loop, drawn again when the library or the filters change.</summary>
internal abstract class LoopPage : Grid
{
    internal abstract void Refresh();
    /// <summary>Answers a key the window was sent, or leaves it.</summary>
    internal virtual bool Press(Key key, ModifierKeys modifiers) => false;
    internal virtual void Leave() { }
}

/// <summary>The Loop: the whole library in one dark window. Mirrors LoopWindowController and LoopRootView.</summary>
internal sealed class LoopWindow : Window
{
    private const double LeastSidebar = 240, MostSidebar = 420, LeastTerminal = 340, MostTerminal = 960;
    private readonly LassoHost host;
    private readonly LoopStore store;
    private readonly LoopNotices notices;
    private readonly LoopSidebar sidebar;
    private readonly LoopDrawer drawer;
    private readonly Border title = new() { Height = 46 }, page = new(), cover = new() { Visibility = Visibility.Collapsed };
    private readonly Grid body = new(), root = new();
    private readonly Dictionary<string, LoopPage> pages = [];
    private LoopTerminal? terminal;
    private LoopPage? shown;
    private bool ending;

    internal LoopWindow(LassoHost host, LassoApi api)
    {
        LoopLook.Forced = true;
        this.host = host;
        store = new(api);
        notices = new(store);
        (Title, Width, Height, MinWidth, MinHeight, WindowStartupLocation) = ("The Loop", 1240, 780, 860, 520, WindowStartupLocation.CenterScreen);
        Grouped.Dress(this);
        if (HostSettings.Current.LoopPlace is [var left, var top, var width, var height] && Visible(new(left, top, width, height)))
            (WindowStartupLocation, Left, Top, Width, Height) = (WindowStartupLocation.Manual, left, top, width, height);
        Resources.Add(typeof(System.Windows.Controls.Primitives.ScrollBar), LoopScroll.Style);

        sidebar = new(host, store, notices);
        drawer = new(store);
        DockPanel.SetDock(title, Dock.Top);
        var middle = new Grid { Children = { new DockPanel { Children = { title, page } }, drawer }, ClipToBounds = true };
        body.ColumnDefinitions.Add(new() { Width = GridLength.Auto });
        body.ColumnDefinitions.Add(new() { Width = GridLength.Auto });
        body.ColumnDefinitions.Add(new());
        for (var i = 0; i < 2; i++) body.ColumnDefinitions.Add(new() { Width = GridLength.Auto });
        var side = LoopParts.Edge(() => sidebar.Width, to => HostSettings.Current.LoopSidebarWidth = sidebar.Width = to, LeastSidebar, MostSidebar, false);
        sidebar.Width = Math.Clamp(HostSettings.Current.LoopSidebarWidth, LeastSidebar, MostSidebar);
        foreach (var (part, column) in new (UIElement, int)[] { (sidebar, 0), (side, 1), (middle, 2) }) { Grid.SetColumn(part, column); body.Children.Add(part); }
        sidebar.IsVisibleChanged += (_, _) => side.Visibility = sidebar.Visibility;
        root.Children.Add(body);
        root.Children.Add(cover);
        Content = root;

        store.Changed += Refresh;
        store.SelectionChanged += SelectionMoved;
        store.Failed += message => host.ShowError(message, "Something Didn’t Work");
        store.SearchAsked += Find;
        store.ShareAsked += source => Cover(new LoopShareFlow(store, source, () => Cover(null)));
        PreviewKeyDown += Pressed;
        Activated += (_, _) => LoopLook.Forced = true;
        sidebar.Visibility = HostSettings.Current.LoopSidebarHidden ? Visibility.Collapsed : Visibility.Visible;
        Refresh();
        if (HostSettings.Current.LoopTerminalOpen) ToggleTerminal();
    }

    private static bool Visible(Rect place) => place.Width >= 860 && place.Height >= 520 && new Rect(SystemParameters.VirtualScreenLeft, SystemParameters.VirtualScreenTop, SystemParameters.VirtualScreenWidth, SystemParameters.VirtualScreenHeight) is var screens
        && screens.IntersectsWith(place) && Rect.Intersect(screens, place) is { Width: > 200, Height: > 100 } && place.Top >= screens.Top - 8;

    internal void Reveal(string? section = null)
    {
        LoopLook.Forced = true;
        if (section != null) { store.Go(section); Cover(null); }
        else if (!IsVisible && !HostSettings.Current.LoopToured) Cover(new LoopTour(host, store, () => { HostSettings.Current.LoopToured = true; HostSettings.Current.Save(); Cover(null); }));
        store.Start();
        if (WindowState == WindowState.Minimized) WindowState = WindowState.Normal;
        Show();
        Activate();
    }

    internal void Shut()
    {
        ending = true;
        terminal?.Dispose();
        store.Dispose();
        Close();
    }

    /// <summary>Closing only hides the window, so it opens again at once where it was.</summary>
    protected override void OnClosing(System.ComponentModel.CancelEventArgs e)
    {
        var place = RestoreBounds;
        if (!place.IsEmpty) { HostSettings.Current.LoopPlace = [place.Left, place.Top, place.Width, place.Height]; HostSettings.Current.Save(); }
        if (!ending) { e.Cancel = true; store.Stop(); drawer.Pause(); Hide(); LoopLook.Forced = null; }
        base.OnClosing(e);
    }

    protected override void OnDeactivated(EventArgs e) { base.OnDeactivated(e); LoopLook.Forced = null; }

    /// <summary>Shows something over the whole window, or takes it away.</summary>
    private void Cover(UIElement? over)
    {
        cover.Child = over;
        cover.Visibility = over == null ? Visibility.Collapsed : Visibility.Visible;
        body.IsEnabled = over == null;
        drawer.Covered(over != null);
        if (over is FrameworkElement { Focusable: true } element) element.Loaded += (_, _) => element.Focus();
    }

    // MARK: Pages

    private LoopPage PageFor(string section)
    {
        var key = section.StartsWith(LoopStore.DirectoryPrefix, StringComparison.Ordinal) ? LoopStore.Sources : section;
        if (pages.TryGetValue(key, out var known)) return known;
        return pages[key] = key switch
        {
            LoopStore.Changes => new LoopChangesPage(store),
            LoopStore.Links => new LoopLinksPage(store),
            LoopStore.Review => new LoopProblemsPage(store),
            LoopStore.Reviews => new LoopReviewsPage(store, Cover),
            LoopStore.Network => new LoopNetworkPage(store, host.AddDirectories),
            _ => new LoopSourcesPage(store, host.AddDirectories),
        };
    }

    private void Refresh()
    {
        var before = LoopLook.Forced;
        LoopLook.Forced = true;
        var next = PageFor(store.Section);
        if (next != shown) { shown?.Leave(); shown = next; page.Child = next; }
        next.Refresh();
        ShowTitle();
        SelectionMoved();
        LoopLook.Forced = before;
    }

    private void SelectionMoved()
    {
        var before = LoopLook.Forced;
        LoopLook.Forced = true;
        drawer.Show(store.Section != LoopStore.Reviews);
        LoopLook.Forced = before;
    }

    private void ShowTitle()
    {
        var waiting = store.Inbox.Waiting;
        var directory = store.Overview.Directory(store.DirectoryId);
        var name = store.Section switch { LoopStore.Changes => "Recent Changes", LoopStore.Links => "Links", LoopStore.Review => "Needs Review", LoopStore.Reviews => "Review Changes", LoopStore.Network => "Network", _ => directory?.Name ?? "Sources" };
        var place = LoopParts.Across(8);
        if (directory != null)
        {
            var home = LoopLook.Clickable(LoopLook.Text("Sources", 13, LoopLook.Ink2), () => store.Go(LoopStore.Sources), "Sources");
            home.Padding = new(5, 2, 5, 3);
            place = LoopParts.Across(5, home, LoopLook.Text("›", 13, LoopLook.Ink3), LoopParts.Monogram(directory), LoopLook.Text(name, 13, weight: FontWeights.SemiBold));
        }
        else place = LoopParts.Across(8, LoopLook.Text(name, 13, weight: FontWeights.SemiBold), store.Section == LoopStore.Reviews && waiting > 0 ? LoopParts.Tag($"{LoopFormat.Count(waiting)} open", LoopLook.Sky) : null);
        FrameworkElement Arrow(string glyph, bool enabled, Action go, string help) { var tool = LoopParts.Tool(glyph, go, help, 12); tool.IsEnabled = enabled; tool.Opacity = enabled ? 1 : 0.35; return tool; }
        var right = new List<FrameworkElement>();
        if (store.Section == LoopStore.Reviews) { Border keys = null!; keys = LoopParts.Tool("\uE765", () => LoopMenu.Show(keys, LoopReviewsPage.Keys.Select(key => new LoopMenu.Item(key.Does, () => { }, Keys: key.Keys)).Prepend(new("Keys in Review Changes", Heading: true))), "Keys in Review Changes"); right.Add(keys); }
        right.Add(LoopParts.Tool("\uE756", ToggleTerminal, "Lasso Terminal (Ctrl+`)", on: terminal is { Visibility: Visibility.Visible }));
        right.Add(notices.Bell(15));
        var row = LoopParts.Row([LoopParts.Tool("\uE89F", ToggleSidebar, "Show or hide the sidebar (Ctrl+B)"), Arrow("\uE72B", store.CanGoBack, store.Back, "Back (Ctrl+[)"), Arrow("\uE72A", store.CanGoForward, store.Forward, "Forward (Ctrl+])"), place], null, right, 4);
        row.Margin = new(10, 0, 12, 0);
        title.Child = row;
    }

    private void ToggleSidebar()
    {
        var hidden = sidebar.Visibility == Visibility.Visible;
        sidebar.Visibility = hidden ? Visibility.Collapsed : Visibility.Visible;
        HostSettings.Current.LoopSidebarHidden = hidden;
        HostSettings.Current.Save();
    }

    private void ToggleTerminal()
    {
        LoopLook.Forced = true;
        if (terminal == null)
        {
            terminal = new(ToggleTerminal) { Width = Math.Clamp(HostSettings.Current.LoopTerminalWidth, LeastTerminal, MostTerminal) };
            var edge = LoopParts.Edge(() => terminal.Width, to => HostSettings.Current.LoopTerminalWidth = terminal.Width = to, LeastTerminal, MostTerminal, true);
            var pane = terminal;
            pane.IsVisibleChanged += (_, _) => edge.Visibility = pane.Visibility;
            Grid.SetColumn(edge, 3);
            Grid.SetColumn(terminal, 4);
            body.Children.Add(edge);
            body.Children.Add(terminal);
        }
        else terminal.Visibility = terminal.Visibility == Visibility.Visible ? Visibility.Collapsed : Visibility.Visible;
        HostSettings.Current.LoopTerminalOpen = terminal.Visibility == Visibility.Visible;
        HostSettings.Current.Save();
        if (terminal.Visibility == Visibility.Visible) terminal.Begin();
        ShowTitle();
    }

    private void Find()
    {
        if (shown is LoopSourcesPage sources && store.ShowsSources) { sources.OpenSearch(); return; }
        if (sidebar.Visibility != Visibility.Visible) ToggleSidebar();
        sidebar.FocusSearch();
    }

    // MARK: Keys

    private void Pressed(object sender, KeyEventArgs e)
    {
        var modifiers = Keyboard.Modifiers;
        var key = e.Key == Key.System ? e.SystemKey : e.Key;
        var typing = Keyboard.FocusedElement is TextBox || terminal?.IsKeyboardFocusWithin == true;
        if (modifiers == ModifierKeys.Control && key == Key.Oem3) { e.Handled = true; ToggleTerminal(); return; }
        if (terminal?.IsKeyboardFocusWithin == true || cover.Visibility == Visibility.Visible) return;
        var control = modifiers == ModifierKeys.Control;
        if (control && key is >= Key.D1 and <= Key.D6) store.Go(LoopStore.Sections[key - Key.D1]);
        else if (control && key == Key.B) ToggleSidebar();
        else if (control && key == Key.OemOpenBrackets && store.Section == LoopStore.Network && store.CanGoBackInNetwork) store.NetworkBack();
        else if (control && key == Key.OemOpenBrackets || modifiers == ModifierKeys.Alt && key == Key.Left) { if (store.CanGoBack) store.Back(); }
        else if (control && key == Key.OemCloseBrackets || modifiers == ModifierKeys.Alt && key == Key.Right) { if (store.CanGoForward) store.Forward(); }
        else if (control && key == Key.F) { if (drawer.IsKeyboardFocusWithin && drawer.Find()) { } else Find(); }
        else if (control && key == Key.OemComma) host.OpenSettings();
        else if (control && key == Key.W) Close();
        else if (key == Key.F5 || control && key == Key.R) store.Reload();
        else if (control && key == Key.E && store.Overview.Source(store.Selected) is { } edited && store.FileOf(edited) != null) store.Edit(edited);
        else if (modifiers == (ModifierKeys.Control | ModifierKeys.Alt) && key == Key.L && store.Overview.Source(store.Selected) is { } shared) store.AskShare(shared);
        else if (modifiers == (ModifierKeys.Control | ModifierKeys.Alt) && key == Key.R && store.Overview.Source(store.Selected) is { } found) store.Reveal(found);
        else if (!typing && control && key == Key.Z && store.Section is not (LoopStore.Reviews or LoopStore.Network)) { if (!store.Undo()) return; }
        else if (!typing && (control && key == Key.Y || modifiers == (ModifierKeys.Control | ModifierKeys.Shift) && key == Key.Z)) { if (!store.Redo()) return; }
        else if (typing || shown?.Press(key, modifiers) != true)
        {
            if (key == Key.Escape && modifiers == ModifierKeys.None && drawer.IsOpen && !typing) store.CloseFile();
            else return;
        }
        e.Handled = true;
    }
}

/// <summary>Thin scroll bars that suit a dark window.</summary>
internal static class LoopScroll
{
    private static Style? style;
    internal static Style Style => style ??= Make();

    private static Style Make()
    {
        FrameworkElementFactory Track(bool upright)
        {
            var thumbFace = new FrameworkElementFactory(typeof(Border));
            thumbFace.SetValue(Border.BackgroundProperty, Theme.Solid(0x3DF6F4EC));
            thumbFace.SetValue(Border.CornerRadiusProperty, new CornerRadius(3));
            thumbFace.SetValue(FrameworkElement.MarginProperty, new Thickness(2));
            var track = new FrameworkElementFactory(typeof(LoopTrack), "PART_Track");
            track.SetValue(System.Windows.Controls.Primitives.Track.IsDirectionReversedProperty, upright);
            track.SetValue(LoopTrack.FaceProperty, new ControlTemplate(typeof(System.Windows.Controls.Primitives.Thumb)) { VisualTree = thumbFace });
            var back = new FrameworkElementFactory(typeof(Border));
            back.SetValue(Border.BackgroundProperty, System.Windows.Media.Brushes.Transparent);
            back.AppendChild(track);
            return back;
        }
        var made = new Style(typeof(System.Windows.Controls.Primitives.ScrollBar));
        made.Setters.Add(new Setter(Control.TemplateProperty, new ControlTemplate(typeof(System.Windows.Controls.Primitives.ScrollBar)) { VisualTree = Track(true) }));
        made.Setters.Add(new Setter(FrameworkElement.WidthProperty, 10.0));
        made.Setters.Add(new Setter(FrameworkElement.MinWidthProperty, 10.0));
        var flat = new Trigger { Property = System.Windows.Controls.Primitives.ScrollBar.OrientationProperty, Value = Orientation.Horizontal };
        flat.Setters.Add(new Setter(Control.TemplateProperty, new ControlTemplate(typeof(System.Windows.Controls.Primitives.ScrollBar)) { VisualTree = Track(false) }));
        flat.Setters.Add(new Setter(FrameworkElement.WidthProperty, double.NaN));
        flat.Setters.Add(new Setter(FrameworkElement.HeightProperty, 10.0));
        flat.Setters.Add(new Setter(FrameworkElement.MinHeightProperty, 10.0));
        made.Triggers.Add(flat);
        return made;
    }
}

/// <summary>A scroll bar's track that makes its own thumb, which a template written in code cannot.</summary>
internal sealed class LoopTrack : System.Windows.Controls.Primitives.Track
{
    internal static readonly DependencyProperty FaceProperty = DependencyProperty.Register("Face", typeof(ControlTemplate), typeof(LoopTrack), new((track, e) =>
        ((LoopTrack)track).Thumb = new() { Template = (ControlTemplate)e.NewValue, Focusable = false, OverridesDefaultStyle = true }));
}
