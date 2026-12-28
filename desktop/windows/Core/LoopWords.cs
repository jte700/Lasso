using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;

namespace Lasso.Windows.Core;

/// <summary>One change opened up: what is different inside the file. Mirrors LoopChangeDetail.</summary>
public sealed record LoopChange(string Id, string Change, DateTimeOffset? At, string Source, LoopActor? Actor, LoopActor? AskedBy, string? Request, int? VersionBefore, int? VersionAfter,
    string? Path, string? PreviousPath, int FileCount, long? SizeBefore, long? SizeAfter, bool SameBytes, bool BytesReleased, bool IsCode)
{
    public sealed record Line(string Kind, string Text, int? Before, int? After);
    /// <summary>A value, field or cell, before and after.</summary>
    public sealed record Value(string Kind, string? Label, string? Place, string? Before, string? After, bool Recalculated);
    public Line[][] Hunks { get; init; } = [];
    public (int Added, int Removed, bool Truncated) Lines { get; init; }
    public Value[] Cells { get; init; } = [];
    public string[] RowsAdded { get; init; } = [];
    public string[] RowsRemoved { get; init; } = [];
    public (int Cells, int Added, int Removed) Table { get; init; }
    public Value[] Fields { get; init; } = [];
    public Value[] Values { get; init; } = [];
    public int ValueCount { get; init; }
    public int Recalculated { get; init; }
    public int Moved { get; init; }
    public (string Change, string Path, string? Previous)[] Files { get; init; } = [];

    public static LoopChange Read(JsonElement answer)
    {
        var value = answer.Get("change");
        JsonElement file = value.Get("file"), before = file.Get("before"), after = file.Get("after"), lines = value.Get("lines"), table = value.Get("table"), counts = table.Get("counts");
        return new(value.Str("id") ?? "", value.Str("change") ?? "edited", value.When("at"), value.Str("source") ?? "", LoopActor.Read(value.Get("actor")), LoopActor.Read(value.Get("initiatedBy")), value.Str("request"),
            value.Get("version").Int("before"), value.Get("version").Int("after"), value.Str("path"), value.Str("previousPath"), value.Int("fileCount") ?? 0,
            before.Num("size") is { } old ? (long)old : null, after.Num("size") is { } now ? (long)now : null, before.Str("hash") is { } hash && hash == after.Str("hash"),
            value.Bool("bytesReleased") == true, file.Str("type") is "code" or "json" or "yaml" or "notebook")
        {
            Hunks = lines.Items("hunks").Select(hunk => hunk.Items("lines").Select(line => new Line(line.Str("kind") ?? "", line.Str("text") ?? "", line.Int("before"), line.Int("after"))).ToArray()).Where(hunk => hunk.Length > 0).ToArray(),
            Lines = (lines.Int("added") ?? 0, lines.Int("removed") ?? 0, lines.Bool("truncated") == true),
            Cells = table.Items("cells").Select(cell => new Value("modified", cell.Str("column"), ChangeWords.Row(cell.Str("row") ?? ""), cell.Str("before"), cell.Str("after"), false)).ToArray(),
            RowsAdded = table.Strings("rowsAdded"), RowsRemoved = table.Strings("rowsRemoved"), Table = (counts.Int("cellsChanged") ?? 0, counts.Int("rowsAdded") ?? 0, counts.Int("rowsRemoved") ?? 0),
            Fields = value.Items("fields").Select(field => new Value(field.Str("kind") is "changed" or null ? "modified" : field.Str("kind")!, null, field.Str("path"), field.Str("before"), field.Str("after"), false)).ToArray(),
            Values = value.Items("values").Select(entry => new Value(entry.Str("kind") ?? "modified", entry.Str("label"), entry.Str("place"), entry.Str("beforeDisplay") ?? entry.Str("before"), entry.Str("afterDisplay") ?? entry.Str("after"), entry.Bool("recalculated") == true)).ToArray(),
            ValueCount = value.Int("valueCount") ?? 0, Recalculated = value.Int("recalculatedCount") ?? 0, Moved = value.Int("movedCount") ?? 0,
            Files = value.Items("files").Select(entry => (entry.Str("change") ?? "", entry.Str("path") ?? "", entry.Str("previousPath"))).ToArray(),
        };
    }

    /// <summary>When, how, who and what size, for the head of an opened change.</summary>
    public List<(string Title, string Value)> Facts()
    {
        var who = ChangeWords.Who(Actor, Source).Name;
        var rows = new List<(string, string)> { ("When", LoopFormat.Full(At)), ("Recorded", ChangeWords.Recorded(Source)), ("By", AskedBy != null ? $"{who}, asked by {AskedBy.Name}" : who) };
        if (VersionAfter is { } version) rows.Add(("Directory version", VersionBefore != null ? $"{VersionBefore} → {version}" : $"{version}"));
        if (ChangeWords.Size(SizeBefore, SizeAfter) is { } size) rows.Add(("Size", size));
        if (Path != null) rows.Add(("Path", Path));
        if (PreviousPath != null) rows.Add(("Was", PreviousPath));
        if (Request != null) rows.Add(("Asked", $"“{Request}”"));
        return rows;
    }
    public string TableSummary
    {
        get
        {
            var parts = new[] { Table.Cells > 0 ? LoopFormat.Of(Table.Cells, "cell") + " changed" : null, Table.Added > 0 ? LoopFormat.Of(Table.Added, "row") + " added" : null, Table.Removed > 0 ? LoopFormat.Of(Table.Removed, "row") + " removed" : null };
            return parts.Any(part => part != null) ? string.Join(" · ", parts.Where(part => part != null)) : "No cells changed";
        }
    }
}

