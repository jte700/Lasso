using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Automation.Text;
using Lasso.Windows.Core;

namespace Lasso.Windows.Assist;

/// <summary>
/// The field being typed in, read through UI Automation. Every call and live range stays on a
/// background thread: a slow or stuck app must never hold up typing or Lasso's own windows.
/// </summary>
internal sealed class AutomationReader : IDisposable
{
    internal const int ContextLimit = 1200;
    private const int TailLimit = 160, LongestDocument = 400_000;
    /// <summary>Where a caret too deep in a document to count is taken to be, so both sides of an edit agree.</summary>
    private const int FarCaret = 1 << 24;
    private readonly BlockingCollection<Action> work = new(4);
    // Highlight scans read whole documents, so they never queue behind or ahead of typing.
    private readonly BlockingCollection<Action> highlightWork = new(1);
    private bool disposed;

    /// <param name="Before">The text before the caret, at most <see cref="ContextLimit"/> characters of it.</param>
    /// <param name="ReachesStart">Whether that is everything before the caret.</param>
    internal sealed record Snapshot(string Before, string After, Rect CaretBounds, IntPtr Foreground,
        int[] RuntimeId, AutomationElement Element, TextPatternRange Caret, bool ReachesStart)
    {
        public string Editor => $"{Foreground.ToInt64()}:{string.Join(".", RuntimeId)}";
    }

    /// <summary>What a write did: the field afterwards, and where the words landed in it.</summary>
    internal sealed record Written(Snapshot After, VerifiedCompletion Verified, int CaretOffset, string DocumentText, int DocumentStart);

    /// <summary>Phrases found on screen, by the ids they were asked for under.</summary>
    internal sealed record Located(string Id, TextRange Range, Rect[] Bounds, string Text);

    internal AutomationReader()
    {
        Start(work, "Lasso UI Automation");
        Start(highlightWork, "Lasso UI Automation Highlights");
    }

    private static void Start(BlockingCollection<Action> queue, string name)
    {
        var thread = new Thread(() => { foreach (var action in queue.GetConsumingEnumerable()) action(); }) { IsBackground = true, Name = name };
        thread.SetApartmentState(ApartmentState.MTA);
        thread.Start();
    }

    private Task<T?> Run<T>(Func<T?> action, CancellationToken token, BlockingCollection<Action>? queue = null) where T : class
    {
        var result = new TaskCompletionSource<T?>(TaskCreationOptions.RunContinuationsAsynchronously);
        if (disposed || token.IsCancellationRequested) return Task.FromResult<T?>(null);
        var added = false;
        try
        {
            added = (queue ?? work).TryAdd(() =>
            {
                if (token.IsCancellationRequested) { result.TrySetResult(null); return; }
                try { result.TrySetResult(action()); }
                // An editor can vanish or refuse at any call. That is no text to read, never a crash.
                catch (Exception error) when (error is not OutOfMemoryException and not StackOverflowException) { result.TrySetResult(null); }
            });
        }
        catch (InvalidOperationException) { }
        if (!added) result.TrySetResult(null);
        return result.Task;
    }

    // MARK: Reading

    internal Task<Snapshot?> CaptureAsync(CancellationToken token = default) => Run(() => Read(), token);

    internal static bool SameElement(Snapshot left, Snapshot right) => left.Foreground == right.Foreground && left.RuntimeId.SequenceEqual(right.RuntimeId);

    /// <summary>The same editor holding the same words around the same caret.</summary>
    internal static bool Same(Snapshot left, Snapshot right) => SameElement(left, right) && left.ReachesStart == right.ReachesStart &&
        CompletionTransaction.Equivalent(left.Before, right.Before) && CompletionTransaction.Equivalent(left.After, right.After);

