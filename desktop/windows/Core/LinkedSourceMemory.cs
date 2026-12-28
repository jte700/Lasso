using System;
using System.Collections.Generic;
using System.Linq;

namespace Lasso.Windows.Core;

/// <summary>A source the card is focused on: the inserted text, or a row's label for a focus chosen with End.</summary>
public sealed record LinkedSource(string ProjectId, string ObjectId, string SnapshotId, string Text);

/// <summary>
/// What the suggestion card is focused on in the field being typed in.
///
/// Tab accepts a source, and each request names it so the server offers its values while the
/// sentence goes on. End narrows the card into the highlighted row when it has values below it,
/// and Home steps back one level. Each change of focus is kept as a step, and the focus is worked
/// out again from the steps and the text each request sends, so deleting accepted text undoes its
/// step whatever the host. Mirrors desktop/LinkedSourceMemory.swift.
/// </summary>
public sealed class LinkedSourceMemory
{
    private abstract record Step;
    private sealed record Accepted(LinkedSource Source, TextAnchor Anchor) : Step;
    private sealed record Chosen(LinkedSource Source, ChosenWords? Words) : Step;
    private sealed record MovedOut(LinkedSource? From) : Step;
    private sealed record Displayed(LinkedSource? Source, bool RowMates) : Step;

    /// <summary>The words typed to find a focus. Replaced means a Tab's text took their place, which is no deletion.</summary>
    private sealed record ChosenWords(TextAnchor Anchor, bool Replaced = false);

    private enum PlaceKind { At, Deleted, Unseen }
    private readonly record struct Place(PlaceKind Kind, TextRange Range = default);

    private sealed record Level(LinkedSource Source, LinkedSource? Beneath, int Step)
    {
        public TextRange? Words { get; init; }
        /// <summary>The server answered this Tab with the list the value was tabbed from.</summary>
        public bool KeptList { get; init; }
    }

    private sealed record Pending(Level Level, TextRange Range, List<Level> Replaced);

    private sealed class FocusState
    {
        public readonly List<Pending> Pending = [];
        public List<Level> Chosen = [];
        public LinkedSource? Recent, Displayed;
        public bool ShowingRowMates;
        public int? RowScopeBoundary, ReleasedAt;
    }

    private sealed class ReplayState
    {
        public readonly FocusState Focus = new();
        public readonly HashSet<int> Undone = [];
        public readonly Dictionary<int, int> SteppedOut = [];
    }

    private const int AcceptedLimit = 8, StepLimit = 64;
    /// <summary>Characters before an accepted phrase that show it was deleted rather than scrolled out of the window.</summary>
    private const int PrecedingEvidence = 12;

    private List<Step> steps = [];
    private string window = "";
    private bool windowReachesStart = true;
    /// <summary>Home or End was pressed and the writer has not typed since.</summary>
    private bool moving;

    public IReadOnlyList<LinkedSource> Sources => steps.OfType<Accepted>().Select(step => step.Source).ToArray();
    public LinkedSource? ChosenFocus => Replay().Focus.Chosen.LastOrDefault()?.Source;
    public LinkedSource? Recent => Replay().Focus.Recent;

    /// <summary>Where Home steps back to from a focused card, or null for every directory.</summary>
    public LinkedSource? StepBack
    {
        get
        {
            var focus = Replay().Focus;
            if (focus.Chosen.Count > 0) return focus.Chosen[^1].Beneath;
            if (focus.ShowingRowMates && focus.Displayed != null && focus.Pending.LastOrDefault()?.Level.KeptList == true)
                return focus.Displayed;
            return focus.Pending.LastOrDefault(entry => !entry.Level.KeptList)?.Level.Beneath;
        }
    }