/// <summary>What The Loop says about changes. Mirrors LoopChangeWords and LoopChangeLog.</summary>
public static class ChangeWords
{
    public enum Maker { Person, Agent, Disk, Lasso }
    public static (Maker Kind, string Name) Who(LoopActor? actor, string? source) => actor?.Type switch
    {
        null => (Maker.Disk, "On disk"), "AI_AGENT" => (Maker.Agent, actor.Name),
        "SYSTEM" => source is "WATCHER" or "OPEN_RECONCILE" or "IMPORT" ? (Maker.Disk, "On disk") : (Maker.Lasso, "Lasso"), _ => (Maker.Person, actor.Name),
    };
    public enum Tone { Added, Removed, Moved, Edited }
    public static (string Title, Tone Tone) Status(string change) => change switch
    {
        "added" => ("Added", Tone.Added), "removed" => ("Removed", Tone.Removed), "renamed" => ("Renamed", Tone.Moved), "moved" => ("Moved", Tone.Moved),
        "directory-added" => ("Directory added", Tone.Added), "many" => ("Many at once", Tone.Moved), _ => ("Edited", Tone.Edited),
    };
    public static string? Detail(LoopEntry entry, string directory) => entry.Change switch
    {
        "directory-added" or "many" => LoopFormat.Of(entry.FileCount ?? 0, "file"),
        "renamed" or "moved" => entry.PreviousPath is { } previous ? "From " + LoopFormat.Name(previous) : null,
        _ => entry.Text is { } text ? Text(text.Added, text.Removed, text.Unit) : entry.ValueCaption(directory),
    };
    public static string Text(int added, int removed, string unit) => (added, removed) switch
    {
        (0, 0) => $"No {unit}s changed", (_, 0) => LoopFormat.Of(added, unit) + " added", (0, _) => LoopFormat.Of(removed, unit) + " removed", _ => $"{LoopFormat.Of(added, unit)} added, {LoopFormat.Count(removed)} removed",
    };
    public static string Recorded(string? source) => source switch
    {
        "WATCHER" => "Saved on this PC", "OPEN_RECONCILE" => "Found when the directory was opened", "IMPORT" => "First reading of the directory", "AGENT_EDIT" => "Agent edit, approved in Lasso", "DOCUMENT_CHANGE" => "Edited through Lasso",
        "EXPLICIT_CHECKPOINT" => "Checkpoint", "REINDEX" => "Read again by Lasso", null or "" => "Recorded", _ => LoopFormat.Capitalized(source.Replace('_', ' ').ToLowerInvariant()),
    };
    public static string? Size(long? before, long? after) => (before, after) switch
    {
        ({ } old, { } now) => old != now ? $"{LoopFormat.Size(old)} → {LoopFormat.Size(now)}" : $"{LoopFormat.Size(now)}, unchanged", (null, { } now) => LoopFormat.Size(now), ({ } old, null) => $"{LoopFormat.Size(old)} when removed", _ => null,
    };
    public static string Row(string key) => key.StartsWith("row:", StringComparison.Ordinal) ? "Row " + key[4..] : key;
    public static string Values(LoopChange change)
    {
        var recalculated = Math.Min(change.Recalculated, change.ValueCount);
        var typed = change.ValueCount - recalculated;
        if (typed == 0) return LoopFormat.Of(recalculated, "value") + " recalculated";
        var listed = change.Values.Where(value => !value.Recalculated).ToArray();
        var word = listed.All(value => value.Kind == "added") ? "added" : listed.All(value => value.Kind == "removed") ? "removed" : "changed";
        return $"{LoopFormat.Of(typed, "value")} {word}" + (recalculated > 0 ? $" · {LoopFormat.Count(recalculated)} recalculated" : "");
    }
    public static string Fold(int count, int typed) => $"{LoopFormat.Of(count, "formula cell")} recalculated from {(typed == 1 ? "it" : "them")}";
    public static string Nothing(LoopChange change) => change.BytesReleased ? "Lasso no longer keeps the bytes of this version, so it can’t show what changed inside it." : change.Change switch
    {
        "renamed" => change.SameBytes ? "Only the name changed. The contents are the same bytes." : "The contents changed as well, but nothing Lasso reads from them did.",
        "moved" => change.SameBytes ? "Only its folder changed. The contents are the same bytes." : "The contents changed as well, but nothing Lasso reads from them did.",
        "added" => "A new file. Lasso keeps this first version and compares each change after it.", "removed" => "Removed from the directory. Lasso keeps its last version.",
        "directory-added" or "many" => "Lasso recorded no files in this change.", _ => "The file’s bytes changed, but nothing Lasso reads from it did.",
    };