    /// <summary>The focused text field, or null for one that is not editable, holds a password or belongs to Lasso.</summary>
    private static AutomationElement? Focused(out IntPtr foreground, out AutomationElement.AutomationElementInformation properties)
    {
        properties = default;
        foreground = AssistNative.GetForegroundWindow();
        if (foreground == IntPtr.Zero || AssistNative.IsOwnWindow(foreground)) return null;
        AssistNative.GetWindowThreadProcessId(foreground, out var process);
        var element = AutomationElement.FocusedElement;
        if (element == null) return null;
        properties = element.Current;
        if (properties.ProcessId != process || !properties.HasKeyboardFocus || !properties.IsEnabled || properties.IsPassword || properties.IsOffscreen) return null;
        // A focused child may omit IsPassword while the edit around it says so.
        var parent = element;
        for (var depth = 0; depth < 5 && parent != null; depth++)
        {
            if (parent.Current.IsPassword) return null;
            parent = TreeWalker.ControlViewWalker.GetParent(parent);
            if (parent != null && parent.Current.ProcessId != process) break;
        }
        return element;
    }

    private static Snapshot? Read(int limit = ContextLimit)
    {
        var element = Focused(out var foreground, out var properties);
        if (element == null || !element.TryGetCurrentPattern(TextPattern.Pattern, out var raw)) return null;
        var pattern = (TextPattern)raw;
        var selected = pattern.GetSelection();
        if (selected.Length != 1) return null;
        var caret = selected[0];
        if (caret.CompareEndpoints(TextPatternRangeEndpoint.Start, caret, TextPatternRangeEndpoint.End) != 0) return null;

        // An app that does not say its text is read-only has not said it can be written.
        var editable = caret.GetAttributeValue(TextPattern.IsReadOnlyAttribute) is false;
        if (element.TryGetCurrentPattern(ValuePattern.Pattern, out var value))
        {
            if (((ValuePattern)value).Current.IsReadOnly) return null;
            editable = true;
        }
        if (!editable) return null;

        var prefix = caret.Clone();
        var moved = -prefix.MoveEndpointByUnit(TextPatternRangeEndpoint.Start, TextUnit.Character, -limit);
        var before = prefix.GetText(limit * 4 + 1);
        if (before.Length > limit * 4) return null;
        var reachesStart = moved < limit;
        if (before.Length > limit)
        {
            var start = before.Length - limit;
            if (char.IsLowSurrogate(before[start])) start++;
            before = before[start..];
            reachesStart = false;
        }
        var tail = caret.Clone();
        tail.MoveEndpointByUnit(TextPatternRangeEndpoint.End, TextUnit.Character, TailLimit);
        var bounds = CaretBounds(caret, properties.BoundingRectangle);
        if (bounds.IsEmpty || !double.IsFinite(bounds.X) || !double.IsFinite(bounds.Y)) return null;
        // Focus may have moved while the app was answering.
        if (AssistNative.GetForegroundWindow() != foreground || !element.Current.HasKeyboardFocus) return null;
        return new(before, tail.GetText(TailLimit), bounds, foreground, element.GetRuntimeId(), element, caret.Clone(), reachesStart);
    }

    private static Rect CaretBounds(TextPatternRange caret, Rect fallback)
    {
        static Rect? Line(Rect[] bounds) => bounds.Length > 0 && bounds[^1].Height > 0 ? bounds[^1] : null;
        if (Line(caret.GetBoundingRectangles()) is { } own) return new(own.Left, own.Top, 1, own.Height);
        var near = caret.Clone();
        near.MoveEndpointByUnit(TextPatternRangeEndpoint.Start, TextUnit.Character, -1);
        // After a line break the character before is on the line above, so the one after says where the caret is.
        var text = near.GetText(2);
        if (text.Length > 0 && !TypedAhead.IsNewline(text[^1]) && Line(near.GetBoundingRectangles()) is { } last) return new(last.Right, last.Top, 1, last.Height);
        near = caret.Clone();
        near.MoveEndpointByUnit(TextPatternRangeEndpoint.End, TextUnit.Character, 1);
        if (Line(near.GetBoundingRectangles()) is { } next) return new(next.Left, next.Top, 1, next.Height);
        return fallback.IsEmpty ? Rect.Empty : new(fallback.Left + 8, fallback.Top + Math.Min(24, fallback.Height), 1, 18);
    }

