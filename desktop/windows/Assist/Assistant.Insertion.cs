using System;
using System.Collections.Generic;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using Lasso.Windows.Core;

namespace Lasso.Windows.Assist;

/// <summary>What a share link shows, as the composer chose it. The server's own names for each.</summary>
internal sealed record ShareRequest(string Scope, object[] Redactions, object[]? Markup = null, bool NearbyRows = false, string? ExpiresAt = null)
{
    /// <summary>The lines covered in code, so keys left showing can be named.</summary>
    internal IReadOnlyCollection<int> Blocks { get; init; } = [];
}

// Accepting a suggestion: plain text or a share link, checked after it lands, and taken back by undo.
internal sealed partial class Assistant
{
    private Suggestion? pendingShare;
    private int askedRow;
    private IReadOnlyList<Suggestion> offeredRows = [];

    /// <summary>The highlighted row, or the words chosen of it.</summary>
    private Suggestion? Accepted => view.Words is { } words ? view.Current?.Choosing(words) : view.Current;
    private bool ChoosesNoWords() { if (view.Words == null || view.Words.ChosenText != null) return false; System.Media.SystemSounds.Beep.Play(); return true; }

    private void Activate()
    {
        if (view.Popup != CardPopup.Suggestions || ChoosesNoWords() || Accepted is not { } row) { if (view.Words == null) Hide(); return; }
        offeredRows = view.Rows;
        // A passage is picked from its document, where the person chooses the exact words.
        if (row.OpensPassagePicker && view.Words == null && OpenPassagePicker(row)) return;
        var mode = HostSettings.Current.Insertion;
        if (mode == InsertionMode.Plain || !row.IsShareable) { InsertPlain(row); return; }
        if (mode == InsertionMode.Share) { BeginShare(row); return; }
        pendingShare = row;
        askedRow = view.Selected;
        CancelPrediction();
        debounce.Stop();
        generation++;
        ghost.Withdraw();
        Render(view with { Popup = CardPopup.ConfirmShare, Selected = 0 });
    }

    private void ResolveConfirmation()
    {
        var share = view.Selected == 1;
        if (pendingShare is not { } row) { Hide(); return; }
        pendingShare = null;
        view = view with { Popup = CardPopup.Suggestions, Selected = askedRow };
        if (share) BeginShare(row); else InsertPlain(row);
    }

    private void AcceptPlain()
    {
        if (view.Popup == CardPopup.ConfirmShare) { view = view with { Selected = 0 }; ResolveConfirmation(); return; }
        if (ChoosesNoWords()) return;
        if (Accepted is not { } row) { Hide(); return; }
        offeredRows = view.Rows;
        InsertPlain(row);
    }

    private void AcceptShared()
    {
        if (view.Popup == CardPopup.ConfirmShare) { view = view with { Selected = 1 }; ResolveConfirmation(); return; }
        if (view.Popup != CardPopup.Suggestions || ChoosesNoWords() || Accepted is not { } row) return;
        offeredRows = view.Rows;
        if (row.IsShareable) BeginShare(row);
        else Flash(row.ObjectId == null ? "This suggestion has no linkable source." : "Lasso can’t make a share link for this source. Tab inserts it as text.");
    }

    // MARK: Text

    private static CompletionPlan? PlanFor(Suggestion row, string before)
    {
        string text = row.InsertText;
        if (!row.Verbatim && !row.JoinsTyping)
        {
            var start = Math.Clamp(row.Replacement?.Start ?? before.Length, 0, before.Length);
            var word = before.Length;
            while (word > 0 && before[word - 1] is not (' ' or '\n' or '\r')) word--;
            text = InsertionCasing.Match(text, row.Replacement?.ExpectedText ?? before[word..], before[..start]);
        }
        return CompletionTransaction.Plan(before, text, row.Replacement, !row.SentenceContinuation && !row.JoinsTyping || row.StartsMidLine);
    }

    /// <summary>The plan for the field as it is, or, after dictation, for it without the mark a pause put at its end.</summary>
    private static CompletionPlan? FieldPlan(Suggestion row, string before)
    {
        if (PlanFor(row, before) is { } plan) return plan;
        var pause = SpokenAccept.PauseMarkLength(before);
        return pause > 0 && PlanFor(row, before[..^pause]) is { } planned ? SpokenAccept.Plan(planned, before[..^pause], before, pause, before[^pause..]) : null;
    }

