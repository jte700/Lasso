using System;
using System.Collections.Generic;
using System.Linq;
using System.Net.Http;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Threading;
using Lasso.Windows.Core;

namespace Lasso.Windows.Assist;

// Asking the server for suggestions as the person types, and reading its answer.
internal sealed partial class Assistant
{
    private const int MinimumTyped = 2, MaximumRereads = 2;
    private static readonly TimeSpan SettleTime = TimeSpan.FromMilliseconds(40), LongestWait = TimeSpan.FromMilliseconds(100),
        AnswerOutlivesTyping = TimeSpan.FromMilliseconds(300), UnansweredTime = TimeSpan.FromMilliseconds(500), MinimumMessage = TimeSpan.FromMilliseconds(800);
    private static readonly double[] WakingGaps = [0.15, 0.3, 0.6];

    private sealed record Displayed(AutomationReader.Snapshot Context, LinkedSource? Focus, bool HasRowMates);
    private sealed record Landing(string? ObjectId);

    private readonly DispatcherTimer debounce = new(DispatcherPriority.Input);
    private readonly DispatcherTimer unanswered = new() { Interval = UnansweredTime };
    private DateTime? waitingSince;
    private CancellationTokenSource? request;
    private DateTime requestStarted;
    private bool reading, readAgain, askAfterAnswer;
    private int rereadsLeft, wakingReads;
    private AutomationReader.Snapshot? newestRead, askedAhead;
    private (AutomationReader.Snapshot Field, DateTime At)? knownField;
    private Displayed? displayed;
    private Landing? landing;

    /// <summary>Words were typed or dictated: the list follows them, and the field is read once the keys settle.</summary>
    private void FollowTextChange(ShadowText.Edit? typed)
    {
        if (view.Words != null) Render(view with { Words = null });
        linkedSources.EndMove();
        landing = null;
        undoable = null;
        // A list nothing answers for soon is about words no longer there.
        if (card.IsVisible && view is { Popup: CardPopup.Suggestions, Rows.Count: > 0 } && !unanswered.IsEnabled) unanswered.Start();
        ScheduleRefresh();
        AskAheadOfRead(typed);
    }

    private void ScheduleRefresh()
    {
        if (SurfaceOpen || chooser.IsVisible || scopePill.IsVisible || menu.IsVisible) return;
        if (card.IsVisible && view.Popup == CardPopup.Message)
        {
            // A message stays long enough to be read, then gives way to suggestions for the words typed since.
            var left = MinimumMessage - (DateTime.UtcNow - messageShownAt);
            if (left > TimeSpan.Zero) { debounce.Stop(); debounce.Interval = left; debounce.Start(); return; }
            Hide();
        }
        if (view.Popup == CardPopup.ConfirmShare) return;
        ResetTable();
        feedbackDismissed = false;
        generation++;
        if (request != null && DateTime.UtcNow - requestStarted >= AnswerOutlivesTyping) CancelPrediction();
        rereadsLeft = MaximumRereads;
        // Each key puts the read off a little, so it falls between keys, but a burst never holds it back for long.
        var now = DateTime.UtcNow;
        waitingSince ??= now;
        var wait = waitingSince.Value + LongestWait - now;
        debounce.Stop();
        debounce.Interval = wait < SettleTime ? wait > TimeSpan.Zero ? wait : TimeSpan.FromMilliseconds(1) : SettleTime;
        debounce.Start();
    }

    private async void Refresh()
    {
        if (disposed || session != null) return;
        if (menu.IsVisible || !MayRead(AssistNative.GetForegroundWindow())) { Hide(); return; }
        if (card.IsVisible && view.Popup == CardPopup.Message && DateTime.UtcNow - messageShownAt >= MinimumMessage) Hide();
        // One read at a time: a slow app must not pile reads up behind it.
        if (reading) { readAgain = true; return; }
        reading = true;
        var token = generation;
        var typedAt = lastTypedAt;
        AutomationReader.Snapshot? seen;
        try { seen = await reader.CaptureAsync().WaitAsync(TimeSpan.FromSeconds(2)); } catch (TimeoutException) { seen = null; }
        reading = false;
        if (disposed || !enabled) return;
        if (typedAt == lastTypedAt) knownField = seen == null ? null : (seen, DateTime.UtcNow);
        // A read that keys overtook is still the field as it was a moment ago.
        if (token == generation) DidRead(seen); else if (seen != null) { newestRead = seen; FollowTypingAhead(seen); }
        if (readAgain) { readAgain = false; Refresh(); }
    }

