using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using System.Text.Json;

namespace Lasso.Windows.Core;

/// <summary>An AI writer on the person's own account. Mirrors desktop/WriterChoice.swift.</summary>
public sealed record WriterAgent(string? Id, string Title)
{
    public static readonly WriterAgent None = new(null, "None");
    public static readonly WriterAgent[] Known = [new("chatgpt", "ChatGPT"), new("claude", "Claude"), new("copilot", "Copilot")];
}

public sealed class WriterChoice(string? chosenId = null)
{
    private string? chosenId = WriterAgent.Known.Any(agent => agent.Id == chosenId) ? chosenId : null;
    public IReadOnlyList<WriterAgent> Entries { get; private set; } = [WriterAgent.None, .. WriterAgent.Known];
    public string? ChosenId => chosenId;
    public WriterAgent Chosen => Entries.FirstOrDefault(agent => agent.Id == chosenId) ?? WriterAgent.None;
    public WriterAgent? Writer => Chosen.Id == null ? null : Chosen;
    /// <summary>This PC was asked, and has at least one.</summary>
    public bool HasInstalled { get; private set; }
    public int ChosenIndex => Math.Max(0, Entries.ToList().FindIndex(agent => agent.Id == chosenId));

    /// <summary>Lists only the writers this PC has.</summary>
    public bool Offer(IReadOnlySet<string> installed)
    {
        WriterAgent[] offered = [WriterAgent.None, .. WriterAgent.Known.Where(agent => installed.Contains(agent.Id!))];
        HasInstalled = offered.Length > 1;
        if (offered.SequenceEqual(Entries)) return false;
        Entries = offered;
        return true;
    }

    public bool Choose(int index)
    {
        if (index < 0 || index >= Entries.Count || Entries[index].Id == chosenId) return false;
        chosenId = Entries[index].Id;
        return true;
    }

    public int Index(int from, int by) => ((from + by) % Entries.Count + Entries.Count) % Entries.Count;
}

/// <summary>A backslash that starts a sentence, and what is asked after it.</summary>
public sealed record WriterPrompt(int Length, string Instruction)
{
    public static WriterPrompt? Find(string text)
    {
        var line = text.Length;
        while (line > 0 && !TypedAhead.IsNewline(text[line - 1])) line--;
        int opening = -1;
        bool starts = true, ended = false;
        for (var index = line; index < text.Length; index++)
        {
            if (char.IsWhiteSpace(text[index])) { starts = starts || ended; continue; }
            if (text[index] == '\\' && starts && opening < 0) opening = index;
            starts = false;
            ended = text[index] is '.' or '!' or '?';
        }
        if (opening < 0) return null;
        var instruction = text[(opening + 1)..].Trim();
        return new System.Globalization.StringInfo(instruction).LengthInTextElements >= 2 && Rune.TryGetRuneAt(instruction, 0, out var first) && Rune.IsLetterOrDigit(first)
            ? new(text.Length - opening, instruction) : null;
    }
}

/// <summary>A source an answer cites.</summary>
public sealed record WriterSource(string ObjectId, string? VersionId, string? SnapshotId, string? ProjectId, string Label, string? ValueText, string Path, string Location)
{
    public static WriterSource? Parse(JsonElement json) => json.Str("id") is { } id && json.Str("path") is { } path
        ? new(id, json.Str("versionId"), json.Str("snapshotId"), json.Str("projectId"), json.Str("label") ?? System.IO.Path.GetFileName(path),
            json.Str("valueText"), path, PredictionParser.Location(json)) : null;
}

public sealed record WriterPiece(string Text, WriterSource? Source = null)
{
    /// <summary>What to write now. Spaces at the end wait for the words after them, since editors drop trailing ones.</summary>
    public static List<WriterPiece> Batch(List<WriterPiece> pending, bool finished)
    {
        List<WriterPiece> batch = [.. pending], held = [];
        while (batch.Count > 0)
        {
            var last = batch[^1];
            var kept = last.Text.TrimEnd();
            if (kept.Length == last.Text.Length) break;
            batch.RemoveAt(batch.Count - 1);
            held.Insert(0, new(last.Text[kept.Length..]));
            if (kept.Length == 0) continue;
            batch.Add(last with { Text = kept });
            break;
        }
        pending.Clear();
        if (!finished) pending.AddRange(held);
        return batch;
    }
}