    /// <summary>Tab inserted <paramref name="source"/> at <paramref name="range"/> of the text before the caret afterwards.</summary>
    public void Record(LinkedSource source, string document, TextRange range, bool reachesStart = true)
    {
        DropUndone();
        window = document;
        windowReachesStart = reachesStart;
        steps = steps.Select(step => step is Chosen { Words: { } words } chosen && Locate(words.Anchor).Kind == PlaceKind.Deleted
            ? chosen with { Words = words with { Replaced = true } } : step).ToList();
        steps.Add(new Accepted(source, TextAnchor.Make(document, range) ?? new(source.Text, "", "", 0)));
        if (steps.Count(step => step is Accepted) > AcceptedLimit)
            steps.RemoveRange(0, steps.FindIndex(step => step is Accepted) + 1);
        Trim();
        moving = false;
    }

    /// <summary>The text before the caret that the next request sends.</summary>
    public void Observe(string text, bool reachesStart)
    {
        window = text;
        windowReachesStart = reachesStart;
    }

    /// <summary>Remembers what the card showed: a source's values, or every directory for null.</summary>
    public void NoteFocus(LinkedSource? source, bool hasRowMates = false)
    {
        var shown = new Displayed(source, hasRowMates);
        if (steps.Count > 0 && steps[^1] is Displayed last && last == shown) return;
        steps.Add(shown);
        Trim();
    }

    public void Forget()
    {
        steps.Clear();
        window = "";
        windowReachesStart = true;
        moving = false;
    }

    public void Keep(IEnumerable<string> projectIds)
    {
        var kept = projectIds.ToHashSet(StringComparer.Ordinal);
        var removed = Enumerable.Range(0, steps.Count).Where(index => steps[index] switch
        {
            Accepted step => !kept.Contains(step.Source.ProjectId),
            Chosen step => !kept.Contains(step.Source.ProjectId),
            Displayed { Source: { } source } => !kept.Contains(source.ProjectId),
            _ => false,
        }).ToHashSet();
        var dropped = removed.Concat(Replay().SteppedOut.Where(pair => removed.Contains(pair.Value)).Select(pair => pair.Key)).ToHashSet();
        steps = steps.Where((_, index) => !dropped.Contains(index))
            .Select(step => step is MovedOut { From: { } from } && !kept.Contains(from.ProjectId) ? new MovedOut(null) : step).ToList();
    }

    /// <summary>Home: one level back.</summary>
    public void MoveOut(LinkedSource? focused)
    {
        DropUndone();
        steps.Add(new MovedOut(focused));
        Trim();
        moving = true;
    }

    public bool CanMoveIn(LinkedSource? current, LinkedSource? selected, LinkedSource? highlighted = null) =>
        Target(current, selected, highlighted) != null;

    /// <summary>End, returning the focus it moved into. <paramref name="typed"/> holds the words typed to find the row.</summary>
    public LinkedSource? MoveIn(LinkedSource? current, LinkedSource? selected, LinkedSource? highlighted = null, TextAnchor? typed = null)
    {
        if (Target(current, selected, highlighted) is not { } target) return null;
        DropUndone();
        if (MoveOutUndoneBy(target) is int moveOut) steps.RemoveRange(moveOut, steps.Count - moveOut);
        else
        {
            steps.Add(new Chosen(target, target == selected && typed != null ? new ChosenWords(typed) : null));
            Trim();
        }
        moving = true;
        return target;
    }

    /// <summary>Right after Home, the level it stepped out of.</summary>
    public LinkedSource? SteppedOutOf => LastMoveOut()?.Left;

    private (int Step, LinkedSource Left)? LastMoveOut()
    {
        if (!moving) return null;
        var last = steps.FindLastIndex(step => step is not Displayed);
        if (last < 0 || steps[last] is not MovedOut || !Replay().SteppedOut.TryGetValue(last, out var left)) return null;
        return steps[left] switch
        {
            Accepted step => (last, step.Source),
            Chosen step => (last, step.Source),
            _ => null,
        };
    }

    private int? MoveOutUndoneBy(LinkedSource target) =>
        LastMoveOut() is { } moveOut && moveOut.Left.ObjectId == target.ObjectId ? moveOut.Step : null;

    /// <summary>The writer typed on, so a card emptied by a move closes as usual again.</summary>
    public void EndMove() => moving = false;

    public bool KeepsEmptyCard(LinkedSource? current) => moving && (current != null || CanMoveIn(null, null));