    /// <summary>How many characters stand before the caret in the whole document.</summary>
    private static int CaretOffset(Snapshot snapshot)
    {
        if (snapshot.ReachesStart) return snapshot.Before.Length;
        var range = ((TextPattern)snapshot.Element.GetCurrentPattern(TextPattern.Pattern)).DocumentRange;
        range.MoveEndpointByRange(TextPatternRangeEndpoint.End, snapshot.Caret, TextPatternRangeEndpoint.Start);
        var length = range.GetText(LongestDocument + 1).Length;
        return length > LongestDocument ? FarCaret : length;
    }

    /// <summary>The type and colour of the text before the caret, so words shown there look like the app's own.</summary>
    internal Task<HostStyle?> StyleAsync(Snapshot field, int tail) => Run(() =>
    {
        var range = field.Caret.Clone();
        range.MoveEndpointByUnit(TextPatternRangeEndpoint.Start, TextUnit.Character, -Math.Max(1, tail));
        var last = field.Caret.Clone();
        last.MoveEndpointByUnit(TextPatternRangeEndpoint.Start, TextUnit.Character, -1);
        var bounds = tail == 0 ? [] : range.GetBoundingRectangles();
        return new HostStyle(last.GetAttributeValue(TextPattern.FontNameAttribute) as string,
            last.GetAttributeValue(TextPattern.FontSizeAttribute) is double points ? points : 0,
            last.GetAttributeValue(TextPattern.FontWeightAttribute) is int weight && weight >= 600,
            last.GetAttributeValue(TextPattern.IsItalicAttribute) is true,
            last.GetAttributeValue(TextPattern.ForegroundColorAttribute) is int ink ? ink : null,
            bounds.Length == 1 ? bounds[0] : Rect.Empty, field.Element.Current.BoundingRectangle);
    }, CancellationToken.None);

    // MARK: Writing

    /// <summary>
    /// Writes a completion over the words it replaces, then reads the field back and proves that
    /// only they changed. Nothing is typed unless the field is still exactly as it was planned for.
    /// </summary>
    /// <param name="put">Puts the text in, such as by pasting, or null to type it.</param>
    /// <param name="landed">Other text the editor may hold instead, such as a link's address after its words.</param>
    /// <returns>Null when nothing could be verified; <paramref name="wrote"/> says whether anything was typed.</returns>
    internal async Task<(Written? Result, bool Wrote)> WriteAsync(Snapshot expected, CompletionPlan plan, Func<bool> allowed,
        Func<bool>? put = null, string? landed = null)
    {
        var wrote = false;
        var original = await Run(() =>
        {
            var fresh = Read();
            if (fresh == null || !Same(expected, fresh) || !allowed() || CompletionTransaction.Validate(plan, fresh.Before) != CompletionFailure.None ||
                !CompletionTransaction.IsWellFormed(plan.InsertText)) return null;
            var offset = CaretOffset(fresh);
            if (plan.Range.Length > 0 && !Remove(fresh, plan, allowed)) return null;
            if (!allowed() || AssistNative.GetForegroundWindow() != fresh.Foreground) return null;
            if (plan.InsertText.Length == 0) wrote = plan.Range.Length == 0 || AssistNative.SendBackspaces(1, fresh.Foreground);
            else wrote = put != null ? put() : AssistNative.SendUnicode(plan.InsertText, fresh.Foreground);
            return wrote ? Tuple.Create(fresh, offset) : null;
        }, CancellationToken.None).ConfigureAwait(false);
        if (original == null) return (null, wrote);

        // Editors take a moment to show what was typed, web pages longest.
        foreach (var wait in new[] { 40, 60, 100, 150, 250, 400, 600 })
        {
            await Task.Delay(wait).ConfigureAwait(false);
            var result = await Run(() => Verify(original.Item1, original.Item2, plan)
                ?? (landed == null ? null : Verify(original.Item1, original.Item2, plan with { InsertText = landed })), CancellationToken.None).ConfigureAwait(false);
            if (result != null) return (result, true);
        }
        return (null, true);
    }