    private static List<(int Start, int Length)> Words(string text)
    {
        var words = new List<(int, int)>();
        for (var at = 0; at < text.Length;)
        {
            if (char.IsWhiteSpace(text[at])) { at++; continue; }
            var start = at;
            if (char.IsLetterOrDigit(text[at])) while (at < text.Length && (char.IsLetterOrDigit(text[at]) || text[at] is '.' or ',' or '\'' && at + 1 < text.Length && char.IsLetterOrDigit(text[at + 1]))) at++;
            else at++;
            words.Add((start, at - start));
        }
        return words;
    }
    /// <summary>The words only in one of two lines, joined where only a space parts them. Lines with nothing in common mark nothing.</summary>
    public static (List<(int Start, int Length)> Dropped, List<(int Start, int Length)> Added) ChangedWords(string old, string now)
    {
        List<(int Start, int Length)> left = Words(old), right = Words(now);
        if (left.Count * (long)right.Count > 250_000) return ([], []);
        string Word(string text, (int Start, int Length) word) => text.Substring(word.Start, word.Length);
        var common = new int[left.Count + 1, right.Count + 1];
        for (var i = left.Count - 1; i >= 0; i--) for (var j = right.Count - 1; j >= 0; j--)
            common[i, j] = Word(old, left[i]) == Word(now, right[j]) ? common[i + 1, j + 1] + 1 : Math.Max(common[i + 1, j], common[i, j + 1]);
        List<(int, int)> dropped = [], added = [];
        var shared = false;
        for (int i = 0, j = 0; i < left.Count || j < right.Count;)
        {
            if (i < left.Count && j < right.Count && Word(old, left[i]) == Word(now, right[j])) { shared |= char.IsLetterOrDigit(old[left[i].Start]); i++; j++; }
            else if (j >= right.Count || i < left.Count && common[i + 1, j] >= common[i, j + 1]) dropped.Add(left[i++]);
            else added.Add(right[j++]);
        }
        return shared ? (Joined(dropped, old), Joined(added, now)) : ([], []);
    }
    private static List<(int Start, int Length)> Joined(List<(int Start, int Length)> ranges, string text)
    {
        var runs = new List<(int Start, int Length)>();
        foreach (var range in ranges)
        {
            if (runs.Count > 0 && runs[^1] is var last && text[(last.Start + last.Length)..range.Start].All(letter => letter == ' ')) runs[^1] = (last.Start, range.Start + range.Length - last.Start);
            else runs.Add(range);
        }
        return runs;
    }
    /// <summary>In a run of removed lines followed by added ones, the words each pair changed, by line.</summary>
    public static Dictionary<int, List<(int Start, int Length)>> Marks(IReadOnlyList<LoopChange.Line> lines)
    {
        var marks = new Dictionary<int, List<(int, int)>>();
        for (var index = 0; index < lines.Count;)
        {
            if (lines[index].Kind != "remove") { index++; continue; }
            var removed = index;
            while (index < lines.Count && lines[index].Kind == "remove") index++;
            var added = index;
            while (index < lines.Count && lines[index].Kind == "add") index++;
            for (var offset = 0; offset < Math.Min(added - removed, index - added); offset++)
            {
                var (dropped, came) = ChangedWords(lines[removed + offset].Text, lines[added + offset].Text);
                if (dropped.Count > 0) marks[removed + offset] = dropped;
                if (came.Count > 0) marks[added + offset] = came;
            }
        }
        return marks;
    }
}