    private LinkedSource? Target(LinkedSource? current, LinkedSource? selected, LinkedSource? highlighted)
    {
        if (highlighted != null && MoveOutUndoneBy(highlighted) != null) return highlighted;
        if (selected != null && selected.ObjectId != current?.ObjectId) return selected;
        return current == null ? Recent : null;
    }

    /// <summary>What a prediction request adds for the card's focus in the text last observed.</summary>
    public Dictionary<string, object> RequestFields()
    {
        var focus = Replay().Focus;
        var fields = new Dictionary<string, object>();
        if (focus.Chosen.Count > 0)
        {
            var level = focus.Chosen[^1];
            var source = new Dictionary<string, object>
            {
                ["projectId"] = level.Source.ProjectId, ["sourceObjectId"] = level.Source.ObjectId,
                ["sourceSnapshotId"] = level.Source.SnapshotId,
            };
            if (level.Words is { } words) { source["start"] = words.Start; source["end"] = words.End; }
            fields["focusSource"] = source;
            return fields;
        }
        if (focus.Pending.Count > 0)
            fields["pendingDependencies"] = focus.Pending.Select(entry => new Dictionary<string, object>
            {
                ["projectId"] = entry.Level.Source.ProjectId, ["blockIndex"] = 0,
                ["start"] = entry.Range.Start, ["end"] = entry.Range.End,
                ["sourceObjectId"] = entry.Level.Source.ObjectId, ["sourceSnapshotId"] = entry.Level.Source.SnapshotId,
            }).ToArray();
        if (focus.RowScopeBoundary is int boundary) fields["rowScopeBoundary"] = boundary;
        if (focus.ReleasedAt is int released) { fields["settledValueEnd"] = released; fields["sourceScopeBoundary"] = released; }
        return fields;
    }

    /// <summary>
    /// The steps replayed against the window. A deleted text takes the moves made on it along, up to
    /// the next accepted text still present; Home undoes the latest level still standing.
    /// </summary>
    private ReplayState Replay()
    {
        var replay = new ReplayState();
        var focus = replay.Focus;
        var undone = false;
        var claimed = new HashSet<int>();
        for (var index = 0; index < steps.Count; index++)
        {
            switch (steps[index])
            {
                case Accepted step:
                    var place = Locate(step.Anchor);
                    if (place.Kind == PlaceKind.Deleted || (place.Kind == PlaceKind.At && !claimed.Add(place.Range.Start)))
                    {
                        undone = true;
                        replay.Undone.Add(index);
                        continue;
                    }
                    if (place.Kind == PlaceKind.At)
                    {
                        focus.Pending.Add(new(new(step.Source, focus.Displayed, index), place.Range, focus.Chosen));
                        focus.ReleasedAt = null;
                        focus.ShowingRowMates = false;
                        if (focus.Displayed == null) focus.RowScopeBoundary = null;
                    }
                    undone = false;
                    focus.Chosen = [];
                    if (focus.Displayed != null) focus.Recent = focus.Displayed;
                    break;
                case Displayed step when !undone:
                    if (step.Source != null) focus.Recent = step.Source;
                    if (step.Source?.ObjectId != focus.Displayed?.ObjectId) focus.RowScopeBoundary = null;
                    if (focus.Pending.Count > 0 && step.Source != null && focus.Pending[^1].Level.Beneath?.ObjectId == step.Source.ObjectId)
                        focus.Pending[^1] = focus.Pending[^1] with { Level = focus.Pending[^1].Level with { KeptList = true } };
                    focus.Displayed = step.Source;
                    focus.ShowingRowMates = step.Source != null && step.RowMates;
                    break;
                case Chosen step:
                    var found = step.Words is { } words ? Locate(words.Anchor) : (Place?)null;
                    if (found?.Kind == PlaceKind.Deleted && step.Words?.Replaced == false)
                    {
                        undone = true;
                        replay.Undone.Add(index);
                        continue;
                    }
                    if (found?.Kind == PlaceKind.At) undone = false;
                    else if (undone) { replay.Undone.Add(index); continue; }
                    focus.Chosen = [.. focus.Chosen, new(step.Source, focus.Displayed, index)
                        { Words = found?.Kind == PlaceKind.At ? found.Value.Range : null }];
                    focus.ReleasedAt = null;
                    focus.RowScopeBoundary = null;
                    focus.ShowingRowMates = false;
                    focus.Recent = step.Source;
                    focus.Displayed = step.Source;
                    break;
                case MovedOut step when !undone:
                    if (focus.Chosen.Count > 0)
                    {
                        var level = focus.Chosen[^1];
                        focus.Chosen = focus.Chosen[..^1];
                        focus.Displayed = level.Beneath;
                        focus.ShowingRowMates = false;
                        replay.SteppedOut[index] = level.Step;
                    }
                    else if (focus.ShowingRowMates && focus.Pending.LastOrDefault() is { Level.KeptList: true } kept)
                    {
                        // The first Home leaves a tabbed cell's row mates for the kept source's own list.
                        focus.RowScopeBoundary = kept.Range.End;
                        focus.ShowingRowMates = false;
                        replay.SteppedOut[index] = kept.Level.Step;
                    }
                    else if (focus.Pending.Count > 0)
                    {
                        var accepted = Pop(focus.Pending);
                        int? released = null;
                        while (accepted.Level.KeptList && focus.Pending.Count > 0)
                        {
                            released ??= accepted.Range.End;
                            accepted = Pop(focus.Pending);
                        }
                        focus.ReleasedAt = released;
                        focus.RowScopeBoundary = null;
                        focus.ShowingRowMates = false;
                        focus.Chosen = accepted.Replaced;
                        focus.Displayed = accepted.Level.Beneath;
                        replay.SteppedOut[index] = accepted.Level.Step;
                    }
                    if (step.From != null) focus.Recent = step.From;
                    break;
                default:
                    replay.Undone.Add(index);
                    break;
            }
        }
        return replay;
    }

