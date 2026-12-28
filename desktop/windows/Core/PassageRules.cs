using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Lasso.Windows.Core;

public sealed record PassagePlace(TextRange Range, string Kind, double? Time, int? Number, string? Title);

/// <summary>The typed words that found a passage, by where they stand from the end of the text.</summary>
public sealed record PassageTrigger(int FromEnd, int Length, string Text)
{
    public TextRange? Range(string before)
    {
        var start = before.Length - FromEnd;
        return start >= 0 && Length > 0 && start + Length <= before.Length && before.Substring(start, Length) == Text ? new(start, start + Length) : null;
    }
}

/// <summary>The passage picker's document and what highlighting part of it inserts. Mirrors desktop/PassageDocument.swift.</summary>
public sealed record PassageDocument(string Name, string Kind, string Text, TextRange[] Decorations, TextRange[] Headings, PassagePlace[] Places,
    bool JoinsLines, TextRange? Selection, string? Unavailable, bool Truncated, string? LocalPath, PassageTrigger? Trigger)
{
    public static PassageDocument? Parse(JsonElement root)
    {
        var json = root.Get("document");
        if (!json.IsObject()) return null;
        var text = json.Str("text") ?? "";
        TextRange? Range(JsonElement range) => range.Int("start") is >= 0 and var start && range.Int("end") is { } end && end >= start && end <= text.Length ? new(start, end) : null;
        TextRange[] Ranges(string name) => json.Items(name).Select(Range).OfType<TextRange>().ToArray();
        var trigger = json.Get("selection").Get("trigger");
        return new(json.Str("name") ?? "", json.Str("kind") ?? "text", text, Ranges("decorations"), Ranges("headings"),
            json.Items("places").Where(place => Range(place) != null).Select(place => new PassagePlace(Range(place)!.Value, place.Str("kind") ?? "", place.Num("time"), place.Int("number"), place.Str("title"))).ToArray(),
            json.Str("lineBreaks") == "space", Range(json.Get("selection")) is { IsEmpty: false } selection ? selection : null, json.Str("unavailable"), json.Bool("truncated") == true,
            json.Str("localPath"), trigger.Int("fromEnd") is { } fromEnd && trigger.Int("length") is { } length && trigger.Str("text") is { } typed ? new(fromEnd, length, typed) : null);
    }

    private IEnumerable<PassagePlace> In(TextRange selected) => Places.Where(place => place.Range.Start < selected.End && place.Range.End > selected.Start);

    /// <summary>The highlighted words as they are inserted, without labels the picker added and with wrapped lines joined.</summary>
    public string Inserted(TextRange selected)
    {
        var range = new TextRange(Math.Clamp(selected.Start, 0, Text.Length), Math.Clamp(selected.End, 0, Text.Length));
        if (range.IsEmpty) return "";
        var kept = new StringBuilder();
        var at = range.Start;
        foreach (var label in Decorations.OrderBy(label => label.Start))
        {
            int start = Math.Max(label.Start, range.Start), end = Math.Min(label.End, range.End);
            if (end <= start || start < at) continue;
            kept.Append(Text, at, start - at);
            at = end;
        }
        kept.Append(Text, at, range.End - at);
        var lines = kept.ToString().Split('\n').Select(line => line.Trim());
        return (JoinsLines ? string.Join(' ', lines.Where(line => line.Length > 0)) : string.Join('\n', lines)).Trim();
    }

    public double? Time(TextRange selected) => Kind == "video" ? In(selected).FirstOrDefault()?.Time : null;

    public string? Citation(TextRange selected)
    {
        if (Name.Length == 0) return null;
        var covered = In(selected).ToArray();
        var numbers = covered.Select(place => place.Number).OfType<int>();
        var where = Kind switch
        {
            "video" => covered.FirstOrDefault()?.Time is { } time ? PredictionParser.TimeLabel(time) : null,
            "slides" => Numbered("slide", numbers), "pdf" => Numbered("page", numbers), "text" => Numbered("line", numbers, listed: false),
            "word" => covered.FirstOrDefault()?.Title, _ => null,
        };
        return $"({Name}{(where == null ? "" : ", " + where)})";
    }

    /// <summary>A time as a player shows it: 0:02, 12:40, 1:02:03.</summary>
    public static string Clock(double seconds)
    {
        var whole = Math.Max(0, (int)Math.Floor(seconds));
        return whole >= 3600 ? $"{whole / 3600}:{whole % 3600 / 60:00}:{whole % 60:00}" : $"{whole / 60}:{whole % 60:00}";
    }

    public static string? Numbered(string noun, IEnumerable<int> numbers, bool listed = true)
    {
        var distinct = numbers.Distinct().Order().ToArray();
        if (distinct.Length == 0) return null;
        if (distinct.Length == 1) return $"{noun} {distinct[0]}";
        return distinct[^1] - distinct[0] == distinct.Length - 1 || !listed ? $"{noun}s {distinct[0]}–{distinct[^1]}" : $"{noun}s {string.Join(", ", distinct)}";
    }
}

