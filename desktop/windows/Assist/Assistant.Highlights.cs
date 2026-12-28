using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Interop;
using System.Windows.Threading;
using Lasso.Windows.Core;
using Lasso.Windows.Ui;

namespace Lasso.Windows.Assist;

// Linked phrases and AI text in the document being typed in: where they stand, and what a click on one does.
internal sealed partial class Assistant
{
    private static readonly TimeSpan MovingText = TimeSpan.FromSeconds(0.35), LinkGrace = TimeSpan.FromSeconds(2), CopyLife = TimeSpan.FromHours(6);
    private readonly ReferenceStore references = new(Path.Combine(HostPaths.Root, "references.json"));
    private readonly DispatcherTimer highlightTimer = new() { Interval = TimeSpan.FromSeconds(1.5) };
    private readonly DispatcherTimer settleTimer = new();
    private readonly DispatcherTimer hoverTimer = new() { Interval = TimeSpan.FromSeconds(0.22) };
    private readonly MouseWatch mouse = new();
    private readonly HighlightLayer highlights = new();
    private readonly ReferenceMenu menu = new();
    private readonly ProvenanceCard provenance = new();
    private readonly Dictionary<string, DateTime> linkMissingSince = [];
    private readonly List<(Reference Reference, DateTime At)> recentlyGone = [];
    private AiMarks marks = null!;
    private SourceInspector inspector = null!;
    private HwndSource? clipboardWatch;
    private bool scanning, scanAgain;
    private DateTime quietUntil;
    private (string Text, List<CarriedLinks.Carried> Links, AiSource? Ai, uint Sequence, DateTime At)? copied;
    private DateTime cutAt;

    [DllImport("user32.dll")] private static extern bool AddClipboardFormatListener(IntPtr window);
    [DllImport("user32.dll")] private static extern bool RemoveClipboardFormatListener(IntPtr window);
    [DllImport("user32.dll")] private static extern uint GetClipboardSequenceNumber();

    private void BuildHighlights()
    {
        marks = new(api);
        inspector = new(api);
        marks.Changed += ScanSoon;
        highlightTimer.Tick += (_, _) => _ = Scan();
        settleTimer.Tick += (_, _) => { settleTimer.Stop(); _ = Scan(); };
        hoverTimer.Tick += (_, _) => { hoverTimer.Stop(); if (highlights.MarkAt(MouseWatch.Cursor) is { } mark && highlights.PhraseAt(MouseWatch.Cursor) == null && !menu.IsVisible) provenance.Show(mark, highlights.LinksInside(mark)); };
        mouse.Moved += PointerMoved;
        mouse.Scrolled += TextMoved;
        mouse.Pressed += PointerPressed;
        menu.Inspect += (phrase, line) => { Dismiss(); inspector.Show(phrase.Reference, line); UpdateMouseWatch(); Publish(); };
        menu.Change += (phrase, source) => _ = ChangeSource(phrase.Reference, source);
        inspector.Unlinked += reference => { RemoveReference(reference.Id); };
        inspector.Opened += (reference, file, at) => OpenInspected(reference, file, at);
        inspector.Shared += ShareInspected;
        inspector.Closed += () => { composer.Dismiss(); Publish(); };
        HostSettings.Changed += ScanSoon;
        clipboardWatch = new(new HwndSourceParameters("Lasso clipboard") { ParentWindow = new IntPtr(-3), WindowStyle = 0 });
        AddClipboardFormatListener(clipboardWatch.Handle);
        clipboardWatch.AddHook((IntPtr _, int message, IntPtr _, IntPtr _, ref bool _) => { if (message == 0x31D && enabled) dispatcher.BeginInvoke(() => _ = ClipboardChanged()); return IntPtr.Zero; });
    }

    private void DisposeHighlights()
    {
        HostSettings.Changed -= ScanSoon;
        settleTimer.Stop();
        hoverTimer.Stop();
        if (clipboardWatch == null) return;
        RemoveClipboardFormatListener(clipboardWatch.Handle);
        clipboardWatch.Dispose();
    }

    private void UpdateMouseWatch() => mouse.Active = enabled && (IsListening || highlights.IsVisible || menu.IsVisible || scopePill.IsVisible || inspector.IsVisible);

    // MARK: Finding them

    private void ScanSoon() { if (!enabled || settleTimer.IsEnabled) return; settleTimer.Interval = TimeSpan.FromMilliseconds(Math.Max(60, (quietUntil - DateTime.UtcNow).TotalMilliseconds + 20)); settleTimer.Start(); }