    /// <summary>Pastes a picture over the typed words, and sees whether the field took it.</summary>
    internal async Task<(bool Landed, bool Wrote)> PastePictureAsync(Snapshot expected, CompletionReplacement? typed, Func<bool> allowed, Func<bool> paste)
    {
        var wrote = false;
        var before = await Run(() =>
        {
            var fresh = Read();
            if (fresh == null || !Same(expected, fresh) || !allowed()) return null;
            var kept = fresh.Before;
            if (typed is { TypedText.Length: > 0 })
            {
                var plan = new CompletionPlan(new(typed.Start, typed.Start + typed.TypedText.Length), typed.TypedText, "");
                if (CompletionTransaction.Validate(plan, fresh.Before) != CompletionFailure.None || plan.Range.End != fresh.Before.Length || !Remove(fresh, plan, allowed)) return null;
                kept = kept[..typed.Start];
            }
            if (!allowed() || AssistNative.GetForegroundWindow() != fresh.Foreground) return null;
            wrote = paste();
            return wrote ? Tuple.Create(fresh, kept) : null;
        }, CancellationToken.None).ConfigureAwait(false);
        if (before == null) return (false, wrote);
        foreach (var wait in new[] { 150, 250, 400, 700, 1000 })
        {
            await Task.Delay(wait).ConfigureAwait(false);
            var after = await Run(() => Read() is { } seen && SameElement(before.Item1, seen) ? seen.Before : null, CancellationToken.None).ConfigureAwait(false);
            if (after == null) continue;
            // A picture stands as one odd character, such as U+FFFC, or as nothing where the words were.
            var kept = before.Item2.Length > 200 ? before.Item2[^200..] : before.Item2;
            var shown = after.TrimEnd('\uFFFC', '\u0001', '/', ' ', '\r', '\n', '\u200B');
            if (typed is { TypedText.Length: > 0 } ? !after.EndsWith(typed.TypedText, StringComparison.Ordinal) && shown.EndsWith(kept.TrimEnd(), StringComparison.Ordinal) : after.Length > before.Item1.Before.Length) return (true, true);
        }
        // With no words to replace, an editor that shows pictures as nothing looks just as it did.
        return (typed is not { TypedText.Length: > 0 }, true);
    }

    /// <summary>Selects the words a completion replaces, or deletes them where the editor will not select.</summary>
    private static bool Remove(Snapshot fresh, CompletionPlan plan, Func<bool> allowed)
    {
        var words = plan.ExpectedPrefix;
        var range = fresh.Caret.Clone();
        range.MoveEndpointByUnit(TextPatternRangeEndpoint.Start, TextUnit.Character, -new StringInfo(words).LengthInTextElements);
        if (range.GetText(-1) != words)
        {
            // Editors count characters differently, so the exact words are looked for, ending at the caret.
            range = fresh.Caret.Clone();
            range.MoveEndpointByUnit(TextPatternRangeEndpoint.Start, TextUnit.Character, -words.Length);
            range = range.FindText(words, true, false);
        }
        if (range != null && range.GetText(-1) == words &&
            range.CompareEndpoints(TextPatternRangeEndpoint.End, fresh.Caret, TextPatternRangeEndpoint.Start) == 0 && allowed())
        {
            try { range.Select(); } catch (InvalidOperationException) { }
            var selected = ((TextPattern)fresh.Element.GetCurrentPattern(TextPattern.Pattern)).GetSelection();
            if (selected.Length == 1 && selected[0].GetText(words.Length + 2) == words)
                return AssistNative.GetForegroundWindow() == fresh.Foreground && fresh.Element.Current.HasKeyboardFocus && allowed();
        }
        // The selection did not take, so the caret has to be where it was for deleting to be safe.
        var still = Read();
        if (still == null || !Same(fresh, still) || !allowed() ||
            !AssistNative.SendBackspaces(new StringInfo(words).LengthInTextElements, fresh.Foreground)) return false;
        for (var attempt = 0; attempt < 12; attempt++)
        {
            Thread.Sleep(25);
            if (Read() is not { } now || !SameElement(fresh, now)) continue;
            var kept = fresh.Before[..^words.Length];
            if (now.Before.Length >= Math.Min(kept.Length, 40) && now.Before.EndsWith(kept.Length > 40 ? kept[^40..] : kept, StringComparison.Ordinal) && now.After == fresh.After) return true;
        }
        return false;
    }