public sealed class WrittenCitation(TextRange range, WriterSource source)
{
    public TextRange Range => range;
    public WriterSource Source => source;
    public bool Linked { get; set; }

    /// <summary>The cited phrases of a write that begins this far into the answer. A link hugs its words, not their spaces.</summary>
    public static IEnumerable<WrittenCitation> Of(IEnumerable<WriterPiece> pieces, int start)
    {
        foreach (var piece in pieces)
        {
            int leading = piece.Text.TakeWhile(CitationPlacement.IsSpace).Count(), trailing = piece.Text.Reverse().TakeWhile(CitationPlacement.IsSpace).Count();
            if (piece.Source != null && leading + trailing < piece.Text.Length)
                yield return new(new(start + leading, start + piece.Text.Length - trailing), piece.Source);
            start += piece.Text.Length;
        }
    }
}

/// <summary>Finds an answer's cited phrases in the field, whose editor may have restyled what was written. Mirrors WriterCitations.swift.</summary>
public static class CitationPlacement
{
    public static TextRange?[] Ranges(IReadOnlyList<TextRange> spans, string written, string field, int typedAfter = 0)
    {
        var none = new TextRange?[spans.Count];
        var (words, at) = Letters(written);
        if (words.Count == 0) return none;
        // Only the end of the field can hold the write, with room for an editor's restyling.
        var reach = Math.Min(field.Length, written.Length + written.Length / 2 + 64 + 2 * Math.Max(0, typedAfter));
        var region = field.Length - reach;
        var (letters, places) = Letters(field[region..]);
        if (letters.Count == 0) return none;
        var pairs = Align(words, letters, 24 + Math.Max(0, typedAfter));
        var matched = pairs.Where(pair => pair >= 0).ToArray();
        // Most of the write must be there and end where the field ends, all of it when it is short.
        var needed = words.Count <= 8 ? words.Count : (int)Math.Ceiling(words.Count * 2 / 3.0);
        if (matched.Length < needed || matched[^1] < letters.Count - 3 - Math.Max(0, typedAfter)) return none;
        return spans.Select(span =>
        {
            var inside = Enumerable.Range(0, at.Count).Where(index => at[index] >= span.Start && at[index] < span.End).ToArray();
            if (inside.Length == 0) return (TextRange?)null;
            for (var index = inside[0]; index <= inside[^1]; index++)
                if (pairs[index] < 0 || index > inside[0] && pairs[index] != pairs[index - 1] + 1) return null;
            return new TextRange(region + places[pairs[inside[0]]], region + places[pairs[inside[^1]]] + 1);
        }).ToArray();
    }

    /// <summary>For each letter written, the field's letter it lines up with, or -1, walking back from the end.</summary>
    private static int[] Align(List<char> written, List<char> field, int slack)
    {
        var pairs = Enumerable.Repeat(-1, written.Count).ToArray();
        bool Agree(int left, int right)
        {
            var length = Math.Min(4, Math.Min(left + 1, right + 1));
            for (var i = 0; i < length; i++) if (written[left - i] != field[right - i]) return false;
            return true;
        }
        int left = written.Count - 1, right = field.Count - 1;
        while (left >= 0 && right >= 0)
        {
            if (written[left] == field[right]) { pairs[left--] = right--; continue; }
            var moved = false;
            for (var skipped = 1; skipped <= 2 * slack && !moved; skipped++)
                for (var own = Math.Max(0, skipped - slack); own <= Math.Min(skipped, slack) && !moved; own++)
                {
                    if (left - own < 0 || right - (skipped - own) < 0 || !Agree(left - own, right - (skipped - own))) continue;
                    left -= own;
                    right -= skipped - own;
                    moved = true;
                }
            if (!moved) break;
        }
        return pairs;
    }

    public static bool IsSpace(char unit) => unit is (>= '\t' and <= '\r') or ' ' or '\u0085' or '\u00A0' or '\u1680' or (>= '\u2000' and <= '\u200B')
        or '\u2028' or '\u2029' or '\u202F' or '\u205F' or '\u2060' or '\u3000' or '\uFEFF' or '\uFFFC';