    private async Task Scan()
    {
        var window = AssistNative.GetForegroundWindow();
        if (AssistNative.IsOwnWindow(window)) return;
        if (!MayRead(window)) { highlights.Clear(); UpdateMouseWatch(); return; }
        if (scanning) { scanAgain = true; return; }
        if (DateTime.UtcNow < quietUntil) { ScanSoon(); return; }
        scanning = true;
        try
        {
            var app = AppOf(window)!;
            var document = DocumentIdentity.Of(AssistNative.WindowTitle(window));
            var linked = references.In(app, document);
            var path = HostSettings.Current.MarksAiText ? await DocumentPath.FindAsync(window) : null;
            var wanted = marks.Phrases(app, document, path);
            wanted.AddRange(linked.Select(reference => ("ref:" + reference.Id, reference.Anchor)));
            var scan = wanted.Count == 0 ? null : await reader.LocateAsync(wanted);
            if (disposed || !enabled || DateTime.UtcNow < quietUntil) return;
            if (scan == null || scan.Foreground != AssistNative.GetForegroundWindow()) { highlights.Clear(); return; }
            foreach (var reference in linked)
            {
                if (!scan.Missing.Contains("ref:" + reference.Id)) { linkMissingSince.Remove(reference.Id); continue; }
                if (!linkMissingSince.TryGetValue(reference.Id, out var since)) linkMissingSince[reference.Id] = since = DateTime.UtcNow;
                if (DateTime.UtcNow - since < LinkGrace) continue;
                // Cut words may be pasted elsewhere, and take their link along.
                recentlyGone.RemoveAll(entry => DateTime.UtcNow - entry.At > TimeSpan.FromSeconds(15));
                recentlyGone.Add((reference, since));
                RemoveReference(reference.Id);
                linkMissingSince.Remove(reference.Id);
            }
            var phrases = scan.Found.Where(part => part.Id.StartsWith("ref:", StringComparison.Ordinal)).Select(part => references.Find(part.Id[4..]) is { } reference ? new LinkedPhrase(reference, part.Range, part.Bounds) : null).OfType<LinkedPhrase>().ToArray();
            highlights.Show(phrases, marks.Found(scan));
            if (menu.IsVisible && !phrases.Any(phrase => phrase.Reference.Id == menu.ShownId)) menu.Dismiss();
        }
        finally
        {
            scanning = false;
            UpdateMouseWatch();
            if (scanAgain) { scanAgain = false; ScanSoon(); }
        }
    }

    /// <summary>The text is being typed in or scrolled, so the marks step aside until it is still.</summary>
    private void TextMoved()
    {
        quietUntil = DateTime.UtcNow + MovingText;
        hoverTimer.Stop();
        CloseMenus();
        highlights.Clear();
        ScanSoon();
    }

    // MARK: The pointer

    private bool OverLasso(Point point) => menu.Contains(point) || scopePill.Contains(point) || card.IsMouseOver || inspector.IsVisible && inspector.Bounds.Contains(point) || composer.IsMouseOver || passages.IsMouseOver || sheets.IsMouseOver;

    private void PointerMoved(Point point)
    {
        if (!highlights.IsVisible || OverLasso(point)) return;
        var phrase = highlights.PhraseAt(point);
        var mark = phrase == null ? highlights.MarkAt(point) : null;
        if (!highlights.Hover(phrase?.Reference.Id ?? mark?.Id)) return;
        hoverTimer.Stop();
        if (mark == null || menu.IsVisible) provenance.Dismiss();
        else if (provenance.IsVisible) provenance.Show(mark, highlights.LinksInside(mark));
        else hoverTimer.Start();
    }

    private void PointerPressed(Point point)
    {
        lastClickedAt = DateTime.UtcNow;
        provenance.Dismiss();
        if (OverLasso(point)) return;
        var phrase = highlights.IsVisible ? highlights.PhraseAt(point) : null;
        var same = phrase != null && menu.ShownId == phrase.Reference.Id;
        menu.Dismiss();
        if (phrase != null && !same)
        {
            Dismiss();
            menu.Open(phrase, phrase.Lines.First(line => Rect.Inflate(line, 2, 1).Contains(point)));
        }
        ScanSoon();
        UpdateMouseWatch();
        Publish();
    }

    // MARK: The links themselves

    private string AddReference(AutomationReader.Written written, TextRange local, Suggestion row, string? shareToken, ReferenceAlternative[]? alternatives)
    {
        var anchor = TextAnchor.Make(written.After.Before, local, written.DocumentStart) ?? new(written.After.Before[local.Start..local.End], "", "", written.DocumentStart + local.Start);
        return AddReference(written.After, anchor, row, shareToken, alternatives);
    }