    private static Written? Verify(Snapshot before, int offset, CompletionPlan plan)
    {
        var after = Read(ContextLimit + plan.InsertText.Length);
        if (after == null || !SameElement(before, after)) return null;
        // The words after the caret stay as they were, apart from ones that came into view.
        var tail = Math.Min(before.After.Length, after.After.Length);
        if (!CompletionTransaction.Equivalent(before.After.AsSpan(0, tail), after.After.AsSpan(0, tail))) return null;
        var end = after.ReachesStart ? after.Before.Length : offset == FarCaret ? offset + plan.InsertText.Length - plan.Range.Length : CaretOffset(after);
        var start = end - after.Before.Length;
        var (verified, _) = CompletionTransaction.Verify(new(offset - before.Before.Length, before.Before), new(start, after.Before), plan);
        return verified == null ? null : new(after, verified, end, after.Before + after.After, start);
    }

    /// <summary>The field as an undo finds it, with the caret counted from the document's start.</summary>
    internal Task<Tuple<Snapshot, CompletionSnapshot>?> CaptureForUndoAsync(int inserted) => Run(() =>
    {
        var fresh = Read(ContextLimit + inserted);
        return fresh == null ? null : Tuple.Create(fresh, new CompletionSnapshot(CaretOffset(fresh) - fresh.Before.Length, fresh.Before));
    }, CancellationToken.None);

    /// <summary>Takes an insertion back by writing what was there before over it.</summary>
    internal async Task<bool> RevertAsync(Snapshot current, CompletionPlan plan, Func<bool>? put)
    {
        // The plan is for the longer window an undo reads, so it is moved to the one a write reads.
        var shift = Math.Max(0, current.Before.Length - ContextLimit);
        if (plan.Range.Start < shift)
        {
            // A long insertion reaches past the ordinary window: select it directly.
            return await Run(() => current.Element.Current.HasKeyboardFocus && Remove(current, plan, () => true) &&
                (plan.InsertText.Length == 0 ? AssistNative.SendBackspaces(1, current.Foreground) : put != null ? put() : AssistNative.SendUnicode(plan.InsertText, current.Foreground))
                ? "done" : null, CancellationToken.None).ConfigureAwait(false) != null;
        }
        if (await CaptureAsync().ConfigureAwait(false) is not { } window || !SameElement(window, current)) return false;
        var moved = plan with { Range = new(window.Before.Length - plan.Range.Length, window.Before.Length) };
        return (await WriteAsync(window, moved, () => true, plan.InsertText.Length == 0 ? null : put).ConfigureAwait(false)).Result != null;
    }

    /// <summary>Puts the keyboard back in the editor after a Lasso window had it.</summary>
    internal Task<Snapshot?> RestoreFocusAsync(Snapshot expected) => Run(() =>
    {
        if (!expected.Element.Current.IsEnabled || expected.Element.Current.IsPassword || !AssistNative.SetForegroundWindow(expected.Foreground)) return null;
        for (var attempt = 0; attempt < 10; attempt++)
        {
            if (AssistNative.GetForegroundWindow() == expected.Foreground) break;
            Thread.Sleep(20);
        }
        if (!expected.Element.Current.HasKeyboardFocus) expected.Element.SetFocus();
        return Read() is { } fresh && Same(expected, fresh) ? fresh : null;
    }, CancellationToken.None);