/// <summary>The change log keeps still while it is read; changes that arrive wait behind a pill. Mirrors LoopChangeFeed.</summary>
public sealed class LoopFeed
{
    private HashSet<string>? listed;
    public void Begin(IEnumerable<LoopEntry> entries) => listed ??= entries.Select(entry => entry.Id).ToHashSet();
    public void TakeIn(IEnumerable<LoopEntry> entries) => listed = entries.Select(entry => entry.Id).ToHashSet();
    public List<LoopEntry> Shown(IEnumerable<LoopEntry> entries) => entries.Where(entry => listed == null || listed.Contains(entry.Id)).ToList();
    public int Waiting(IEnumerable<LoopEntry> entries) => listed == null ? 0 : entries.Count(entry => !listed.Contains(entry.Id));
}

public enum LoopHealth { Current, Unverified, Changed, Missing }

/// <summary>What depends on a file, and what it depends on. Mirrors LoopImpact.</summary>
public sealed record LoopImpact(LoopImpact.Row[] QuotedIn, LoopImpact.Row[] Quotes, (string Other, string[] Kinds)[] Related)
{
    public sealed record Row(string Other, LoopHealth Health, LoopCitation[] Links, int Count);
    public bool IsEmpty => QuotedIn.Length + Quotes.Length + Related.Length == 0;
    public static LoopHealth HealthOf(string? status) => status switch { "NEEDS_REVIEW" => LoopHealth.Unverified, "STALE" => LoopHealth.Changed, "BROKEN" => LoopHealth.Missing, _ => LoopHealth.Current };
    public static string Word(LoopHealth health) => health switch { LoopHealth.Unverified => "Can’t verify", LoopHealth.Changed => "Value changed", LoopHealth.Missing => "Source missing", _ => "Current" };

    public static LoopImpact Make(string fileId, IEnumerable<LoopEdge> edges)
    {
        List<Row> quotedIn = [], quotes = [];
        var related = new SortedDictionary<string, List<string>>(StringComparer.Ordinal);
        foreach (var edge in edges.Where(edge => edge.From == fileId || edge.To == fileId))
        {
            var other = edge.From == fileId ? edge.To : edge.From;
            if (edge.Kind != "link") { if (!related.TryGetValue(other, out var kinds)) related[other] = kinds = []; kinds.Add(edge.Kind); continue; }
            var row = new Row(other, HealthOf(edge.Status), edge.Links, edge.LinkCount ?? Math.Max(edge.Links.Length, 1));
            var writes = edge.Links.FirstOrDefault()?.DocumentFileId is { } document ? document == fileId : edge.Reasons.FirstOrDefault().From == fileId;
            (writes ? quotes : quotedIn).Add(row);
        }
        static Row[] Ordered(List<Row> rows) => [.. rows.OrderByDescending(row => row.Health).ThenByDescending(row => row.Count).ThenBy(row => row.Other, StringComparer.Ordinal)];
        return new(Ordered(quotedIn), Ordered(quotes), related.Select(pair => (pair.Key, pair.Value.ToArray())).ToArray());
    }
    public static string? Summary(Row[] rows, string noun)
    {
        if (rows.Length == 0) return null;
        var parts = new List<string> { LoopFormat.Of(rows.Length, noun), LoopFormat.Of(rows.Sum(row => row.Count), "value") };
        foreach (var (health, word) in new[] { (LoopHealth.Missing, "missing"), (LoopHealth.Changed, "changed"), (LoopHealth.Unverified, "unverified") })
            if (rows.SelectMany(row => row.Links).Count(link => link.Health == health) is > 0 and var count) parts.Add($"{count} {word}");
        return string.Join(" · ", parts);
    }
}