/// <summary>How highlighted words join what was typed. Mirrors PassageInsertion.</summary>
public static partial class PassageInsertion
{
    private const int MaxTypedWords = 12, MinimumStem = 4;
    private const string OpeningMarks = "\"“„'‘([{";
    [GeneratedRegex(@"[\p{L}\p{N}]+(?:['’\-][\p{L}\p{N}]+)*")] private static partial Regex Word();

    public static (string Text, TextRange Replaced)? Plan(string body, string? citation, bool quoted, string before, PassageTrigger? trigger = null)
    {
        var trimmed = body.Trim();
        if (trimmed.Length == 0) return null;
        var quote = quoted && citation != null;
        var inserted = (quote ? $"\"{trimmed}\"" : trimmed) + (citation == null ? "" : " " + citation);
        if ((Overlap(trimmed, before) ?? trigger?.Range(before)) is { } overlap)
        {
            // A quote opened before the words is the one this quote begins with.
            if (quote && overlap.Start > 0 && OpeningMarks.Contains(before[overlap.Start - 1]) && before[overlap.Start - 1] is not ('(' or '[' or '{'))
                overlap = new(overlap.Start - 1, overlap.End);
            return (inserted, overlap);
        }
        var spaced = before.Length == 0 || char.IsWhiteSpace(before[^1]) || OpeningMarks.Contains(before[^1]);
        return (spaced ? inserted : " " + inserted, new(before.Length, before.Length));
    }

    private static TextRange? Overlap(string body, string before)
    {
        var typed = Words(before);
        if (typed.Count == 0 || before[typed[^1].Range.End..].Trim().Length > 0) return null;
        var unfinished = typed[^1].Range.End == before.Length;
        var leading = Words(body);
        for (var count = Math.Min(MaxTypedWords, Math.Min(typed.Count, leading.Count)); count >= 1; count--)
        {
            var run = typed.Skip(typed.Count - count).ToArray();
            if (run.Select((word, index) => SameWord(leading[index].Key, word.Key) || unfinished && index == count - 1 && leading[index].Key.StartsWith(word.Key, StringComparison.Ordinal)).All(same => same))
                return new(run[0].Range.Start, run[^1].Range.End);
        }
        return null;
    }

    private static List<(TextRange Range, string Key)> Words(string text) => Word().Matches(text).Select(match =>
        (new TextRange(match.Index, match.Index + match.Length), string.Concat(match.Value.ToLowerInvariant().Where(char.IsLetterOrDigit)))).ToList();

    public static string Stem(string word)
    {
        foreach (var (ending, kept) in new[] { ("ies", "y"), ("ing", ""), ("ed", ""), ("es", ""), ("s", ""), ("d", "") })
            if (word.EndsWith(ending, StringComparison.Ordinal) && word.Length - ending.Length + kept.Length >= MinimumStem) { word = word[..^ending.Length] + kept; break; }
        return word.Length > MinimumStem && word.EndsWith('e') ? word[..^1] : word;
    }

    public static bool SameWord(string written, string typed) =>
        written == typed || written.Length >= MinimumStem && typed.Length >= MinimumStem && Stem(written) == Stem(typed);
}