    /// <summary>Writes a linked phrase over with another source's words, wherever in the document it is.</summary>
    internal async Task<(string Document, TextRange Range)?> SwapAsync(TextAnchor anchor, Func<string, string, string> words, Func<string, Func<bool>?> put)
    {
        var target = await Run(() =>
        {
            var element = Focused(out var foreground, out _);
            if (element == null || !element.TryGetCurrentPattern(TextPattern.Pattern, out var raw)) return null;
            var document = ((TextPattern)raw).DocumentRange;
            var text = document.GetText(LongestDocument + 1);
            if (text.Length > LongestDocument || TextAnchorResolver.Resolve(anchor, text) is not { IsResolved: true } found) return null;
            var chosen = words(text[found.Range.Start..found.Range.End], text[..found.Range.Start]);
            if (chosen.Length == 0 || !CompletionTransaction.IsWellFormed(chosen)) return null;
            var after = text[..found.Range.Start] + chosen + text[found.Range.End..];
            if (after == text) return new Swapped(after, found.Range, true, foreground);
            if (Range(document, text, found.Range) is not { } range) return null;
            range.Select();
            var selected = ((TextPattern)raw).GetSelection();
            if (selected.Length != 1 || selected[0].GetText(-1) != anchor.Text || AssistNative.GetForegroundWindow() != foreground) return null;
            var paste = put(chosen);
            return (paste != null ? paste() : AssistNative.SendUnicode(chosen, foreground)) ? new Swapped(after, new(found.Range.Start, found.Range.Start + chosen.Length), false, foreground) : null;
        }, CancellationToken.None).ConfigureAwait(false);
        if (target == null) return null;
        if (target.Done) return (target.Document, target.Range);
        for (var attempt = 0; attempt < 8; attempt++)
        {
            await Task.Delay(100).ConfigureAwait(false);
            var now = await Run(() => Focused(out _, out _) is { } element && element.TryGetCurrentPattern(TextPattern.Pattern, out var raw)
                ? ((TextPattern)raw).DocumentRange.GetText(LongestDocument + 1) : null, CancellationToken.None).ConfigureAwait(false);
            if (now != null && CompletionTransaction.Equivalent(now, target.Document)) return (target.Document, target.Range);
        }
        return null;
    }
    private sealed record Swapped(string Document, TextRange Range, bool Done, IntPtr Foreground);

    // MARK: Highlights

    /// <summary>What a look at the focused document found: the phrases in view, the ones whose words are gone, and its text.</summary>
    internal sealed record Scan(IntPtr Foreground, Located[] Found, HashSet<string> Missing, string Text);

    /// <summary>Where phrases stand in the focused document. Ones that cannot be told apart from a twin are left out.</summary>
    internal Task<Scan?> LocateAsync(IReadOnlyList<(string Id, TextAnchor Anchor)> phrases, CancellationToken token = default) => Run(() =>
    {
        var element = Focused(out var foreground, out _);
        if (element == null || phrases.Count == 0 || !element.TryGetCurrentPattern(TextPattern.Pattern, out var raw)) return null;
        var document = ((TextPattern)raw).DocumentRange;
        var own = document.GetText(LongestDocument + 1);
        if (own.Length > LongestDocument) return null;
        // Editors and files break lines differently. Swapped one for one, positions stay the editor's.
        static string Clean(string text) => text.Replace('\r', '\n').Replace('\u2028', '\n').Replace('\u2029', '\n');
        var text = Clean(own);
        var found = new List<Located>();
        var missing = new HashSet<string>();
        var view = element.Current.BoundingRectangle;
        foreach (var (id, anchor) in phrases)
        {
            if (found.Count == 160 || token.IsCancellationRequested) break;
            var resolved = TextAnchorResolver.Resolve(new(Clean(anchor.Text), Clean(anchor.PrefixContext), Clean(anchor.SuffixContext), anchor.ApproximateOffset), text);
            if (resolved.Failure == AnchorFailure.TextMissing) missing.Add(id);
            if (!resolved.IsResolved || Range(document, own, resolved.Range) is not { } range) continue;
            var bounds = range.GetBoundingRectangles().Select(rect => { rect.Intersect(view); return rect; })
                .Where(rect => !rect.IsEmpty && rect.Width > 1 && rect.Height > 3 && double.IsFinite(rect.X) && double.IsFinite(rect.Y)).ToArray();
            if (bounds.Length > 0) found.Add(new(id, resolved.Range, bounds, anchor.Text));
        }
        return AssistNative.GetForegroundWindow() == foreground && element.Current.HasKeyboardFocus ? new Scan(foreground, [.. found], missing, text) : null;
    }, token, highlightWork);