    private void DidRead(AutomationReader.Snapshot? seen)
    {
        if (seen == null)
        {
            Hide();
            // Browsers build their accessibility tree only once something asks, so an empty read is tried again.
            if (wakingReads >= WakingGaps.Length) return;
            var token = generation;
            _ = After(WakingGaps[wakingReads++], () => { if (token == generation) Refresh(); });
            return;
        }
        wakingReads = 0;
        if (escapeQuiet.IsHolding)
        {
            if (escapedEditor != seen.Editor) escapeQuiet.Clear(); else escapeQuiet.Holds(seen.Before);
        }
        if (seen.Before.Trim().Length < MinimumTyped) { Hide(); return; }
        if (AppOf(seen.Foreground) is { } app && Apps.NoteTyping(app)) HostSettings.Current.Update(settings => settings.AppsListed = [.. Apps.Listed]);
        if (context != null && !AutomationReader.SameElement(context, seen)) Hide();
        var editor = seen.Editor + "|" + DocumentIdentity.Of(AssistNative.WindowTitle(seen.Foreground));
        if (linkedEditor != editor) { linkedEditor = editor; linkedSources.Forget(); }
        context = seen;
        caret = seen.CaretBounds;
        if (escapeQuiet.IsHolding) { Hide(); return; }
        if (OffersWriterPrompt(seen)) return;
        newestRead = seen;
        if (card.IsVisible && view.Popup == CardPopup.Suggestions) card.Place(caret);
        if (AcceptsSpokenTab(seen)) return;
        NoteWritingForTips(seen);
        FollowTypingAhead(seen);
        RequestPrediction(seen);
    }

    private async Task After(double seconds, Action action)
    {
        await Task.Delay(TimeSpan.FromSeconds(seconds));
        if (!disposed && enabled) action();
    }

    private static AutomationReader.Snapshot Trimmed(AutomationReader.Snapshot seen, int length) =>
        length > 0 && length <= seen.Before.Length ? seen with { Before = seen.Before[..^length] } : seen;

    private async void RequestPrediction(AutomationReader.Snapshot captured, bool ahead = false)
    {
        // A read that finds the field as it was asked about ahead has that answer coming, or shown.
        if (!ahead && askedAhead != null && AutomationReader.Same(askedAhead, captured)) return;
        // One answer at a time: a newer read waits for the one in flight, which shows what still fits.
        if (!ahead && request != null && DateTime.UtcNow - requestStarted < AnswerOutlivesTyping) { askAfterAnswer = true; return; }
        CancelPrediction();
        var token = ++generation;
        askedAhead = ahead ? captured : null;
        requestStarted = DateTime.UtcNow;
        var own = request = new();
        var dictated = IsDictating;
        // Dictated words are asked about without the mark dictation puts at a pause.
        var pause = dictated ? SpokenAccept.PauseMarkLength(captured.Before) : 0;
        var query = Trimmed(captured, pause);
        linkedSources.Observe(query.Before, query.ReachesStart);
        var body = linkedSources.RequestFields();
        body["text"] = query.Before;
        body["cursor"] = query.Before.Length;
        body["blockIndex"] = 0;
        if (scope.ChosenProjectId is { } only) body["onlyProjectId"] = only;
        if (dictated) body["dictated"] = true;
        var asked = projects;
        var expected = revision;
        Prediction? answer = null;
        try
        {
            var root = await api.SendAsync(HttpMethod.Post, "api/workspace/dependencies/predict", body, 2.5, own.Token);
            answer = PredictionParser.Parse(root, query.Before, asked);
        }
        catch (Exception error) when (LassoApi.IsExpected(error)) { }
        if (disposed || !enabled || !ReferenceEquals(request, own)) return;
        request = null;
        own.Dispose();
        var askAgain = askAfterAnswer;
        askAfterAnswer = false;
        try
        {
            if (answer == null) { if (token == generation) Hide(); return; }
            if (expected != revision || !ReferenceEquals(asked, projects)) return;
            if (answer.WorkspaceRevision != null && expected != null && answer.WorkspaceRevision != expected)
            {
                // Folders were switched or captured since the list was read. Take that in before showing anything.
                WorkspaceStale?.Invoke();
                return;
            }
            if (token != generation) { AdoptLateAnswer(answer, query); return; }
            await Deliver(answer, captured, query, pause, token, ahead);
        }
        finally { if (askAgain && !disposed && enabled) Refresh(); }
    }