/// <summary>Where each directory and file sits on the network page. Mirrors LoopNetworkLayout.</summary>
public sealed class LoopNetwork
{
    public sealed record Node(string Id, bool IsHub, string DirectoryId, string Label, double Activity, double X, double Y, double Radius);
    public sealed record Line(int From, int To, string Kind, double Weight, bool Crosses, (string? From, string? Text)[] Reasons, LoopHealth Health);
    public IReadOnlyList<Node> Nodes { get; private init; } = [];
    public IReadOnlyList<Line> Lines { get; private init; } = [];
    public static readonly LoopNetwork Empty = new();
    public const int MaxFiles = 80;

    public static ulong Hash(string value) => System.Text.Encoding.UTF8.GetBytes(value).Aggregate(0xcbf29ce484222325UL, (hash, unit) => unchecked((hash ^ unit) * 0x100000001b3UL));

    public static LoopNetwork Make(LoopOverview overview, string? directoryId = null, int maxFiles = MaxFiles)
    {
        bool Local(LoopSource? source) => directoryId == null || source?.DirectoryId == directoryId;
        var relevant = overview.Edges.Where(edge => overview.Source(edge.From) != null && overview.Source(edge.To) != null && (Local(overview.Source(edge.From)) || Local(overview.Source(edge.To)))).ToArray();
        var degree = new Dictionary<string, int>();
        foreach (var edge in relevant) { degree[edge.From] = degree.GetValueOrDefault(edge.From) + 1; degree[edge.To] = degree.GetValueOrDefault(edge.To) + 1; }
        var chosen = overview.Sources.Where(source => Local(source) && source.Activity > 0 || degree.ContainsKey(source.Id))
            .OrderByDescending(source => source.Activity + 0.15 * degree.GetValueOrDefault(source.Id)).ThenBy(source => source.Id, StringComparer.Ordinal).Take(maxFiles).ToList();
        if (chosen.Count == 0)
        {
            // Nothing used yet: a few of each directory's newest files, taken in turns.
            var buckets = overview.Sources.Where(Local).GroupBy(source => source.DirectoryId).OrderBy(group => group.Key, StringComparer.Ordinal).Select(group => LoopOrder.LastEdited.Sorted(group).Take(5).ToArray()).ToArray();
            for (var round = 0; round < 5; round++) foreach (var bucket in buckets) if (round < bucket.Length && chosen.Count < maxFiles) chosen.Add(bucket[round]);
        }
        var used = chosen.Select(source => source.DirectoryId).ToHashSet();
        var directories = overview.Directories.Where(directory => used.Contains(directory.Id)).ToArray();
        var nodes = directories.Select((directory, index) =>
        {
            var angle = 2 * Math.PI * index / directories.Length - Math.PI / 2;
            var ring = directories.Length > 1 ? 0.70 : 0;
            return new Node("hub:" + directory.Id, true, directory.Id, directory.Name, directory.Activity, ring * Math.Cos(angle), ring * Math.Sin(angle), 15);
        }).ToList();
        var hubs = directories.Select((directory, index) => (directory.Id, index)).ToDictionary(pair => pair.Id, pair => pair.index);
        var first = nodes.Count;
        foreach (var source in chosen)
        {
            if (!hubs.TryGetValue(source.DirectoryId, out var hub)) continue;
            var angle = Hash(source.Id) % 3600 / 3600.0 * 2 * Math.PI;
            var ring = 0.12 + 0.08 * (Hash(source.Id + "r") % 100) / 100;
            nodes.Add(new(source.Id, false, source.DirectoryId, source.Name, source.Activity, nodes[hub].X + ring * Math.Cos(angle), nodes[hub].Y + ring * Math.Sin(angle), 4.5 + 6 * source.Activity));
        }
        var place = nodes.Select((node, index) => (node.Id, index)).ToDictionary(pair => pair.Id, pair => pair.index);
        var lines = Enumerable.Range(first, nodes.Count - first).Select(file => new Line(hubs[nodes[file].DirectoryId], file, "member", 1, false, [], LoopHealth.Current)).ToList();
        foreach (var edge in relevant)
            if (place.TryGetValue(edge.From, out var from) && place.TryGetValue(edge.To, out var to))
                lines.Add(new(from, to, edge.Kind, edge.Weight, nodes[from].DirectoryId != nodes[to].DirectoryId, edge.Reasons, LoopImpact.HealthOf(edge.Status)));
        return new() { Nodes = Relax(nodes, lines, first), Lines = lines };
    }