    /// <summary>The address of the page a browser shows, from the page itself.</summary>
    internal Task<string?> PageAddressAsync() => Run(() =>
    {
        var element = AutomationElement.FocusedElement;
        for (var depth = 0; depth < 40 && element != null; depth++)
        {
            if (element.Current.ControlType == ControlType.Document && element.TryGetCurrentPattern(ValuePattern.Pattern, out var raw) && ((ValuePattern)raw).Current.Value is { Length: > 0 } address) return address;
            element = TreeWalker.ControlViewWalker.GetParent(element);
        }
        return null;
    }, CancellationToken.None, highlightWork);

    /// <summary>The field with room for a long paste before the caret, and where its window of text starts in the document.</summary>
    internal Task<Tuple<Snapshot, int>?> CapturePasteAsync(int length) => Run(() =>
        Read(ContextLimit + Math.Min(length, 20_000)) is { } field ? Tuple.Create(field, CaretOffset(field) - field.Before.Length) : null, CancellationToken.None);

    /// <summary>The focused document's whole text, and the part of it that is selected.</summary>
    internal Task<Tuple<string, TextRange?>?> SelectionAsync() => Run(() =>
    {
        if (Focused(out _, out _) is not { } element || !element.TryGetCurrentPattern(TextPattern.Pattern, out var raw)) return null;
        var pattern = (TextPattern)raw;
        var text = pattern.DocumentRange.GetText(LongestDocument + 1);
        if (text.Length > LongestDocument) return null;
        TextRange? selected = null;
        if (pattern.GetSelection() is [var selection] && selection.GetText(LongestDocument) is { Length: > 0 } words)
        {
            var before = pattern.DocumentRange;
            before.MoveEndpointByRange(TextPatternRangeEndpoint.End, selection, TextPatternRangeEndpoint.Start);
            var start = before.GetText(LongestDocument + 1).Length;
            if (start + words.Length <= text.Length && string.CompareOrdinal(text, start, words, 0, words.Length) == 0) selected = new(start, start + words.Length);
        }
        return Tuple.Create(text, selected);
    }, CancellationToken.None, highlightWork);

    /// <summary>The live range of part of a document's text. Editors count characters differently, so it is checked against the words.</summary>
    private static TextPatternRange? Range(TextPatternRange document, string text, TextRange wanted)
    {
        var words = text[wanted.Start..wanted.End];
        // The nth time the words appear, which every editor agrees on.
        var search = document.Clone();
        for (int index = text.IndexOf(words, StringComparison.Ordinal), seen = 0; index >= 0 && index <= wanted.Start && seen < 400; seen++)
        {
            var match = search.FindText(words, false, false);
            if (match == null) break;
            if (index == wanted.Start) { if (match.GetText(-1) == words) return match; break; }
            index = text.IndexOf(words, index + words.Length, StringComparison.Ordinal);
            search.MoveEndpointByRange(TextPatternRangeEndpoint.Start, match, TextPatternRangeEndpoint.End);
        }
        // Words over a line break cannot be searched for in some editors.
        var counted = document.Clone();
        counted.MoveEndpointByRange(TextPatternRangeEndpoint.End, document, TextPatternRangeEndpoint.Start);
        if (counted.Move(TextUnit.Character, wanted.Start) != wanted.Start && wanted.Start > 0) return null;
        counted.MoveEndpointByRange(TextPatternRangeEndpoint.End, counted, TextPatternRangeEndpoint.Start);
        counted.MoveEndpointByUnit(TextPatternRangeEndpoint.End, TextUnit.Character, wanted.Length);
        return counted.GetText(-1) == words ? counted : null;
    }

    public void Dispose()
    {
        if (disposed) return;
        disposed = true;
        // A stuck app may hold a call for ever, so the threads are left to end by themselves.
        work.CompleteAdding();
        highlightWork.CompleteAdding();
    }
}