    private string AddReference(AutomationReader.Snapshot field, TextAnchor anchor, Suggestion row, string? shareToken = null, ReferenceAlternative[]? alternatives = null)
    {
        var id = "ref_" + Guid.NewGuid().ToString("N")[..8];
        references.Add(new(id, row.ProjectId, row.ObjectId!, row.VersionId, row.SnapshotId, AppOf(field.Foreground) ?? "", DocumentIdentity.Of(AssistNative.WindowTitle(field.Foreground)), anchor,
            row.Label, row.Detail, row.Path, row.Location, DateTimeOffset.Now) { VideoTime = row.VideoTime, ShareToken = shareToken, Alternatives = alternatives });
        quietUntil = DateTime.UtcNow;
        ScanSoon();
        return id;
    }

    private void RemoveReference(string id) { references.Remove(id); if (highlights.Phrases.Any(phrase => phrase.Reference.Id == id)) highlights.Show(highlights.Phrases.Where(phrase => phrase.Reference.Id != id).ToArray(), highlights.Marks); ScanSoon(); }

    private async Task ChangeSource(Reference reference, ReferenceAlternative source)
    {
        var current = reference.CurrentAlternative();
        var before = current < 0 ? null : reference.Alternatives![current];
        BorrowedClipboard? clipboard = null;
        inserting = true;
        Publish();
        (string Document, TextRange Range)? written = null;
        var wrote = false;
        try
        {
            MarkOwnWrite();
            written = await reader.SwapAsync(reference.Anchor, (shown, ahead) => ReferenceSwap.Words(source, before, shown, ahead), words =>
            {
                wrote = true;
                // The clipboard belongs to the UI thread, which is free while the reader works.
                clipboard = dispatcher.Invoke(() => Borrow(words));
                return Paste(clipboard, AssistNative.GetForegroundWindow());
            });
            MarkOwnWrite();
        }
        catch (Exception error) when (error is ExternalException or InvalidOperationException) { }
        inserting = false;
        feedbackDismissed = false;
        if (written is { } done && references.Find(reference.Id) is { } still && TextAnchor.Make(done.Document, done.Range) is { } anchor)
        {
            references.Update(still.ChangedTo(source, anchor));
            // Undo would write over the new source's words with what the old one replaced.
            if (undoable?.ReferenceId == reference.Id) undoable = null;
            if (source.UsageObjectId != null) _ = Quietly(api.PostAsync($"api/projects/{LassoApi.Escape(source.ProjectId)}/recommendation-usage", new { objectId = source.UsageObjectId, path = source.Path, kind = "accept" }));
            quietUntil = DateTime.UtcNow;
        }
        else
        {
            context = await reader.CaptureAsync() ?? context;
            if (context != null) caret = context.CaretBounds;
            if (wrote) Flash("Lasso couldn’t change the words here.", "Their source stays as it was."); else Flash("The words couldn’t be found here.", "Nothing was changed.");
        }
        Publish();
        ScanSoon();
        if (clipboard != null) await clipboard.RestoreAsync();
    }

    // MARK: The inspector

    private void OpenInspected(Reference reference, string? file, OpenTarget? at)
    {
        // The page names the file; it must be the one this phrase is linked to.
        if (file != null && Path.IsPathFullyQualified(file) && SourceIdentity.Normal(file).EndsWith("/" + SourceIdentity.Normal(reference.Path).TrimStart('/'), StringComparison.OrdinalIgnoreCase) && SourceOpener.Open(file, at)) return;
        _ = OpenSource(reference.ProjectId, reference.Path, at);
    }

    private void ShareInspected(Reference reference)
    {
        var row = new Suggestion { InsertText = reference.Anchor.Text, Label = reference.Label, Detail = reference.ValueText, Path = reference.Path, Location = reference.Location, ObjectId = reference.ObjectId,
            VersionId = reference.VersionId, SnapshotId = reference.SnapshotId, ProjectId = reference.ProjectId };
        var cited = CitingSentence.Around(reference.Anchor.Text, reference.Anchor.PrefixContext, reference.Anchor.SuffixContext);
        composer.OpenCopy(row, inspector.Bounds, share => CopyLink(row, share, cited), Publish);
        Publish();
    }

    /// <summary>Makes a link and puts it on the clipboard. One that could not be put there is taken back.</summary>
    internal async Task CopyLink(Suggestion row, ShareRequest share, string cited)
    {
        var (token, url) = await CreateShare(row, share, cited);
        try { Clipboard.SetDataObject(new DataObject(DataFormats.UnicodeText, url), true); }
        catch (ExternalException) { RevokeShare(token); throw new ApiException(0, "The link couldn’t be copied. Another app is using the clipboard."); }
    }

    // MARK: Copy and paste, which carry links and an AI's words along