    private static List<Node> Relax(List<Node> nodes, List<Line> lines, int hubs)
    {
        if (nodes.Count <= hubs) return nodes;
        double[] x = [.. nodes.Select(node => node.X)], y = [.. nodes.Select(node => node.Y)], dx = new double[x.Length], dy = new double[x.Length];
        var spacing = 0.9 / Math.Sqrt(Math.Max(1, nodes.Count - hubs) + 8);
        const int steps = 220;
        for (var step = 0; step < steps; step++)
        {
            var heat = 0.06 * (1 - (double)step / steps) + 0.002;
            Array.Clear(dx); Array.Clear(dy);
            for (var a = hubs; a < x.Length; a++) for (var b = 0; b < x.Length; b++)
            {
                if (a == b) continue;
                double across = x[a] - x[b], down = y[a] - y[b], distance = Math.Max(0.01, Math.Sqrt(across * across + down * down));
                if (distance >= spacing * 4) continue;
                var force = spacing * spacing / (distance * distance) * 0.02;
                dx[a] += across / distance * force; dy[a] += down / distance * force;
            }
            foreach (var line in lines)
            {
                var member = line.Kind == "member";
                double rest = spacing * (member ? 1.6 : 2.2), strength = member ? 0.05 : 0.03 * Math.Min(3, line.Weight);
                double across = x[line.To] - x[line.From], down = y[line.To] - y[line.From], distance = Math.Max(0.001, Math.Sqrt(across * across + down * down)), pull = (distance - rest) * strength;
                if (line.From >= hubs) { dx[line.From] += across / distance * pull; dy[line.From] += down / distance * pull; }
                if (line.To >= hubs) { dx[line.To] -= across / distance * pull; dy[line.To] -= down / distance * pull; }
            }
            for (var node = hubs; node < x.Length; node++)
            {
                var length = Math.Sqrt(dx[node] * dx[node] + dy[node] * dy[node]);
                var scale = length > heat ? heat / length : 1;
                x[node] = Math.Clamp(x[node] + dx[node] * scale, -1, 1);
                y[node] = Math.Clamp(y[node] + dy[node] * scale, -1, 1);
            }
        }
        return nodes.Select((node, index) => node with { X = x[index], Y = y[index] }).ToList();
    }

    public HashSet<int> Labelled(int limit) => Enumerable.Range(0, Nodes.Count).Where(index => !Nodes[index].IsHub && Nodes[index].Activity > 0).OrderByDescending(index => Nodes[index].Activity).Take(limit).ToHashSet();
    public int? IndexOf(string? id) { for (var index = 0; index < Nodes.Count; index++) if (Nodes[index].Id == id) return index; return null; }
    public HashSet<int> Neighbours(int node) => Lines.Where(line => line.From == node || line.To == node).Select(line => line.From == node ? line.To : line.From).ToHashSet();
    public Dictionary<int, LoopHealth> Health()
    {
        var worst = new Dictionary<int, LoopHealth>();
        foreach (var line in Lines.Where(line => line.Kind == "link" && line.Health != LoopHealth.Current))
            foreach (var end in new[] { line.From, line.To }) if (line.Health > worst.GetValueOrDefault(end)) worst[end] = line.Health;
        return worst;
    }
    public string Subtitle(bool oneDirectory)
    {
        int files = Nodes.Count(node => !node.IsHub), hubs = Nodes.Count - files, joined = Lines.Count(line => line.Kind != "member");
        return $"{LoopFormat.Of(files, "file")} · {LoopFormat.Of(joined, "connection")}"
            + (oneDirectory ? hubs > 1 ? $" with {LoopFormat.Of(hubs - 1, "other directory", "other directories")}" : " within this directory" : hubs > 0 ? $" across {LoopFormat.Of(hubs, "directory", "directories")}" : "");
    }

