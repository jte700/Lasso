using System;
using System.Collections.Generic;
using System.Threading.Tasks;
using System.Windows.Threading;
using Lasso.Windows.Core;

namespace Lasso.Windows.Assist;

// Voice typing writes without keys, so its words are followed by reading the field. Windows shows its
// own microphone bar (Win+H), so Lasso adds no pill of its own, only suggestions and the spoken "tab".
internal sealed partial class Assistant
{
    private static readonly TimeSpan KeyEcho = TimeSpan.FromSeconds(0.35), FirstWords = TimeSpan.FromSeconds(30), BetweenWords = TimeSpan.FromSeconds(15),
        SpokenCardLife = TimeSpan.FromSeconds(6), SpokenSettle = TimeSpan.FromSeconds(0.1);
    private sealed record SpokenCard(AutomationReader.Snapshot Context, Suggestion Row, IReadOnlyList<Suggestion> Rows, DateTime Seen);

    private readonly DispatcherTimer dictationPoll = new() { Interval = TimeSpan.FromMilliseconds(200) };
    private DateTime dictatingUntil, lastClickedAt;
    private AutomationReader.Snapshot? lastHeard;
    private bool hearing;
    private SpokenCard? spokenCard;

    private bool IsListening => DateTime.UtcNow < dictatingUntil;
    /// <summary>The words in the field are being spoken: nothing was typed for a moment.</summary>
    private bool IsDictating => IsListening && DateTime.UtcNow - lastTypedAt > KeyEcho;

    private void BuildDictation() => dictationPoll.Tick += (_, _) => _ = HearWords();

    /// <summary>Every key Lasso hears of, for the ones that start voice typing or move text by the clipboard.</summary>
    private void HeardKey(KeyPress press)
    {
        HeardClipboardKey(press);
        if (press.Key != 'H' || press.Modifiers != KeyModifiers.Windows) return;
        if (IsListening) { StopDictation(); return; }
        dictatingUntil = DateTime.UtcNow + FirstWords;
        lastHeard = null;
        dictationPoll.Start();
        UpdateMouseWatch();
    }

    private void StopDictation() { dictatingUntil = default; dictationPoll.Stop(); lastHeard = null; }

    private async Task HearWords()
    {
        if (!IsListening) { StopDictation(); return; }
        var now = DateTime.UtcNow;
        if (hearing || inserting || !enabled || SurfaceOpen || chooser.IsVisible || view.Popup == CardPopup.ConfirmShare || session != null || now < ownWriteUntil ||
            now - lastTypedAt < KeyEcho || now - lastClickedAt < KeyEcho || !MayRead(AssistNative.GetForegroundWindow())) return;
        hearing = true;
        var (typed, clicked) = (lastTypedAt, lastClickedAt);
        AutomationReader.Snapshot? seen;
        try { seen = await reader.CaptureAsync(); } finally { hearing = false; }
        if (seen == null || !enabled || !IsListening || typed != lastTypedAt || clicked != lastClickedAt || DateTime.UtcNow < ownWriteUntil) return;
        var before = lastHeard;
        lastHeard = seen;
        // The first look at a field is where speech starts from, and a moved caret has said nothing.
        if (before == null || !AutomationReader.SameElement(before, seen) || before.Before == seen.Before) return;
        if (before.Before.Length > seen.Before.Length && before.Before.StartsWith(seen.Before, StringComparison.Ordinal) && before.After != seen.After) return;
        dictatingUntil = DateTime.UtcNow + BetweenWords;
        if (AcceptsSpokenTab(seen)) return;
        FollowTextChange(null);
        Publish();
    }

    /// <summary>Speech can close the card a moment before "tab" is written, so it is kept a little longer.</summary>
    private void KeepSpokenCard()
    {
        if (IsDictating && card.IsVisible && view.Popup == CardPopup.Suggestions && displayed is { } shown && Accepted is { } row) spokenCard = new(shown.Context, row, view.Rows, DateTime.UtcNow);
    }

    /// <summary>Saying "tab": the field holds the words the card answered and then the command, and one edit puts what Tab inserts in its place.</summary>
    private bool AcceptsSpokenTab(AutomationReader.Snapshot seen)
    {
        if (!IsDictating || SpokenAccept.CommandLength(seen.Before) == null) return false;
        KeepSpokenCard();
        if (spokenCard is not { } said || DateTime.UtcNow - said.Seen > SpokenCardLife || !AutomationReader.SameElement(said.Context, seen) ||
            SpokenAccept.SpokenLength(said.Context.Before, seen.Before) is not { } spoken || PlanFor(said.Row, said.Context.Before) is not { } planned ||
            SpokenAccept.Plan(planned, said.Context.Before, seen.Before, spoken) is not { } plan) return false;
        // Nothing asked about the words before it may replace the card meanwhile.
        var token = ++generation;
        CancelPrediction();
        debounce.Stop();
        // Voice typing may still turn "tab" into "Tab.", so it is given a moment.
        _ = After(SpokenSettle.TotalSeconds, () =>
        {
            if (token != generation) return;
            offeredRows = said.Rows;
            undoable = null;
            _ = Write(said.Row, plan, seen);
        });
        return true;
    }
}