    /// <summary>Follows Ctrl+C, X and V as they pass to the app.</summary>
    private void HeardClipboardKey(KeyPress press)
    {
        if (press.Modifiers != KeyModifiers.Control) return;
        if (press.Key == 'X') cutAt = DateTime.UtcNow;
        if (press.Key == 'V') _ = Pasted();
    }

    private async Task ClipboardChanged()
    {
        var sequence = GetClipboardSequenceNumber();
        if (inserting || DateTime.UtcNow < ownWriteUntil.AddSeconds(1.5)) return;
        copied = null;
        var window = AssistNative.GetForegroundWindow();
        if (AssistNative.IsOwnWindow(window) || AssistNative.ProgramPath(window) is not { } program) return;
        string text;
        try
        {
            var data = Clipboard.GetDataObject();
            // Password managers mark what they copy, and it is left alone.
            if (data == null || data.GetDataPresent("ExcludeClipboardContentFromMonitorProcessing") || data.GetDataPresent("Clipboard Viewer Ignore")) return;
            text = data.GetData(DataFormats.UnicodeText) as string ?? "";
        }
        catch (Exception error) when (error is ExternalException or OutOfMemoryException) { return; }
        if (text.Length is 0 or > 200_000) return;
        var app = Path.GetFileName(program).ToLowerInvariant();
        AiSource? source = null;
        if (HostSettings.Current.RemembersAiCopies && text.Trim().Length >= 12)
            source = AiSource.OfApp(app) ?? (AiSource.IsBrowser(app) && await reader.PageAddressAsync() is { } address ? AiSource.OfPage(address, app) : null);
        var links = new List<CarriedLinks.Carried>();
        if (MayRead(window))
        {
            var document = DocumentIdentity.Of(AssistNative.WindowTitle(window));
            var standing = references.In(app, document);
            var cut = DateTime.UtcNow - cutAt < TimeSpan.FromSeconds(2);
            var gone = recentlyGone.Where(entry => entry.Reference.App == app && entry.Reference.DocumentContext == document && DateTime.UtcNow - entry.At < TimeSpan.FromSeconds(3)).Select(entry => entry.Reference);
            if (standing.Length > 0 && await reader.SelectionAsync() is { } seen) links = CarriedLinks.Of(text, seen.Item1, seen.Item2, cut ? [] : standing, cut ? standing.Where(reference => TextAnchorResolver.Resolve(reference.Anchor, seen.Item1).Failure == AnchorFailure.TextMissing).Concat(gone) : []);
        }
        if (GetClipboardSequenceNumber() == sequence && (source != null || links.Count > 0)) copied = (text, links, source, sequence, DateTime.UtcNow);
    }

    private async Task Pasted()
    {
        if (copied is not { } held || held.Sequence != GetClipboardSequenceNumber() || DateTime.UtcNow - held.At > CopyLife) return;
        var window = AssistNative.GetForegroundWindow();
        if (!MayRead(window) || AppOf(window) is not { } app || held.Ai?.App == app) return;
        foreach (var wait in new[] { 350, 650 })
        {
            await Task.Delay(wait);
            if (disposed || await reader.CapturePasteAsync(held.Text.Length) is not { } read || read.Item1.Foreground != window || Snippet.Pasted(held.Text, read.Item1.Before) is not { } range) continue;
            var (field, start) = (read.Item1.Before, read.Item2);
            if (held.Ai is { } source) marks.RecordWritten("paste", source.Agent, source.AgentId, source.Tool, null, held.Text, TextAnchor.Make(field, range, start), app, DocumentIdentity.Of(AssistNative.WindowTitle(window)));
            var known = references.In(app, DocumentIdentity.Of(AssistNative.WindowTitle(window)));
            foreach (var link in CarriedLinks.Placed(held.Links, held.Text, range, field))
            {
                if (TextAnchor.Make(field, link.Range, start) is not { } anchor || known.Any(entry => entry.ObjectId == link.Reference.ObjectId && entry.Anchor == anchor)) continue;
                references.Add(link.Reference with { Id = "ref_" + Guid.NewGuid().ToString("N")[..8], App = app, DocumentContext = DocumentIdentity.Of(AssistNative.WindowTitle(window)), Anchor = anchor, CreatedAt = DateTimeOffset.Now });
            }
            ScanSoon();
            return;
        }
        // The words went somewhere they cannot be read back from, but an AI wrote them all the same.
        if (held.Ai is { } unseen) marks.RecordWritten("paste", unseen.Agent, unseen.AgentId, unseen.Tool, null, held.Text, null, app, DocumentIdentity.Of(AssistNative.WindowTitle(window)));
    }
}