    // MARK: What joins two files, in words

    public string Where(int a, int b)
    {
        string? Directory(int node) => Nodes.FirstOrDefault(other => other.IsHub && other.DirectoryId == Nodes[node].DirectoryId)?.Label;
        string? first = Directory(a), second = Directory(b);
        return first == null ? "" : second == null || Nodes[a].DirectoryId == Nodes[b].DirectoryId ? $"Within {first}" : $"Across {first} and {second}";
    }
    private const int TagLength = 18;
    /// <summary>What joins two files in a word or two, for beside the line.</summary>
    public (string Text, bool Crosses)? Tag(int a, int b)
    {
        var joining = Lines.Where(line => line.Kind != "member" && (line.From == a && line.To == b || line.From == b && line.To == a)).OrderByDescending(line => line.Weight).ToArray();
        return joining.Length == 0 ? null : (string.Join(" · ", joining.Select(line => line.Kind switch
        {
            "link" => line.Reasons.FirstOrDefault().Text is { Length: > 0 } text ? $"“{(text.Length > TagLength ? text[..(TagLength - 1)] + "…" : text)}”" : "linked",
            "used-in" => "suggested", "mention" => "names", "same-name" => "same name", _ => "connected",
        })), joining[0].Crosses);
    }
    public List<string> Sentences(int a, int b) => Lines.Where(line => line.Kind != "member" && (line.From == a && line.To == b || line.From == b && line.To == a)).OrderByDescending(line => line.Weight).SelectMany(Sentences).ToList();
    private IEnumerable<string> Sentences(Line line)
    {
        if (line.Reasons.Length == 0) return [Unexplained(line.Kind)];
        Node one = Nodes[line.From], two = Nodes[line.To];
        return line.Reasons.Select(reason =>
        {
            var starts = reason.From == one.Id ? one : reason.From == two.Id ? two : null;
            var other = (starts == one ? two : one).Label;
            var quoted = reason.Text != null ? $"“{reason.Text}”" : null;
            return (line.Kind, starts) switch
            {
                ("link", null) => quoted != null ? $"Linked by {quoted}" : Unexplained("link"), ("link", _) => $"{starts.Label} links {quoted ?? "a value"} from {other}",
                ("used-in", { }) => $"{starts.Label} was suggested while writing {other}", ("mention", { }) => $"{starts.Label} names {reason.Text ?? other}",
                ("same-name", _) when quoted != null => $"Both are named {quoted}, likely one thing in two forms", _ => Unexplained(line.Kind),
            };
        });
    }
    public static string Unexplained(string kind) => kind switch
    {
        "link" => "One links a value from the other", "used-in" => "One was suggested while writing the other", "mention" => "One names the other", "same-name" => "They share a name", _ => "They are connected",
    };
}

/// <summary>The network page's Back button. Mirrors LoopNetworkTrail.</summary>
public sealed class LoopTrail<T>(int limit = 50)
{
    private readonly List<T> back = [], forward = [];
    public bool CanGoBack => back.Count > 0;
    public bool CanGoForward => forward.Count > 0;
    public void Leave(T shown, T next) { if (EqualityComparer<T>.Default.Equals(shown, next)) return; back.Add(shown); if (back.Count > limit) back.RemoveAt(0); forward.Clear(); }
    public T Back(T shown) { if (back.Count == 0) return shown; var to = back[^1]; back.RemoveAt(back.Count - 1); forward.Add(shown); return to; }
    public T Forward(T shown) { if (forward.Count == 0) return shown; var to = forward[^1]; forward.RemoveAt(forward.Count - 1); back.Add(shown); return to; }
}
