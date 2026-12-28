using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Shapes;
using Lasso.Windows.Core;
using Lasso.Windows.Ui;
using Path = System.IO.Path;

namespace Lasso.Windows.Assist;

/// <summary>Chooses what a share link shows, and covers or marks up what it shows. Mirrors ShareComposerController and ShareComposerView.</summary>
internal sealed partial class ShareComposer : Popover
{
    private enum CopyState { Idle, Copying, Copied }
    private const double Side = 16;
    private const int MostAreas = 64, MostPageAreas = 512;

    private readonly LassoApi api;
    private readonly ContentControl body = new() { Focusable = false };
    private readonly StackPanel tools = new() { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right, VerticalAlignment = VerticalAlignment.Center };
    private readonly StackPanel modes = new() { Orientation = Orientation.Horizontal, Margin = new(12, 0, 0, 0), VerticalAlignment = VerticalAlignment.Center };
    private readonly StackPanel buttons = new() { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
    private readonly StackPanel sheetTabs = new() { Orientation = Orientation.Horizontal, Margin = new(0, 8, 0, 0) };
    private readonly TextBlock heading = Theme.Text("", 11, weight: FontWeights.SemiBold), subtitle = Theme.Text("", 10.5), message = Theme.Text("", 11, wrap: true), lifetime = Theme.Text("Anyone with the link can view it. Expires in 48 hours.", 10.5);
    private Segments scopeBar = new(12.5);

    private CancellationTokenSource loading = new();
    private Suggestion row = null!;
    private string filename = "", actionTitle = "";
    private Color accent;
    private Func<ShareRequest, Task>? copy;
    private Action<ShareRequest>? confirmed;
    private Action? cancelled;
    private Action? closed;

    private ShareScope scope;
    private bool localOnly, previewLoading, documentLoading, nearby, hasCitedPart;
    private string host = "mylasso.ca";
    private CopyState state;
    private string? notice;
    private DocumentPreview? preview, shared, sharedNearby;
    private ModelPreview? citedPart;
    private ShareDocument? document;
    private BitmapSource? picture;
    private string? pictureProblem;

    internal event Action? Closed2;

    internal ShareComposer(LassoApi api) : base(12) => this.api = api;

    private ShareSourceKind Kind => ShareScopes.KindOf(filename);
    private bool IsPdf => Path.GetExtension(filename).Equals(".pdf", StringComparison.OrdinalIgnoreCase) || document?.Kind == "pdf";
    // Offered until the source says otherwise, so the choice does not appear late.
    private ShareScope[] Scopes => ShareScopes.Offered(filename, previewLoading || hasCitedPart);

    /// <summary>Opens over the text being typed. The link is made once this has closed.</summary>
    internal void Open(Suggestion row, Rect caret, string actionTitle, Action<ShareRequest> confirmed, Action cancelled, ShareScope? starts = null) => Begin(row, caret, actionTitle, null, confirmed, cancelled, null, starts);

    /// <summary>Opens from a linked phrase's source. It stays while the link is made, and says when it is copied.</summary>
    internal void OpenCopy(Suggestion row, Rect near, Func<ShareRequest, Task> copy, Action closed) => Begin(row, near, "Copy link", copy, null, null, closed);

    private void Begin(Suggestion source, Rect at, string title, Func<ShareRequest, Task>? copyLink, Action<ShareRequest>? confirm, Action? cancel, Action? done, ShareScope? starts = null)
    {
        loading.Cancel();
        loading = new();
        (row, actionTitle, copy, confirmed, cancelled, closed) = (source, title, copyLink, confirm, cancel, done);
        filename = Path.GetFileName(source.Path.Replace('\\', '/')) is { Length: > 0 } name ? name : "Indexed source";
        accent = HostSettings.Current.ColorOf(source.ProjectId).Wpf();
        scope = starts ?? ShareScopes.Default(filename);
        (localOnly, previewLoading, documentLoading, nearby, hasCitedPart, state, notice) = (true, true, true, false, false, CopyState.Idle, null);
        (preview, shared, sharedNearby, citedPart, document, picture, pictureProblem) = (null, null, null, null, null, null, null);
        ResetEdits();
        var size = new Size(760, Kind == ShareSourceKind.Drawing ? 700 : 660);
        Present(Layout(size), at, size);
        Refresh(rebuild: true);
        var token = loading.Token;
        _ = LoadStatus(token);
        _ = LoadPreview(token);
        _ = LoadDocument(token);
        if (Kind == ShareSourceKind.Image) _ = LoadPicture(token);
    }

    private string Address(string end, string extra = "") => $"api/dependency-objects/{LassoApi.Escape(row.ObjectId)}/{end}?" + (row.VersionId == null ? "" : $"version={LassoApi.Escape(row.VersionId)}&") + (row.SnapshotId == null ? "" : $"snapshot={LassoApi.Escape(row.SnapshotId)}&") + extra;

    private async Task LoadStatus(CancellationToken token)
    {
        try
        {
            var status = await api.GetAsync("api/sharing/status", token);
            if (token.IsCancellationRequested) return;
            localOnly = status.Bool("localOnly") ?? true;
            host = Uri.TryCreate(status.Str("baseUrl"), UriKind.Absolute, out var address) ? address.Host : "mylasso.ca";
            Refresh();
        }
        catch (Exception error) when (LassoApi.IsExpected(error)) { }
    }

    private async Task LoadPreview(CancellationToken token)
    {
        JsonElement root = default;
        try { root = await api.GetAsync(Address("preview", "shared=1"), token); } catch (Exception error) when (LassoApi.IsExpected(error)) { }
        if (token.IsCancellationRequested) return;
        DocumentPreview? Excerpt(string key) => root.Get(key).IsObject() ? DocumentPreview.Parse(JsonSerializer.SerializeToElement(new { source = root.Get("source"), preview = root.Get(key) })) : null;
        if (root.IsObject()) (preview, shared, sharedNearby, citedPart) = (DocumentPreview.Parse(root), Excerpt("sharedExcerpt"), Excerpt("nearbyExcerpt"), ModelPreview.Parse(root.Get("citedPart")));
        previewLoading = false;
        hasCitedPart = Kind == ShareSourceKind.Presentation ? preview?.SlideNumber != null : citedPart != null;
        if (!Scopes.Contains(scope)) scope = Scopes[0];
        Refresh(rebuild: true);
    }

    private async Task LoadDocument(CancellationToken token)
    {
        ShareDocument? loaded = null;
        try { loaded = ShareDocument.Parse(await api.GetAsync(Address("document"), token)); } catch (Exception error) when (LassoApi.IsExpected(error)) { }
        if (token.IsCancellationRequested) return;
        (document, documentLoading) = (loaded, false);
        Refresh(rebuild: true);
    }

    private async Task LoadPicture(CancellationToken token)
    {
        try
        {
            var bytes = await api.BytesAsync(Address("source"), token);
            if (token.IsCancellationRequested) return;
            picture = PreviewPane.Bitmap(bytes);
        }
        catch (Exception error) when (LassoApi.IsExpected(error) || error is NotSupportedException or System.IO.FileFormatException or ArgumentException) { pictureProblem = "Picture preview unavailable"; }
        if (!token.IsCancellationRequested) Refresh(rebuild: true);
    }

    // MARK: The window

    private UIElement Layout(Size size)
    {
        foreach (var part in new FrameworkElement[] { body, tools, modes, buttons, sheetTabs, heading, subtitle, message, lifetime }) if (part.Parent is Panel old) old.Children.Remove(part);
        var header = new DockPanel { Height = 42, Background = Brushes.Transparent, Cursor = Cursors.SizeAll, Margin = new(18, 0, 8, 0) };
        header.MouseLeftButtonDown += (_, e) => { e.Handled = true; try { DragMove(); } catch (InvalidOperationException) { } };
        var close = Theme.Clickable(Theme.Icon("\uE711", 11, Theme.Secondary), Cancel, "Close (Esc)");
        (close.Width, close.Height) = (30, 30);
        DockPanel.SetDock(close, Dock.Right);
        var title = Theme.Text(filename, 13, weight: FontWeights.SemiBold);
        title.VerticalAlignment = VerticalAlignment.Center;
        header.Children.Add(close);
        header.Children.Add(title);

        scopeBar = new(12.5) { Margin = new(Side, 4, Side, 10) };
        scopeBar.Chosen += index => { if (state != CopyState.Copying) Choose(Scopes[index]); };

        var line = new DockPanel { Height = 28, Margin = new(Side + 2, 0, Side, 5), LastChildFill = false };
        heading.Foreground = Theme.Secondary;
        heading.VerticalAlignment = VerticalAlignment.Center;
        DockPanel.SetDock(heading, Dock.Left);
        DockPanel.SetDock(modes, Dock.Left);
        DockPanel.SetDock(tools, Dock.Right);
        line.Children.Add(heading);
        line.Children.Add(modes);
        line.Children.Add(tools);

        subtitle.Foreground = Theme.Secondary;
        subtitle.Margin = new(0, 2, 0, 9);
        var label = Theme.Text(row.Label.Length > 0 ? row.Label : filename, 12.5, weight: FontWeights.SemiBold);
        var card = new DockPanel { Margin = new(13, 11, 13, 13) };
        DockPanel.SetDock(label, Dock.Top);
        DockPanel.SetDock(subtitle, Dock.Top);
        DockPanel.SetDock(sheetTabs, Dock.Bottom);
        foreach (UIElement part in new UIElement[] { label, subtitle, sheetTabs, body }) card.Children.Add(part);

        lifetime.Foreground = Theme.Secondary;
        message.MaxHeight = 32;
        var words = new StackPanel { VerticalAlignment = VerticalAlignment.Center, Children = { message, lifetime } };
        var shield = Theme.Icon("\uE72E", 14, Theme.Secondary);
        shield.Margin = new(0, 0, 10, 0);
        var footer = new DockPanel { Height = 68, Margin = new(18, 0, Side, 0) };
        DockPanel.SetDock(shield, Dock.Left);
        DockPanel.SetDock(buttons, Dock.Right);
        foreach (UIElement part in new UIElement[] { shield, buttons, words }) footer.Children.Add(part);

        var layout = new DockPanel { Width = size.Width, Height = size.Height };
        var rule = Theme.Divider();
        foreach (var (part, dock) in new (UIElement, Dock)[] { (header, Dock.Top), (scopeBar, Dock.Top), (line, Dock.Top), (footer, Dock.Bottom), (rule, Dock.Bottom) }) { DockPanel.SetDock(part, dock); layout.Children.Add(part); }
        layout.Children.Add(new Border { Margin = new(Side, 0, Side, 14), CornerRadius = new(8), Background = Theme.Hover, BorderBrush = Theme.Line, BorderThickness = new(1), Child = card });
        return layout;
    }

    private void Choose(ShareScope next)
    {
        if (scope == next) return;
        scope = next;
        FinishGestures();
        ForgetCopy();
        notice = null;
        Refresh(rebuild: true);
    }

    /// <summary>A change after a link was copied needs a new link.</summary>
    private void ForgetCopy() { if (state == CopyState.Copied) state = CopyState.Idle; }

    private static string Count(int count, string one) => $"{count} {one}{(count == 1 ? "" : "s")}";

    private void Refresh(bool rebuild = false)
    {
        if (!IsOpen) return;
        var offered = Scopes;
        scopeBar.Visibility = offered.Length > 1 ? Visibility.Visible : Visibility.Collapsed;
        scopeBar.Set(offered.Select(item => ShareScopes.Title(item, filename)).ToArray(), Array.IndexOf(offered, scope));
        var deck = Kind == ShareSourceKind.Presentation;
        heading.Text = scope switch
        {
            ShareScope.Indexed => "Recipient preview", ShareScope.Marked => deck ? "Slides to mark up" : "Pages to mark up",
            _ => Kind switch { ShareSourceKind.Video => "Video", ShareSourceKind.Image => "Picture", _ => "Complete document" },
        };
        subtitle.Text = scope switch
        {
            ShareScope.Marked => "Draw with the pen, marker or highlighter. The eraser takes a mark away.",
            ShareScope.Redacted => Kind == ShareSourceKind.Image ? "Drag over the picture to cover an area. Click a mask to remove it."
                : document?.Model != null || IsPdf ? "Drag over text or mark an area. Click a mask to remove it." : "Drag across cells or sections to blur or redact.",
            ShareScope.Indexed => citedPart?.SelectedLabel ?? (preview?.Location is { Length: > 0 } location ? location : filename),
            _ => preview?.Video is { } video ? $"Opens at {PassageDocument.Clock(video.Start)} for the recipient" : $"Complete {filename}",
        };
        BuildTools();
        if (rebuild) BuildBody();

        var detail = scope switch
        {
            ShareScope.Document => "Recipients can download the pinned original.",
            ShareScope.Indexed => Kind switch { ShareSourceKind.Cad => "Only the cited part is published, not the model file.", ShareSourceKind.Presentation => "Only a picture of this slide is published.", _ => "Only indexed context is published." },
            ShareScope.Redacted => Masks.Count == 0 ? "Select at least one area to redact." : $"{Count(Masks.Count, "area")} removed from the shared view.",
            _ => markup.Marks.Count == 0 ? "Draw on the pages to mark them up." : $"A copy with {Count(markup.Marks.Count, "mark")} is shared, not the original.",
        };
        var warning = notice == null ? KeyWarning.For(document, scope, Masks.Values) : null;
        message.Text = notice ?? warning ?? (localOnly ? "Only on this PC. Email recipients need hosted sharing." : $"Uploads to {host}. {detail}");
        message.Foreground = notice != null ? Theme.Critical : warning != null ? Theme.Warning : Theme.Secondary;

        buttons.Children.Clear();
        buttons.Children.Add(Theme.Pill(state == CopyState.Copied ? "Done" : "Cancel", Cancel));
        var action = Theme.Pill(state == CopyState.Copied ? "Link copied" : state == CopyState.Copying ? "Copying…" : actionTitle + "  ⏎", Confirm, prominent: true, glyph: state == CopyState.Copied ? "\uE73E" : null);
        action.Margin = new(8, 0, 0, 0);
        action.IsEnabled = CanSubmit;
        buttons.Children.Add(action);
    }

    private bool CanSubmit => state != CopyState.Copying && scope switch { ShareScope.Redacted => Masks.Count > 0, ShareScope.Marked => markup.Marks.Count > 0, _ => true };

    private void BuildTools()
    {
        tools.Children.Clear();
        modes.Children.Clear();
        if (scope == ShareScope.Redacted)
        {
            var effects = new Segments(11);
            effects.Set(["Blur", "Redact"], blank ? 1 : 0);
            effects.Chosen += index => { blank = index == 1; BuildTools(); };
            tools.Children.Add(effects);
            if (!IsPdf) return;
            var selecting = new Segments(11);
            selecting.Set(["Select text", "Mark area"], marksAreas ? 1 : 0);
            selecting.Chosen += index => { marksAreas = index == 1; FinishGestures(); BuildTools(); };
            modes.Children.Add(selecting);
        }
        else if (scope == ShareScope.Marked)
        {
            MarkTool?[] hands = [MarkTool.Pen, MarkTool.Marker, MarkTool.Highlighter, null];
            var hand = new Segments(11);
            hand.Set(["Pen", "Marker", "Highlighter", "Eraser"], Array.IndexOf(hands, markup.Hand));
            hand.Chosen += index => { markup.Hand = hands[index]; BuildTools(); };
            modes.Children.Add(hand);
            foreach (var (name, hex) in MarkupSession.Colors)
            {
                var color = (Color)ColorConverter.ConvertFromString(hex);
                var dot = new Ellipse { Width = 14, Height = 14, Fill = Theme.Tint(color, markup.Hand == null ? 0.35 : 1), Stroke = Theme.Tertiary, StrokeThickness = 0.75 };
                var chosen = markup.Color == hex;
                var swatch = Theme.Clickable(new Border { Child = dot, Width = 20, Height = 20, CornerRadius = new(10), BorderThickness = new(1.5), BorderBrush = chosen ? Theme.Secondary : Brushes.Transparent }, () => { markup.Choose(hex); BuildTools(); }, name);
                swatch.CornerRadius = new(10);
                swatch.Margin = new(4, 0, 0, 0);
                System.Windows.Automation.AutomationProperties.SetItemStatus(swatch, chosen ? "Selected" : "");
                tools.Children.Add(swatch);
            }
        }
        else if (scope == ShareScope.Indexed && sharedNearby != null)
        {
            var label = Theme.Text("Nearby rows", 11, Theme.Secondary);
            label.VerticalAlignment = VerticalAlignment.Center;
            label.Margin = new(0, 0, 8, 0);
            var knob = Theme.Switch(nearby, on => { nearby = on; ForgetCopy(); Refresh(rebuild: true); }, name: "Nearby rows");
            knob.Focusable = false;
            tools.Children.Add(label);
            tools.Children.Add(knob);
        }
        else tools.Children.Add(new Border { Background = Theme.Hover, CornerRadius = new(10), Padding = new(10, 3, 10, 4), Child = Theme.Text(scope == ShareScope.Document ? "Original available" : "Original protected", 10, Theme.Secondary, FontWeights.Medium) });
    }

    // MARK: Keys and buttons

    internal void MoveScope(int delta)
    {
        if (!IsOpen || state == CopyState.Copying) return;
        var offered = Scopes;
        Choose(offered[((Array.IndexOf(offered, scope) + delta) % offered.Length + offered.Length) % offered.Length]);
    }

    internal async void Confirm()
    {
        if (!IsOpen || state != CopyState.Idle) return;
        FinishGestures();
        if (scope == ShareScope.Redacted && Masks.Count == 0 || scope == ShareScope.Marked && markup.Marks.Count == 0)
        {
            notice = scope == ShareScope.Redacted ? "Select an area before creating the link." : "Draw on the document before creating the link.";
            Refresh();
            return;
        }
        var request = new ShareRequest(scope switch { ShareScope.Document => "DOCUMENT", ShareScope.Indexed => "INDEXED", ShareScope.Redacted => "REDACTED", _ => "MARKED" },
            scope == ShareScope.Redacted ? Masks.Values.Select(mask => mask.Payload).ToArray() : [], scope == ShareScope.Marked ? markup.Marks.Select(mark => mark.Payload).ToArray() : null,
            NearbyRows: scope == ShareScope.Indexed && nearby && sharedNearby != null) { Blocks = scope == ShareScope.Redacted ? Masks.Values.Where(mask => mask.Kind == "BLOCK").Select(mask => mask.Block).ToHashSet() : [] };
        if (copy is not { } make)
        {
            var insert = confirmed;
            Dismiss();
            insert?.Invoke(request);
            return;
        }
        (state, notice) = (CopyState.Copying, null);
        Refresh();
        var token = loading.Token;
        try
        {
            await make(request);
            if (token.IsCancellationRequested) return;
            state = CopyState.Copied;
        }
        catch (Exception error) when (LassoApi.IsExpected(error))
        {
            if (token.IsCancellationRequested) return;
            (state, notice) = (CopyState.Idle, error is ApiException ? error.Message : "Could not copy the link. Please try again.");
        }
        Refresh();
    }

    /// <summary>Goes back to what opened this.</summary>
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
        loading.Cancel();
        FinishGestures();
        ClearPages();
        pane?.Clear();
        body.Content = null;
        var done = closed;
        (copy, confirmed, cancelled, closed) = (null, null, null, null);
        base.Dismiss();
        done?.Invoke();
        Closed2?.Invoke();
    }
}
