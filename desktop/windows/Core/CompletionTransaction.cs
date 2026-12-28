using System;
using System.Linq;
using System.Text.RegularExpressions;

namespace Lasso.Windows.Core;

public enum CompletionFailure { None, HostChanged, PrefixMismatch, RangeOutOfBounds, OutsideRangeModified, InsertionMissing }

/// <summary>An edit to the text before the caret: what is rewritten, what it must hold first, and what replaces it.</summary>
public sealed record CompletionPlan(TextRange Range, string ExpectedPrefix, string InsertText, TextRange? SourceRange = null)
{
    /// <summary>The source's own words within <see cref="InsertText"/>, without spacing kept around the edit.</summary>
    public TextRange Content => SourceRange ?? new(0, InsertText.Length);
}

/// <summary>The exact typed fragment a suggestion takes the place of.</summary>
public sealed record CompletionReplacement(int Start, string ExpectedText, string PreservedSuffix = "")
{
    private static readonly Regex TerminalNumberPattern = new(
        @"(?:[$€£¥]\s*)?[+−-]?(?:\d+(?:[.,]\d*)?|[.,]\d+)(?:[eE][+-]?\d*)?%?$", RegexOptions.CultureInvariant | RegexOptions.Compiled);

    public string TypedText => ExpectedText[..^PreservedSuffix.Length];

    public static CompletionReplacement? Capture(int? start, int? end, string text, string? expectedText = null,
        bool replacingSpaces = false)
    {
        if (start is not int from || end is not int to || from < 0 || from > to || to > text.Length ||
            !IsScalarBoundary(from, text) || !IsScalarBoundary(to, text)) return null;
        var fragment = text[from..to];
        var suffix = text[to..];
        var blank = string.IsNullOrWhiteSpace(fragment);
        var onlySpaces = fragment.All(IsInlineSpace);
        if (!(from == to || !blank || (replacingSpaces && onlySpaces))) return null;
        if (expectedText != null && expectedText != fragment) return null;
        return suffix.All(IsInlineSpace) ? new(from, fragment + suffix, suffix) : null;
    }

    /// <summary>The typed span when it spells the start of what Tab writes, in any case.</summary>
    public static CompletionReplacement? TypedSpelling(int? start, int? end, string text, string insert)
    {
        if (Capture(start, end, text) is not { } replacement) return null;
        var typed = replacement.TypedText.Trim();
        return typed.Length > 0 && insert.StartsWith(typed, StringComparison.OrdinalIgnoreCase) ? replacement : null;
    }

    public static CompletionReplacement? TerminalNumber(string text)
    {
        var end = text.Length;
        while (end > 0 && char.IsWhiteSpace(text[end - 1]) && text[end - 1] is not ('\n' or '\r')) end--;
        var match = TerminalNumberPattern.Match(text[..end]);
        // $ also matches before a final line break, which is not the end of what was typed.
        return match.Success && match.Index + match.Length == end ? Capture(match.Index, end, text) : null;
    }

    internal static bool IsScalarBoundary(int offset, string text) => offset >= 0 && offset <= text.Length &&
        (offset == 0 || offset == text.Length || !char.IsHighSurrogate(text[offset - 1]) || !char.IsLowSurrogate(text[offset]));

    /// <summary>A space within a line: a line break ends what a suggestion may replace.</summary>
    private static bool IsInlineSpace(char unit) => char.IsWhiteSpace(unit) &&
        unit is not ('\n' or '\r' or '\u000B' or '\u000C' or '\u0085' or '\u2028' or '\u2029');
}

/// <summary>The bounded window of text ending at the caret, placed in the document by its absolute start.</summary>
public sealed record CompletionSnapshot(int DocumentStart, string Text)
{
    public int DocumentEnd => DocumentStart + Text.Length;
}

public sealed record VerifiedCompletion(TextRange SnapshotRange, TextRange DocumentRange);

/// <summary>
/// Accepting a completion as a checked text edit. Every stage is pure.
/// Mirrors desktop/CompletionTransaction.swift.
/// </summary>
public static class CompletionTransaction
{
    /// <summary>Hosts swap ordinary and no-break spaces, and line break characters, without the text changing.</summary>
    private static char Canonical(char unit) => unit switch
    {
        '\u00A0' or '\u2007' or '\u202F' => ' ',
        '\r' or '\u2028' or '\u2029' => '\n',
        _ => unit,
    };

    public static bool Equivalent(ReadOnlySpan<char> left, ReadOnlySpan<char> right)
    {
        if (left.Length != right.Length) return false;
        for (var i = 0; i < left.Length; i++) if (Canonical(left[i]) != Canonical(right[i])) return false;
        return true;
    }

    public static CompletionPlan? Plan(string document, string insertText, CompletionReplacement? replacement = null,
        bool separateInsertion = false)
    {
        var caret = document.Length;
        if (replacement != null)
        {
            if (replacement.Start < 0 || replacement.Start > caret ||
                !CompletionReplacement.IsScalarBoundary(replacement.Start, document)) return null;
            if (!string.Equals(document[replacement.Start..], replacement.ExpectedText, StringComparison.Ordinal)) return null;
            var joiner = replacement.ExpectedText.Length == 0 && separateInsertion ? Separator(document, insertText) : "";
            return new(new(replacement.Start, caret), replacement.ExpectedText,
                joiner + insertText + replacement.PreservedSuffix, new(joiner.Length, joiner.Length + insertText.Length));
        }
        var length = ReplaceableLength(document, insertText);
        return new(new(caret - length, caret), document[(caret - length)..], insertText);
    }