    private static char Key(char unit) => unit switch
    {
        >= 'A' and <= 'Z' => (char)(unit + 32),
        '\u2018' or '\u2019' or '\u201A' or '\u201B' or '\u2032' => '\'',
        '\u201C' or '\u201D' or '\u201E' or '\u201F' or '\u2033' => '"',
        (>= '\u2010' and <= '\u2015') or '\u2212' => '-',
        _ => unit,
    };

    private static (List<char> Keys, List<int> At) Letters(string text)
    {
        List<char> keys = [];
        List<int> at = [];
        for (var i = 0; i < text.Length; i++) if (!IsSpace(text[i])) { keys.Add(Key(text[i])); at.Add(i); }
        return (keys, at);
    }
}

/// <summary>The sentence a citation is written into, sent with a share so its reader sees what it backs.</summary>
public static class CitingSentence
{
    public static string Around(string text, string before, string after)
    {
        static bool Ends(char unit) => unit is '.' or '!' or '?';
        var start = before.Length;
        while (start > 0 && !Ends(before[start - 1]) && !TypedAhead.IsNewline(before[start - 1])) start--;
        var end = 0;
        while (end < after.Length && !TypedAhead.IsNewline(after[end])) if (Ends(after[end++])) break;
        return string.Join(' ', (before[start..] + text + after[..end]).Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries));
    }
}

/// <summary>What the writer's pill says while it waits, each line kept long enough to read. Mirrors ThinkingLines.</summary>
public sealed class ThinkingLines(double now)
{
    public const double Interval = 1.5;
    private readonly Queue<string> waiting = new();
    private string? last;
    private bool showsLookup;
    private double shownAt = now;
    public string Shown { get; private set; } = "Thinking…";

    public bool Lookup(string line, double at)
    {
        if (line == Shown && showsLookup || waiting.Count > 0 && line == last) return false;
        waiting.Enqueue(line);
        last = line;
        return Advance(at);
    }

    /// <summary>Returns whether another line is shown now.</summary>
    public bool Advance(double at)
    {
        if (at - shownAt < Interval) return false;
        if (waiting.Count > 0) { Shown = waiting.Dequeue(); showsLookup = true; }
        else if (showsLookup) { Shown = "Drafting…"; showsLookup = false; }
        else return false;
        shownAt = at;
        return true;
    }

    public static string Line(string status, string detail)
    {
        static string Clip(string text, int length) => text.Length > length ? text[..(length - 1)] + "…" : text;
        if (status == "reading")
        {
            var name = detail.Split('/', '\\')[^1];
            return name.Length == 0 ? "Reading your files…" : $"Reading {Clip(name, 32)}…";
        }
        var query = detail.Split(", ")[0].Trim();
        return query.Length == 0 ? "Searching your files…" : $"Searching for “{Clip(query, 28)}”…";
    }
}

/// <summary>The rest of a suggestion after what is typed, shown grey at the caret. Mirrors GhostLayout.</summary>
public static class GhostLayout
{
    public static string? Remainder(CompletionPlan plan) =>
        plan.ExpectedPrefix.Length == plan.Range.Length && plan.InsertText.Length > plan.ExpectedPrefix.Length &&
        plan.InsertText.StartsWith(plan.ExpectedPrefix, StringComparison.OrdinalIgnoreCase) ? plan.InsertText[plan.ExpectedPrefix.Length..] : null;

    /// <summary>As many whole words as fit on the caret's line, ending in an ellipsis when some do not.</summary>
    public static string? Fit(string text, double width, Func<string, double> measure)
    {
        var end = text.TakeWhile(unit => !TypedAhead.IsNewline(unit)).Count();
        var line = text[..end];
        if (string.IsNullOrWhiteSpace(line)) return null;
        if (end == text.Length && measure(line) <= width) return line;
        var shown = "";
        for (var index = 0; index < line.Length;)
        {
            var next = index;
            while (next < line.Length && line[next] == ' ') next++;
            while (next < line.Length && line[next] != ' ') next++;
            var longer = line[..next];
            if (!string.IsNullOrWhiteSpace(longer) && measure(longer.TrimEnd(' ') + "…") > width) break;
            shown = longer;
            index = next;
        }
        shown = shown.TrimEnd(' ');
        return string.IsNullOrWhiteSpace(shown) ? null : shown + "…";
    }
}