    private static Pending Pop(List<Pending> list)
    {
        var last = list[^1];
        list.RemoveAt(list.Count - 1);
        return last;
    }

    private void DropUndone()
    {
        var undone = Replay().Undone;
        if (undone.Count > 0) steps = steps.Where((_, index) => !undone.Contains(index)).ToList();
    }

    private Place Locate(TextAnchor anchor)
    {
        var resolution = TextAnchorResolver.Resolve(anchor, window);
        if (resolution.IsResolved) return new(PlaceKind.At, resolution.Range);
        if (resolution.Failure == AnchorFailure.Ambiguous)
        {
            // Repeats its context cannot tell apart: the latest is the one being written about.
            var start = window.LastIndexOf(anchor.Text, StringComparison.Ordinal);
            return start < 0 ? new(PlaceKind.Deleted) : new(PlaceKind.At, new(start, start + anchor.Text.Length));
        }
        var preceding = anchor.PrefixContext[Math.Max(0, anchor.PrefixContext.Length - PrecedingEvidence)..];
        var preceded = preceding.Length > 0 && window.Contains(preceding, StringComparison.Ordinal);
        return new(windowReachesStart || preceded ? PlaceKind.Deleted : PlaceKind.Unseen);
    }

    private void Trim()
    {
        if (steps.Count > StepLimit) steps.RemoveRange(0, steps.Count - StepLimit);
    }
}

/// <summary>Which row the card highlights once a new answer arrives.</summary>
public static class CardHighlight
{
    /// <summary>End opens a list at its top; Home on the row it stepped back out of, while the list still offers it.</summary>
    public static int Landing(string? objectId, IReadOnlyList<string?> objectIds)
    {
        if (objectId == null) return 0;
        for (var i = 0; i < objectIds.Count; i++) if (objectIds[i] == objectId) return i;
        return 0;
    }

    /// <summary>The same query keeps the chosen suggestion even if its rank changes; new typing starts at the top.</summary>
    public static int Keeping<T>(T? selected, IReadOnlyList<T> candidates, bool sameQuery) where T : class
    {
        if (!sameQuery || selected == null) return 0;
        for (var i = 0; i < candidates.Count; i++) if (candidates[i].Equals(selected)) return i;
        return 0;
    }
}