    private void InsertPlain(Suggestion row)
    {
        undoable = null;
        if (context is not { } field) { Hide(); return; }
        if (FieldPlan(row, field.Before) is { } plan) _ = Write(row, plan, field);
        else { Flash("Could not insert here.", "Nothing was changed."); }
    }

    /// <summary>Text with line breaks is pasted: typed, Enter would send a message or run a command.</summary>
    private static BorrowedClipboard? Borrow(string text)
    {
        if (!text.Any(TypedAhead.IsNewline) && text.Length <= 2000) return null;
        return BorrowedClipboard.Text(text);
    }

    private static Func<bool>? Paste(BorrowedClipboard? clipboard, IntPtr window) =>
        clipboard == null ? null : () => clipboard.Unchanged && AssistNative.Paste(window);

    /// <summary>Ctrl+Enter is still held when it is acted on, and no key is typed into another app under a held modifier.</summary>
    private static async Task<bool> ModifiersReleased()
    {
        for (var i = 0; AssistNative.AnyModifierDown && i < 75; i++) await Task.Delay(20);
        return !AssistNative.AnyModifierDown;
    }

    private async Task Write(Suggestion row, CompletionPlan plan, AutomationReader.Snapshot field)
    {
        var rows = offeredRows;
        Hide();
        spokenCard = null;
        context = field;
        caret = field.CaretBounds;
        inserting = true;
        Publish();
        BorrowedClipboard? clipboard = null;
        try
        {
            if (!await ModifiersReleased()) return;
            clipboard = Borrow(plan.InsertText);
            MarkOwnWrite();
            var (written, wrote) = await reader.WriteAsync(field, plan, () => enabled && !disposed, Paste(clipboard, field.Foreground));
            MarkOwnWrite();
            inserting = false;
            if (written == null)
            {
                feedbackDismissed = false;
                if (wrote) Flash("The insertion could not be verified.", "No source reference was recorded.");
                return;
            }
            Record(written, plan, row, rows, null);
        }
        catch (Exception error) when (error is ExternalException or InvalidOperationException)
        { inserting = false; Flash("Could not insert here.", "Another app is using the clipboard."); }
        finally
        {
            inserting = false;
            Publish();
            if (clipboard != null) await clipboard.RestoreAsync();
        }
    }

    private void MarkOwnWrite() => ownWriteUntil = DateTime.UtcNow.AddMilliseconds(600);

    /// <summary>Links the words that landed to their source, and keeps what Ctrl+Z needs to take them back.</summary>
    private void Record(AutomationReader.Written written, CompletionPlan plan, Suggestion row, IReadOnlyList<Suggestion> rows, string? shareToken)
    {
        var content = plan.Content;
        var local = new TextRange(written.Verified.SnapshotRange.Start + content.Start, written.Verified.SnapshotRange.Start + content.End);
        context = written.After;
        caret = written.After.CaretBounds;
        undoable = new(written.After.Editor, written.CaretOffset, plan.InsertText, plan.ExpectedPrefix) { ShareToken = shareToken, KeepsText = row.FromPassagePicker };
        RecordUsage(row, "accept");
        tips.Learned(FeatureTip.Typing);
        var text = written.After.Before[local.Start..local.End];
        // The next suggestion offers this source's values, not the same words again.
        if (row.ObjectId != null && row.SnapshotId != null)
            linkedSources.Record(new(row.ProjectId, row.ObjectId, row.SnapshotId, text), written.After.Before, local, written.After.ReachesStart);
        var source = row.ObjectId ?? (row.SentenceContinuation && row.UsageObjectId != "completion-source" ? row.UsageObjectId : null);
        if (source != null)
        {
            var alternatives = ReferenceAlternative.Offered(ReferenceAlternative.From(row), rows.Select(ReferenceAlternative.From).OfType<ReferenceAlternative>(), row.FromPassagePicker);
            var id = AddReference(written, local, row with { ObjectId = source }, shareToken, alternatives);
            undoable = undoable with { ReferenceId = id };
        }
        Publish();
        // What usually follows the words just inserted is offered straight away.
        ScheduleRefresh();
        undoableSince = generation;
    }
    private int undoableSince;