    private async Task Deliver(Prediction answer, AutomationReader.Snapshot captured, AutomationReader.Snapshot query, int pause, int token, bool ahead)
    {
        // Right after Home or End an empty card stays, so the move can be taken back.
        var keepsEmpty = linkedSources.KeepsEmptyCard(answer.Focus);
        if (answer.Suggestions.Count == 0 && !keepsEmpty && !ahead) { Hide(); return; }
        var fresh = await reader.CaptureAsync();
        if (token != generation || !enabled) return;
        var current = fresh != null && AutomationReader.Same(fresh, captured) ? fresh : null;
        var movedOn = current == null && fresh != null && AutomationReader.SameElement(fresh, captured) &&
            (fresh.Before.StartsWith(captured.Before, StringComparison.Ordinal) || captured.Before.StartsWith(fresh.Before, StringComparison.Ordinal)) ? fresh : null;
        if (ahead && current == null)
        {
            askedAhead = null;
            if (!debounce.IsEnabled) Refresh();
            return;
        }
        if (answer.Suggestions.Count == 0 && !keepsEmpty) { Hide(); return; }
        if (current == null)
        {
            if (movedOn == null || rereadsLeft <= 0) { Hide(); return; }
            rereadsLeft--;
            newestRead = movedOn;
            AdoptLateAnswer(answer, query);
            Refresh();
            return;
        }
        var answered = Trimmed(current, pause);
        var same = displayed is { } shown && shown.Focus == answer.Focus && shown.HasRowMates == answer.HasRowMates && AutomationReader.Same(shown.Context, answered);
        var selected = landing != null ? CardHighlight.Landing(landing.ObjectId, answer.Suggestions.Select(row => row.ObjectId).ToArray())
            : CardHighlight.Keeping(view.Current?.Identity, answer.Suggestions.Select(row => row.Identity).ToArray(), same);
        landing = null;
        context = current;
        caret = current.CaretBounds;
        focused = answer.Focus;
        linkedSources.NoteFocus(answer.Focus, answer.HasRowMates);
        displayed = new(answered, answer.Focus, answer.HasRowMates);
        view = view with
        {
            Words = null, StepBackName = answer.Focus == null ? null : linkedSources.StepBack?.Text,
            ReturnFocusName = answer.Focus == null && linkedSources.CanMoveIn(null, null) ? linkedSources.Recent?.Text : null,
        };
        Show(answer.Suggestions, selected);
    }

    private void CancelPrediction()
    {
        request?.Cancel();
        request = null;
        askAfterAnswer = false;
    }

    // MARK: Typing faster than the server answers

    private bool MayCarry => enabled && view is { Popup: CardPopup.Suggestions, Words: null } && !IsDictating && focused == null && landing == null && session == null &&
        !escapeQuiet.IsHolding && context != null && !SurfaceOpen;

    private static IReadOnlyList<Suggestion>? Carried(IReadOnlyList<Suggestion> rows, AutomationReader.Snapshot answered, AutomationReader.Snapshot current)
    {
        if (!AutomationReader.SameElement(answered, current)) return null;
        if (answered.Before == current.Before) return rows.Count == 0 ? null : rows;
        if (TypedAhead.TypedOn(answered.Before, current.Before) is not { } typed) return null;
        var kept = rows.Select(row => TypedAhead.Carry(row.Replacement, row.InsertText, typed) is { } carried ? row with { Replacement = carried } : null).OfType<Suggestion>().ToArray();
        return kept.Length == 0 ? null : kept;
    }