    /// <summary>
    /// How much before the caret a completion may rewrite: the run that already spells its start,
    /// or the single word being typed when that begins one of its words. Never anything else.
    /// </summary>
    public static int ReplaceableLength(string typed, string insertText)
    {
        for (var length = Math.Min(typed.Length, insertText.Length); length > 0; length--)
            if (typed.AsSpan(typed.Length - length).Equals(insertText.AsSpan(0, length), StringComparison.OrdinalIgnoreCase))
                return length;
        var start = typed.Length;
        while (start > 0 && !IsWordBreak(typed[start - 1])) start--;
        var word = typed[start..];
        return word.Length > 0 && word.Length <= insertText.Length && BeginsAWordOf(insertText, word) ? word.Length : 0;
    }

    private static bool IsWordBreak(char unit) => Canonical(unit) is ' ' or '\n' or '\t';

    private static bool BeginsAWordOf(string insertText, string typedWord)
    {
        for (int start = 0, index = 0; index <= insertText.Length; index++)
        {
            if (index < insertText.Length && !IsWordBreak(insertText[index])) continue;
            if (index - start >= typedWord.Length &&
                insertText.AsSpan(start, typedWord.Length).Equals(typedWord, StringComparison.OrdinalIgnoreCase)) return true;
            start = index + 1;
        }
        return false;
    }

    private static string Separator(string before, string text)
    {
        if (before.Length == 0 || text.Length == 0) return "";
        char last = before[^1], first = text[0];
        return char.IsWhiteSpace(last) || char.IsWhiteSpace(first) || "([{“\"".Contains(last) || ",.;:!?)]}".Contains(first)
            ? "" : " ";
    }

    /// <summary>The range must still hold what was expected, and the caret must still sit at its end.</summary>
    public static CompletionFailure Validate(CompletionPlan plan, string document)
    {
        if (plan.Range.Start < 0 || plan.Range.End > document.Length) return CompletionFailure.RangeOutOfBounds;
        if (plan.Range.End != document.Length) return CompletionFailure.PrefixMismatch;
        return document[plan.Range.Start..plan.Range.End] == plan.ExpectedPrefix
            ? CompletionFailure.None : CompletionFailure.PrefixMismatch;
    }

    /// <summary>
    /// Proves the host made the intended edit and no other. Both snapshots are moving windows that
    /// end at the caret, so they are compared where they overlap in the document.
    /// </summary>
    public static (VerifiedCompletion? Verified, CompletionFailure Failure) Verify(CompletionSnapshot before,
        CompletionSnapshot after, CompletionPlan plan)
    {
        var failure = Validate(plan, before.Text);
        if (failure != CompletionFailure.None) return (null, failure);
        if (before.DocumentStart < 0 || after.DocumentStart < 0) return (null, CompletionFailure.RangeOutOfBounds);
        var delta = plan.InsertText.Length - plan.Range.Length;
        var editStart = before.DocumentStart + plan.Range.Start;
        var final = new TextRange(editStart, editStart + plan.InsertText.Length);
        if (after.DocumentEnd != before.DocumentEnd + delta) return (null, CompletionFailure.OutsideRangeModified);
        var local = new TextRange(final.Start - after.DocumentStart, final.End - after.DocumentStart);
        if (local.Start < 0 || local.End > after.Text.Length) return (null, CompletionFailure.RangeOutOfBounds);
        if (!Equivalent(after.Text.AsSpan(local.Start, local.Length), plan.InsertText)) return (null, CompletionFailure.InsertionMissing);
        var overlapStart = Math.Max(before.DocumentStart, after.DocumentStart);
        var overlapEnd = Math.Min(editStart, Math.Min(before.DocumentEnd, after.DocumentEnd));
        if (overlapStart < overlapEnd && !Equivalent(
                before.Text.AsSpan(overlapStart - before.DocumentStart, overlapEnd - overlapStart),
                after.Text.AsSpan(overlapStart - after.DocumentStart, overlapEnd - overlapStart)))
            return (null, CompletionFailure.OutsideRangeModified);
        return (new(local, final), CompletionFailure.None);
    }

    /// <summary>Malformed UTF-16 is never typed into another app.</summary>
    public static bool IsWellFormed(string text)
    {
        for (var i = 0; i < text.Length; i++)
        {
            if (char.IsHighSurrogate(text[i])) { if (++i >= text.Length || !char.IsLowSurrogate(text[i])) return false; }
            else if (char.IsLowSurrogate(text[i])) return false;
        }
        return true;
    }
}

/// <summary>Lasso's last verified insertion, which Ctrl+Z takes back. Mirrors desktop/InsertionUndo.swift.</summary>
public sealed record AcceptedInsertion(string Editor, int Caret, string Inserted, string Replaced)
{
    public string? ShareToken { get; init; }
    public string? ReferenceId { get; init; }
    /// <summary>The highlights of an AI writer's answer after its first.</summary>
    public string[] FurtherReferenceIds { get; init; } = [];
    /// <summary>Words chosen in the passage picker: Ctrl+Z keeps them and takes back only their link.</summary>
    public bool KeepsText { get; init; }

    /// <summary>Puts back what was typed, or null once the inserted text is no longer the last change in the field.</summary>
    public CompletionPlan? RevertPlan(CompletionSnapshot current)
    {
        if (current.DocumentEnd != Caret || Inserted.Length == 0 || current.Text.Length < Inserted.Length) return null;
        var start = current.Text.Length - Inserted.Length;
        var tail = current.Text[start..];
        return CompletionTransaction.Equivalent(tail, Inserted) ? new(new(start, current.Text.Length), tail, Replaced) : null;
    }

    /// <summary>Writes the inserted words again as plain text, which drops a hyperlink and keeps the words.</summary>
    public CompletionPlan? UnlinkPlan(CompletionSnapshot current) =>
        RevertPlan(current) is { } plan ? plan with { InsertText = plan.ExpectedPrefix } : null;
}