    private void RecordUsage(Suggestion row, string kind)
    {
        if (row.UsageObjectId == null) return;
        _ = Quietly(api.PostAsync($"api/projects/{LassoApi.Escape(row.ProjectId)}/recommendation-usage", new { objectId = row.UsageObjectId, path = row.Path, kind }));
    }

    internal static async Task Quietly(Task work)
    {
        try { await work; } catch (Exception error) when (LassoApi.IsExpected(error)) { HostPaths.Log(error.GetType().Name + " in the background: " + error.Message); }
    }

    // MARK: Share links

    private void BeginShare(Suggestion row)
    {
        if (context is not { } field || row.ObjectId == null) { Flash("Sharing is unavailable right now."); return; }
        generation++;
        debounce.Stop();
        CancelPrediction();
        messageTimer.Stop();
        ghost.Withdraw();
        var back = view with { Popup = CardPopup.Suggestions };
        var start = Math.Clamp(row.Replacement?.Start ?? field.Before.Length, 0, field.Before.Length);
        var cited = CitingSentence.Around(row.InsertText, field.Before[..start], field.After);
        card.Conceal();
        composer.Open(row, caret, "Insert link", confirmed: share => _ = InsertShared(row, share, cited, field), cancelled: () => Restore(back, field));
        Publish();
    }

    /// <summary>Puts the card back as it was before a picker or the composer opened over it.</summary>
    private void Restore(CardState back, AutomationReader.Snapshot field)
    {
        context = field;
        view = back;
        Show(back.Rows, back.Selected);
    }

    /// <summary>Makes a link to a source, as the composer chose what it shows.</summary>
    private Task<(string Token, string Url)> CreateShare(Suggestion row, ShareRequest share, string cited) => MakeShare(api, row.ProjectId, row.ObjectId ?? "", row.VersionId, row.SnapshotId, share, cited);

    internal static async Task<(string Token, string Url)> MakeShare(LassoApi api, string project, string objectId, string? version, string? snapshot, ShareRequest share, string? cited)
    {
        var body = new Dictionary<string, object?> { ["objectId"] = objectId, ["accessScope"] = share.Scope, ["redactions"] = share.Redactions };
        if (cited != null) body["citedIn"] = cited;
        if (version != null) body["versionId"] = version;
        if (snapshot != null) body["snapshotId"] = snapshot;
        if (share.Markup != null) body["markup"] = share.Markup;
        if (share.NearbyRows) body["nearbyRows"] = true;
        if (share.ExpiresAt != null) body["expiresAt"] = share.ExpiresAt;
        // Drawing a marked or redacted copy of a long document takes a while.
        var made = (await api.PostAsync($"api/projects/{LassoApi.Escape(project)}/object-shares", body, default, 180)).Get("share");
        if (made.Str("token") is not { Length: > 0 } token || made.Str("url") is not { } url || !Uri.TryCreate(url, UriKind.Absolute, out var address) || address.Scheme is not ("http" or "https"))
            throw new ApiException(0, "The share link was not made.");
        return (token, url);
    }

    private async Task InsertShared(Suggestion row, ShareRequest share, string cited, AutomationReader.Snapshot field)
    {
        undoable = null;
        var rows = offeredRows;
        Hide();
        context = field;
        caret = field.CaretBounds;
        if (FieldPlan(row, field.Before) is not { } plan) { Flash("Could not insert here.", "Nothing was changed."); return; }
        feedbackDismissed = false;
        Flash("Creating share link…", seconds: 180);
        string token, url;
        try { (token, url) = await CreateShare(row, share, cited); }
        catch (Exception error) when (LassoApi.IsExpected(error))
        {
            Flash("Could not create the share link.", error is ApiException { Status: > 0 } ? error.Message : "Nothing was inserted.", 5);
            return;
        }
        var address = new Uri(url);

        inserting = true;
        Publish();
        BorrowedClipboard? clipboard = null;
        AutomationReader.Written? written = null;
        var wrote = false;
        try
        {
            var fresh = await reader.CaptureAsync();
            if (await ModifiersReleased() && fresh != null && AutomationReader.Same(fresh, field))
            {
                clipboard = BorrowedClipboard.Link(plan.InsertText, url);
                MarkOwnWrite();
                (written, wrote) = await reader.WriteAsync(field, plan, () => enabled && !disposed, Paste(clipboard, field.Foreground), SharedLinkFormats.PlainText(plan.InsertText, url));
                MarkOwnWrite();
            }
        }
        catch (Exception error) when (error is ExternalException or InvalidOperationException) { }
        inserting = false;
        if (written == null)
        {
            // A link nobody can see in a document must not stay open to anyone.
            RevokeShare(token);
            context = field;
            Flash(wrote ? "The link could not be verified." : "The insertion point changed. Nothing was inserted.", wrote ? "Its access link was revoked." : "");
        }
        else
        {
            var landedPlain = written.After.Before.EndsWith(SharedLinkFormats.PlainText("", url).TrimStart(), StringComparison.Ordinal);
            var landedPlan = landedPlain ? plan with { InsertText = SharedLinkFormats.PlainText(plan.InsertText, url), SourceRange = plan.Content } : plan;
            Record(written, landedPlan, row, rows, token);
            debounce.Stop();
            feedbackDismissed = false;
            Flash("Hyperlink inserted", address.IsLoopback ? "Available only on this PC" : "Source access is set by your sharing choice");
        }
        Publish();
        if (clipboard != null) await clipboard.RestoreAsync();
    }