    private void FollowTypingAhead(AutomationReader.Snapshot current)
    {
        if (card.IsVisible && MayCarry && displayed is { Focus: null, HasRowMates: false } shown && shown.Context.Before != current.Before &&
            Carried(view.Rows, shown.Context, current) is { } kept) PresentCarried(kept, current);
    }

    private void AdoptLateAnswer(Prediction answer, AutomationReader.Snapshot answered)
    {
        if (answer.Focus == null && !answer.HasRowMates && MayCarry && newestRead is { } current && Carried(answer.Suggestions, answered, current) is { } kept) PresentCarried(kept, current);
    }

    private void PresentCarried(IReadOnlyList<Suggestion> rows, AutomationReader.Snapshot current)
    {
        if (context == null || !AutomationReader.SameElement(context, current)) return;
        var selected = displayed?.Context.Before == current.Before ? view.Selected : 0;
        context = current;
        caret = current.CaretBounds;
        displayed = new(current, null, false);
        view = view with { StepBackName = null, ReturnFocusName = linkedSources.CanMoveIn(null, null) ? linkedSources.Recent?.Text : null };
        Show(rows, selected);
    }

    /// <summary>Asks about the field as the key must have left it, before the app has even shown it.</summary>
    private void AskAheadOfRead(ShadowText.Edit? typed)
    {
        if (typed is not { } edit || knownField is not { } known || DateTime.UtcNow - known.At > TimeSpan.FromSeconds(2) || ShadowText.Apply(edit, known.Field.Before) is not { } text)
        { knownField = null; return; }
        var next = known.Field with { Before = text.Length > AutomationReader.ContextLimit ? text[^AutomationReader.ContextLimit..] : text, ReachesStart = known.Field.ReachesStart && text.Length <= AutomationReader.ContextLimit };
        knownField = (next, DateTime.UtcNow);
        if (view.Popup == CardPopup.Suggestions && debounce.IsEnabled && session == null && offered == null && !IsDictating && !escapeQuiet.IsHolding && context != null &&
            AutomationReader.SameElement(context, next) && WriterPrompt.Find(next.Before) == null && next.Before.Trim().Length >= MinimumTyped && MayRead(AssistNative.GetForegroundWindow()))
            RequestPrediction(next, ahead: true);
    }

    // MARK: Home and End

    private void NarrowFocus()
    {
        var row = view.Current;
        var highlighted = row?.Source;
        LinkedSource? chosen = row?.Narrowable == true ? highlighted : null;
        TextAnchor? typed = null;
        // The words typed to find the row are remembered, so the focus lasts only while they stand.
        if (chosen != null && context != null && row!.Replacement is { } replacement && replacement.Start + replacement.TypedText.Length <= context.Before.Length &&
            context.Before.AsSpan(replacement.Start, replacement.TypedText.Length).SequenceEqual(replacement.TypedText))
            typed = TextAnchor.Make(context.Before, new(replacement.Start, replacement.Start + replacement.TypedText.Length));
        if (!linkedSources.CanMoveIn(focused, chosen, highlighted)) { Render(view); return; }
        var left = linkedSources.SteppedOutOf;
        focused = linkedSources.MoveIn(focused, chosen, highlighted, typed);
        landing = new(linkedSources.SteppedOutOf?.ObjectId ?? (left != null && left.ObjectId != focused?.ObjectId ? left.ObjectId : null));
        Refresh();
    }

    private void StepBack()
    {
        if (focused is not { } from) return;
        var beneath = linkedSources.StepBack;
        landing = new(beneath?.ObjectId == from.ObjectId ? null : from.ObjectId);
        linkedSources.MoveOut(from);
        focused = beneath;
        Refresh();
    }

    // MARK: The highlighted row's source

    private readonly Dictionary<string, DocumentPreview> previews = [];
    private readonly Queue<string> previewOrder = [];
    private CancellationTokenSource? previewRequest;
    private string? previewKey;

    private void CancelPreview() { previewRequest?.Cancel(); previewRequest = null; previewKey = null; }

