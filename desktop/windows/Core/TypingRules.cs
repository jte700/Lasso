using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.RegularExpressions;

namespace Lasso.Windows.Core;

/// <summary>
/// The case an accepted suggestion is written in: a title or a heading in capitals is lowered in the
/// middle of a sentence, while acronyms, mixed case and words with digits keep their form.
/// Mirrors desktop/InsertionCasing.swift.
/// </summary>
public static class InsertionCasing
{
    public static string Match(string insertion, string typed, string before)
    {
        if (typed.Length == 0) return insertion;
        var typedLetters = typed.Where(char.IsLetter).ToArray();
        var heading = IsHeadingInCapitals(insertion) && !(typedLetters.Length > 1 && !typedLetters.Any(char.IsLower));
        var label = heading ? string.Join(' ', insertion.Split(' ').Select(TitleCased)) : insertion;
        if (typed != typed.ToLowerInvariant()) return CapitalizeLeadingWord(label, typed);
        var preceding = before.Trim();
        if (preceding.Length == 0 || ".!?:".Contains(preceding[^1])) return label;
        return string.Join(' ', (heading ? insertion : label).Split(' ').Select(word => heading
            ? word.Any(char.IsDigit) ? word : word.ToLowerInvariant() : LowerIfPlainTitleCase(word)));
    }

    public static bool IsHeadingInCapitals(string text)
    {
        var letters = text.Where(char.IsLetter).ToArray();
        if (letters.Length <= 1 || letters.Any(char.IsLower)) return false;
        var lengths = text.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries)
            .Select(word => word.Count(char.IsLetter)).Where(count => count > 0).ToArray();
        return lengths.Any(count => count >= 7) || (lengths.Length > 1 && lengths.Any(count => count >= 5));
    }

    private static string TitleCased(string word)
    {
        if (word.Any(char.IsDigit)) return word;
        var first = word.ToList().FindIndex(char.IsLetter);
        return first < 0 ? word : word[..first] + char.ToUpperInvariant(word[first]) + word[(first + 1)..].ToLowerInvariant();
    }

    private static bool IsPlain(string rest) => rest.All(unit => char.IsLower(unit) || unit is '\'' or '-');

    private static string LowerIfPlainTitleCase(string word) => word.Length > 1 && char.IsUpper(word[0]) && IsPlain(word[1..])
        ? char.ToLowerInvariant(word[0]) + word[1..] : word;

    private static string CapitalizeLeadingWord(string text, string typed)
    {
        if (!char.IsUpper(typed[0]) || text.Length == 0 || !char.IsLower(text[0])) return text;
        var end = text.IndexOf(' ');
        return IsPlain(end < 0 ? text[1..] : text[1..end]) ? char.ToUpperInvariant(text[0]) + text[1..] : text;
    }
}

/// <summary>
/// Escape closes the card for the word being typed, not for the app or the rest of the sentence.
/// Mirrors desktop/EscapeQuiet.swift.
/// </summary>
public sealed class EscapeQuiet
{
    private string? before;
    private string word = "";
    private bool throughSentence;

    public bool IsHolding => before != null;

    public void Escaped(string text, bool throughSentence = false)
    {
        this.throughSentence = throughSentence;
        var start = throughSentence ? SentenceStart(text) : WordStart(text);
        before = text[..start];
        word = throughSentence ? FirstWord(text[start..].TrimStart()) : text[start..];
    }

    public void Clear() { before = null; word = ""; throughSentence = false; }

    /// <summary>Whether the card stays closed for <paramref name="text"/>, ending the hold once typing moves on.</summary>
    public bool Holds(string text)
    {
        if (before == null) return false;
        if (text.StartsWith(before, StringComparison.Ordinal) && StillHolds(text[before.Length..])) return true;
        Clear();
        return false;
    }

    private bool StillHolds(string written)
    {
        if (throughSentence)
        {
            var opening = written.TrimStart();
            return SentenceStart(written) == 0 && word.Length > 0 && opening.Length > 0 && Overlap(opening);
        }
        if (written.Any(TypedAhead.IsNewline)) return false;
        if (word.Length == 0) return written.All(char.IsWhiteSpace);
        var current = FirstWord(written);
        return current.Length > 0 && written[current.Length..].All(char.IsWhiteSpace) && Overlap(current);
    }

    private bool Overlap(string text) => text.StartsWith(word, StringComparison.Ordinal) || word.StartsWith(text, StringComparison.Ordinal);
    private static string FirstWord(string text) => new(text.TakeWhile(unit => !char.IsWhiteSpace(unit)).ToArray());