    private void RevokeShare(string token) => _ = Quietly(api.PostAsync($"api/object-shares/{LassoApi.Escape(token)}/revoke"));

    // MARK: Undo

    private async Task UndoInsertion()
    {
        if (undoable is not { } last) { AssistNative.SendUndo(); return; }
        undoable = null;
        Hide();
        // Words picked from a passage stay, and only their link goes.
        if (last.KeepsText && last.ShareToken == null) { if (last.ReferenceId != null) RemoveReference(last.ReferenceId); return; }
        inserting = true;
        Publish();
        BorrowedClipboard? clipboard = null;
        var reverted = false;
        try
        {
            var found = await reader.CaptureForUndoAsync(last.Inserted.Length);
            var plan = found == null || found.Item1.Editor != last.Editor ? null : last.KeepsText ? last.UnlinkPlan(found.Item2) : last.RevertPlan(found.Item2);
            // Something else changed since, so Ctrl+Z is the app's own.
            if (plan == null) { AssistNative.SendUndo(); return; }
            if (!await ModifiersReleased()) return;
            clipboard = Borrow(plan.InsertText);
            MarkOwnWrite();
            reverted = await reader.RevertAsync(found!.Item1, plan, Paste(clipboard, found.Item1.Foreground));
            MarkOwnWrite();
            if (reverted)
            {
                if (last.ReferenceId != null) RemoveReference(last.ReferenceId);
                foreach (var id in last.FurtherReferenceIds) RemoveReference(id);
                if (last.ShareToken != null) RevokeShare(last.ShareToken);
            }
            else { context = found.Item1; caret = found.Item1.CaretBounds; feedbackDismissed = false; Flash("The insertion could not be taken back here."); }
        }
        catch (Exception error) when (error is ExternalException or InvalidOperationException) { }
        finally
        {
            inserting = false;
            Publish();
            if (clipboard != null) await clipboard.RestoreAsync();
        }
    }

    // MARK: Opening the file

    private async Task OpenSource()
    {
        if (view.Current is not { } row) return;
        await OpenSource(row.ProjectId, view.Preview?.Path is { Length: > 0 } path ? path : row.Path, view.Preview?.OpenAt, row.UsageObjectId);
    }

    internal async Task OpenSource(string projectId, string path, OpenTarget? at, string? usage = null)
    {
        try
        {
            var project = (await api.GetAsync($"api/projects/{LassoApi.Escape(projectId)}")).Get("project");
            if (project.Str("rootPath") is not { } root) { Flash("Lasso could not locate the project folder."); return; }
            if (SourceIdentity.LocalFile(root, path) is not { } file) { Flash("The source file is no longer available locally."); return; }
            if (!SourceOpener.Open(file, at)) { Flash($"Windows could not open {System.IO.Path.GetFileName(path)}."); return; }
            if (usage != null) _ = Quietly(api.PostAsync($"api/projects/{LassoApi.Escape(projectId)}/recommendation-usage", new { objectId = usage, path, kind = "open" }));
            Hide();
        }
        catch (Exception error) when (LassoApi.IsExpected(error)) { Flash("Lasso could not locate the project folder."); }
    }
}