    private async void LoadPreview()
    {
        if (view.Popup != CardPopup.Suggestions || view.Current is not { } row || (row.ObjectId ?? row.UsageObjectId) is not { } id) { CancelPreview(); if (view.Preview != null) Render(view with { Preview = null }); return; }
        var key = $"{id}|{row.VersionId}|{row.PreviewText}";
        if (key == previewKey) return;
        CancelPreview();
        previewKey = key;
        if (previews.TryGetValue(key, out var kept)) { Render(view with { Preview = kept }); return; }
        if (view.Preview != null) Render(view with { Preview = null });
        var own = previewRequest = new();
        var kind = System.IO.Path.GetExtension(row.Path).ToLowerInvariant();
        var query = $"context=wide&version={LassoApi.Escape(row.VersionId)}";
        if (row.PreviewText is { Length: > 0 } text && kind != ".pdf") query += "&text=" + LassoApi.Escape(text[..Math.Min(text.Length, 400)]);
        DocumentPreview preview;
        var usable = false;
        try
        {
            var root = await api.GetAsync($"api/dependency-objects/{LassoApi.Escape(id)}/preview?{query}", own.Token, kind switch { ".ifc" => 60, ".pdf" => 20, _ => 5 });
            preview = DocumentPreview.Parse(root) ?? new() { UnavailableReason = "This source has no preview." };
            usable = preview.UnavailableReason == null;
        }
        catch (Exception error) when (LassoApi.IsExpected(error)) { preview = new() { UnavailableReason = "The document preview could not be loaded. Select this result again to retry." }; }
        if (disposed || own.IsCancellationRequested || previewKey != key || !card.IsVisible || view.Popup != CardPopup.Suggestions) return;
        previewRequest = null;
        if (usable)
        {
            if (previews.TryAdd(key, preview)) previewOrder.Enqueue(key);
            while (previewOrder.Count > 12) previews.Remove(previewOrder.Dequeue());
        }
        else previewKey = null;
        Render(view with { Preview = preview });
    }

    // MARK: Walking a table

    private (IReadOnlyList<Suggestion> Rows, int Selected)? tableOrigin;
    private readonly Queue<string> tableQueue = [];
    private bool walking;
    private int tableToken;

    private void ResetTable() { tableToken++; tableQueue.Clear(); tableOrigin = null; }

    private void ReturnFromTable()
    {
        if (tableOrigin is not { } origin) return;
        ResetTable();
        Show(origin.Rows, origin.Selected);
    }

    private async Task NavigateTable()
    {
        if (walking || tableQueue.Count == 0) return;
        if (view.Current is not { TableNavigable: true } row || (row.ObjectId ?? row.UsageObjectId) is not { } id || !card.IsVisible) { ResetTable(); return; }
        var direction = tableQueue.Dequeue();
        generation++;
        CancelPrediction();
        debounce.Stop();
        var (token, walk) = (generation, tableToken);
        walking = true;
        JsonElement root = default;
        try { root = await api.GetAsync($"api/dependency-objects/{LassoApi.Escape(id)}/navigate?direction={direction}&version={LassoApi.Escape(row.VersionId)}", default, 2.5); }
        catch (Exception error) when (LassoApi.IsExpected(error)) { tableQueue.Clear(); }
        walking = false;
        if (disposed || walk != tableToken) return;
        if (token != generation || !card.IsVisible || view.Current?.Identity != row.Identity) { ResetTable(); return; }
        var cell = root.Get("source");
        if (cell.Str("id") is { } next && cell.Str("projectId") is { } project && projects.Contains(project))
        {
            var label = cell.Str("label") ?? "Cell";
            tableOrigin ??= (view.Rows, view.Selected);
            Show([new Suggestion
            {
                InsertText = cell.Str("valueText") ?? label, Label = label, Detail = cell.Str("valueText") ?? "", Path = cell.Str("path") ?? row.Path, Location = PredictionParser.Location(cell),
                Replacement = row.Replacement, ObjectId = next, VersionId = cell.Str("versionId"), SnapshotId = cell.Str("snapshotId"), UsageObjectId = next, ProjectId = project,
                TableNavigable = true, SheetPickable = row.SheetPickable,
            }], 0);
        }
        else System.Media.SystemSounds.Beep.Play();
        Publish();
        await NavigateTable();
    }
}