    public static int WordStart(string text)
    {
        var index = text.Length;
        while (index > 0 && !char.IsWhiteSpace(text[index - 1])) index--;
        return index;
    }

    /// <summary>After the last line break, or the last full stop, question or exclamation mark that a space follows.</summary>
    public static int SentenceStart(string text)
    {
        for (var index = text.Length - 1; index >= 0; index--)
        {
            if (TypedAhead.IsNewline(text[index])) return index + 1;
            if (".!?".Contains(text[index]) && index + 1 < text.Length && char.IsWhiteSpace(text[index + 1])) return index + 1;
        }
        return 0;
    }
}

/// <summary>
/// Letters typed on after a list was found: the card keeps the suggestions that still spell
/// everything typed, so the list follows fast typing at once. Mirrors desktop/TypedAhead.swift.
/// </summary>
public static class TypedAhead
{
    public static bool IsNewline(char unit) => unit is '\n' or '\r' or '\u000B' or '\u000C' or '\u0085' or '\u2028' or '\u2029';

    public static string? TypedOn(string answered, string current)
    {
        if (current.Length <= answered.Length || !current.StartsWith(answered, StringComparison.Ordinal)) return null;
        var typed = current[answered.Length..];
        return typed.Any(IsNewline) ? null : typed;
    }

    public static CompletionReplacement? Carry(CompletionReplacement? replacement, string insert, string typed)
    {
        if (replacement == null) return null;
        var span = replacement.ExpectedText + typed;
        var spelled = span.TrimEnd(' ', '\t');
        return !string.IsNullOrWhiteSpace(spelled) && insert.StartsWith(spelled, StringComparison.OrdinalIgnoreCase)
            ? new(replacement.Start, span, span[spelled.Length..]) : null;
    }
}

/// <summary>The field as a key should have left it, known without waiting to read it. Mirrors desktop/ShadowText.swift.</summary>
public static class ShadowText
{
    public readonly record struct Edit(string? Insert)
    {
        public bool DeletesBackward => Insert == null;
    }

    public static Edit? For(int key, KeyModifiers modifiers, string? characters)
    {
        if ((modifiers & ~KeyModifiers.Shift) != 0) return null;
        if (key == KeyCodes.Back) return new(null);
        if (string.IsNullOrEmpty(characters) || characters.Any(char.IsControl)) return null;
        return characters.Length == 1 || (characters.Length == 2 && char.IsSurrogatePair(characters, 0)) ? new(characters) : null;
    }

    /// <summary><paramref name="before"/> is the text up to the caret, or null when the edit cannot be known.</summary>
    public static string? Apply(Edit edit, string before)
    {
        if (!edit.DeletesBackward) return before + edit.Insert;
        if (before.Length == 0) return null;
        // An emoji or an accented letter built of several units goes in one Backspace in some editors and not in others.
        var elements = System.Globalization.StringInfo.ParseCombiningCharacters(before);
        return before.Length - elements[^1] == 1 ? before[..^1] : null;
    }
}

/// <summary>Some of a line's words, chosen on the card before Tab. Mirrors desktop/AssistWordChoice.swift.</summary>
public sealed record WordChoice
{
    public const int MinimumWords = 4;
    public string Text { get; }
    public IReadOnlyList<TextRange> Words { get; }
    /// <summary>Word boundaries: 0 is before the first word, Words.Count after the last.</summary>
    public int Anchor { get; private init; }
    public int Caret { get; private init; }

    private WordChoice(string text, IReadOnlyList<TextRange> words) { Text = text; Words = words; }

    public static bool Offers(string text, string path = "")
    {
        var line = text.Trim();
        return !path.EndsWith(".pptx", StringComparison.OrdinalIgnoreCase) && !line.Any(TypedAhead.IsNewline)
            && WordsIn(line).Count >= MinimumWords;
    }

    public static WordChoice? Open(string text, bool movingStart = false)
    {
        if (!Offers(text)) return null;
        var words = WordsIn(text);
        return new(text, words) { Anchor = movingStart ? words.Count : 0, Caret = movingStart ? 0 : words.Count };
    }

    public static IReadOnlyList<TextRange> WordsIn(string text) =>
        Regex.Matches(text, @"\S+").Select(match => new TextRange(match.Index, match.Index + match.Length)).ToArray();

    public TextRange Selection => new(Math.Min(Anchor, Caret), Math.Max(Anchor, Caret));
    public bool IsWhole => Selection == new TextRange(0, Words.Count);
    public bool StartsMidLine => Selection.Start > 0;
    public int CaretOffset => Caret < Words.Count ? Words[Caret].Start : Words.Count > 0 ? Words[^1].End : 0;

    public WordChoice Move(bool forward, bool selecting, bool toEnd = false)
    {
        var caret = toEnd ? forward ? Words.Count : 0
            : !selecting && !Selection.IsEmpty ? forward ? Selection.End : Selection.Start
            : Math.Clamp(Caret + (forward ? 1 : -1), 0, Words.Count);
        return this with { Caret = caret, Anchor = selecting ? Anchor : caret };
    }

    /// <summary>A click or drag from one word to another selects both and every word between.</summary>
    public WordChoice Select(int first, int last)
    {
        first = Math.Clamp(first, 0, Words.Count - 1);
        last = Math.Clamp(last, 0, Words.Count - 1);
        return this with { Anchor = first <= last ? first : first + 1, Caret = first <= last ? last + 1 : last };
    }

    /// <summary>A cut that stops before the line's end leaves off the comma, semicolon or colon that led on.</summary>
    public TextRange? ChosenRange
    {
        get
        {
            if (Selection.IsEmpty) return null;
            var last = Words[Selection.End - 1];
            var end = last.End;
            if (Selection.End < Words.Count) while (end - 1 > last.Start && ",;:".Contains(Text[end - 1])) end--;
            return new(Words[Selection.Start].Start, end);
        }
    }

    public string? ChosenText => ChosenRange is not { } range ? null
        : IsWhole ? Text : Text[(Selection.Start == 0 ? 0 : range.Start)..range.End];
}

/// <summary>Accepting the card by saying "tab" while dictating. Mirrors desktop/SpokenAccept.swift.</summary>
public static class SpokenAccept
{
    private const int MaximumSpokenLength = 16, MatchedContext = 48, MinimumContext = 12;
    private static readonly Regex EndingCommand = new(
        "[ \u00A0\u2007\u202F.,;:!?]*(?<![\\p{L}\\p{N}_])tab(?:[ \u00A0]+key)?[ \u00A0\u2007\u202F.,;:!?]*\\z|[ \u00A0]*\\t[ \u00A0]*\\z",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
    private static readonly Regex PauseMark = new("[\\p{L}\\p{N}]([.,;:!?][ \u00A0]*)\\z", RegexOptions.CultureInvariant);

    public static int? CommandLength(string text)
    {
        var match = EndingCommand.Match(text);
        return match.Success && match.Length is > 0 and <= MaximumSpokenLength ? match.Length : null;
    }

    /// <summary>Units at the end of <paramref name="current"/> that are the command, when the words before it end as the card's do.</summary>
    public static int? SpokenLength(string card, string current)
    {
        if (CommandLength(current) is not int longest) return null;
        var wanted = Math.Min(card.Length, MatchedContext);
        if (wanted == 0) return null;
        for (var length = longest; length > 0; length--)
        {
            var before = current.AsSpan(0, current.Length - length);
            var overlap = Math.Min(wanted, before.Length);
            if (overlap >= Math.Min(wanted, MinimumContext) &&
                CompletionTransaction.Equivalent(before[^overlap..], card.AsSpan(card.Length - overlap))) return length;
            // The spacing and marks found with the command may be the card's own.
            if (!" \u00A0\u2007\u202F.,;:!?".Contains(current[current.Length - length])) return null;
        }
        return null;
    }

    /// <summary>The length of the mark dictation puts at a pause ("Other revenue."), with any spacing after it.</summary>
    public static int PauseMarkLength(string text) => PauseMark.Match(text) is { Success: true } match ? match.Groups[1].Length : 0;

    /// <summary>The edit Tab would have made on the card's text, stretched over what was written after it.</summary>
    public static CompletionPlan? Plan(CompletionPlan planned, string card, string current, int spokenLength, string kept = "")
    {
        if (planned.Range.End != card.Length || spokenLength < 0) return null;
        var start = current.Length - spokenLength - planned.Range.Length;
        if (start < 0) return null;
        var replaced = current[start..];
        if (!CompletionTransaction.Equivalent(replaced.AsSpan(0, planned.ExpectedPrefix.Length), planned.ExpectedPrefix)) return null;
        var source = planned.SourceRange ?? (kept.Length == 0 ? (TextRange?)null : new TextRange(0, planned.InsertText.Length));
        return new(new(start, current.Length), replaced, planned.InsertText + kept, source);
    }
}
