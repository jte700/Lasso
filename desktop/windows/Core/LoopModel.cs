using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text.Json;

namespace Lasso.Windows.Core;

/// <summary>How The Loop writes numbers, dates and paths. Mirrors LoopFormat.</summary>
public static class LoopFormat
{
    public static DateTimeOffset? Date(string? text) =>
        DateTimeOffset.TryParse(text, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var date) ? date : null;
    public static DateTimeOffset? When(this JsonElement value, string name) => Date(value.Str(name));

    public static string Count(int count) => count.ToString("N0", CultureInfo.CurrentCulture);
    /// <summary>"1 file", "1,204 files".</summary>
    public static string Of(int count, string one, string? many = null) => count == 1 ? $"1 {one}" : $"{Count(count)} {many ?? one + "s"}";

    /// <summary>"just now", "5 minutes ago", "in 3 hours", "yesterday" is written "1 day ago".</summary>
    public static string Ago(DateTimeOffset? date, DateTimeOffset? now = null)
    {
        if (date == null) return "Unknown";
        var seconds = (date.Value - (now ?? DateTimeOffset.Now)).TotalSeconds;
        if (Math.Abs(seconds) < 60) return "just now";
        var size = Math.Abs(seconds);
        var (count, unit) = size < 3600 ? (size / 60, "minute") : size < 86_400 ? (size / 3600, "hour") : size < 7 * 86_400 ? (size / 86_400, "day")
            : size < 30.4 * 86_400 ? (size / (7 * 86_400), "week") : size < 365 * 86_400 ? (size / (30.4 * 86_400), "month") : (size / (365 * 86_400), "year");
        var words = Of((int)count, unit);
        return seconds < 0 ? words + " ago" : "in " + words;
    }

    /// <summary>"now", "5m", "3h", "2d", "6w", "1y".</summary>
    public static string Age(DateTimeOffset? date, DateTimeOffset? now = null)
    {
        if (date == null) return "";
        var seconds = Math.Max(0, ((now ?? DateTimeOffset.Now) - date.Value).TotalSeconds);
        return seconds < 60 ? "now" : seconds < 3600 ? $"{(int)(seconds / 60)}m" : seconds < 86_400 ? $"{(int)(seconds / 3600)}h"
            : seconds < 7 * 86_400 ? $"{(int)(seconds / 86_400)}d" : seconds < 365 * 86_400 ? $"{(int)(seconds / (7 * 86_400))}w" : $"{(int)(seconds / (365 * 86_400))}y";
    }

    public static string Full(DateTimeOffset? date) => date?.LocalDateTime.ToString("MMM d, yyyy, h:mm tt", CultureInfo.CurrentCulture) ?? "Unknown";
    /// <summary>The change log's own column: "Oct 19, 3:04 PM".</summary>
    public static string Stamp(DateTimeOffset? date) => date?.LocalDateTime.ToString("MMM d, h:mm tt", CultureInfo.CurrentCulture) ?? "Unknown";

    public static string Size(long bytes)
    {
        string[] units = ["bytes", "KB", "MB", "GB", "TB"];
        double size = bytes;
        var unit = 0;
        while (size >= 1000 && unit < units.Length - 1) { size /= 1000; unit++; }
        return unit == 0 ? Of((int)bytes, "byte") : size.ToString(unit == 1 ? "0" : "0.#", CultureInfo.CurrentCulture) + " " + units[unit];
    }

    public static string Name(string path) => path[(path.LastIndexOf('/') + 1)..];
    public static string Folder(string path) => path.LastIndexOf('/') is >= 0 and var slash ? path[..slash] : "";
    public static string Extension(string name) => Name(name) is var file && file.LastIndexOf('.') is > 0 and var dot ? file[(dot + 1)..].ToLowerInvariant() : "";
    public static string Capitalized(string text) => text.Length == 0 ? text : char.ToUpper(text[0], CultureInfo.CurrentCulture) + text[1..];

    [DllImport("shlwapi.dll", CharSet = CharSet.Unicode, ExactSpelling = true)] private static extern int StrCmpLogicalW(string left, string right);
    private static readonly bool Logical = OperatingSystem.IsWindows();
    /// <summary>File Explorer's order: "Part 2" before "Part 10".</summary>
    public static readonly Comparer<string> Natural = Comparer<string>.Create((left, right) => Logical ? StrCmpLogicalW(left, right) : Compare(left, right));

    private static int Compare(string left, string right)
    {
        int a = 0, b = 0;
        while (a < left.Length && b < right.Length)
        {
            if (char.IsAsciiDigit(left[a]) && char.IsAsciiDigit(right[b]))
            {
                int from = a, start = b;
                while (a < left.Length && char.IsAsciiDigit(left[a])) a++;
                while (b < right.Length && char.IsAsciiDigit(right[b])) b++;
                string one = left[from..a].TrimStart('0'), two = right[start..b].TrimStart('0');
                var order = one.Length != two.Length ? one.Length.CompareTo(two.Length) : string.CompareOrdinal(one, two);
                if (order != 0) return order;
                continue;
            }
            var letters = string.Compare(left[a].ToString(), right[b].ToString(), CultureInfo.CurrentCulture, CompareOptions.IgnoreCase);
            if (letters != 0) return letters;
            a++; b++;
        }
        return (left.Length - a).CompareTo(right.Length - b);
    }
}

public sealed record LoopCounts(int Tabs, int Opens, int Visits, int Shares, int References)
{
    public int Total => Tabs + Opens + Visits + Shares + References;
    public string Summary
    {
        get
        {
            var said = new[] { (Tabs, "Tabbed"), (Opens, "Opened from a suggestion"), (Visits, "Viewed"), (Shares, "Shared"), (References, "Linked") }
                .Where(part => part.Item1 > 0).Select(part => part.Item2 + (part.Item1 == 1 ? " once" : part.Item1 == 2 ? " twice" : $" {part.Item1} times")).ToArray();
            return said.Length == 0 ? "Not used yet" : string.Join(" · ", said);
        }
    }
    public static LoopCounts Read(JsonElement value) =>
        new(value.Int("tabs") ?? 0, value.Int("opens") ?? 0, value.Int("visits") ?? 0, value.Int("shares") ?? 0, value.Int("references") ?? 0);
}

public sealed record LoopDirectory(string Id, string Name, string RootPath, bool IsApp, string? Provider, bool Cloud, bool Active, bool Available, bool Offline,
    string? SnapshotId, int FileCount, int ListedCount, string? Issue, DateTimeOffset? CreatedAt, DateTimeOffset? AddedAt, DateTimeOffset? LastEditedAt, DateTimeOffset? LastUsedAt, double Activity)
{
    public static LoopDirectory? Read(JsonElement value) => value.Str("id") is not { } id ? null : new(id, value.Str("name") ?? "", value.Str("rootPath") ?? "", value.Str("kind") == "app",
        value.Str("provider"), value.Bool("cloud") == true, value.Bool("active") ?? true, value.Bool("available") ?? true, value.Bool("offline") == true, value.Str("snapshotId"),
        value.Int("fileCount") ?? 0, value.Int("listedCount") ?? 0, value.Str("issue"), value.When("createdAt"), value.When("addedAt"), value.When("lastEditedAt"), value.When("lastUsedAt"), value.Num("activity") ?? 0);

    /// <summary>What the directory's page says under its name. A home folder is written the way Windows people know it.</summary>
    public string Place(string home, DateTimeOffset? now = null)
    {
        var place = IsApp ? "From your connected account" : home.Length > 0 && RootPath.StartsWith(home, StringComparison.OrdinalIgnoreCase) ? "~" + RootPath[home.Length..] : RootPath;
        var parts = new List<string> { place };
        if (!Active) parts.Add("Paused: suggestions are off for this directory");
        else if (Offline) parts.Add("Offline");
        if (AddedAt != null) parts.Add("Added " + LoopFormat.Ago(AddedAt, now));
        if (LastUsedAt != null) parts.Add("Last used " + LoopFormat.Ago(LastUsedAt, now));
        return string.Join(" · ", parts);
    }
}

public sealed record LoopSource(string Id, string DirectoryId, string Path, string Name, string Kind, long Size, string? ContentHash,
    DateTimeOffset? ModifiedAt, DateTimeOffset? CreatedAt, DateTimeOffset? LastUsedAt, LoopCounts Counts, int ActiveShares, double Activity, string? FileType, bool CanShareLink)
{
    public string Folder { get; } = LoopFormat.Folder(Path);
    public string Extension { get; } = LoopFormat.Extension(Name);
    public bool IsCode => FileType is "code" or "yaml";
    public static LoopSource? Read(JsonElement value) => value.Str("id") is not { } id || value.Str("path") is not { } path ? null : new(id, value.Str("directoryId") ?? "", path,
        value.Str("name") ?? LoopFormat.Name(path), value.Str("kind") ?? "other", (long)(value.Num("size") ?? 0), value.Str("contentHash"), value.When("modifiedAt"), value.When("createdAt"), value.When("lastUsedAt"),
        LoopCounts.Read(value.Get("counts")), value.Int("activeShares") ?? 0, value.Num("activity") ?? 0, value.Str("fileType"), value.Bool("shareable") ?? true);
}

public sealed record LoopActor(string Name, string Type)
{
    public static LoopActor? Read(JsonElement value) => value.IsObject() ? new(value.Str("name") ?? "Someone", value.Str("type") ?? "") : null;
    public bool IsYou => Type == "HUMAN_SELF";
}

public sealed record LoopEntry(string Id, string DirectoryId, DateTimeOffset? At, string Change, string? Path, string? PreviousPath, string? FileId, int? FileCount, string? Source, LoopActor? Actor)
{
    public (int Added, int Removed, string Unit)? Text { get; init; }
    public int Values { get; init; }
    public int Recalculated { get; init; }
    public (string? Label, string? Before, string? After)? First { get; init; }

    public static LoopEntry? Read(JsonElement value)
    {
        if (value.Str("id") is not { } id) return null;
        var values = value.Get("valueChanges");
        var first = values.Get("first");
        var text = value.Get("textChanges");
        return new(id, value.Str("directoryId") ?? "", value.When("at"), value.Str("change") ?? "edited", value.Str("path"), value.Str("previousPath"), value.Str("fileId"), value.Int("fileCount"),
            value.Str("source"), LoopActor.Read(value.Get("actor")))
        {
            Text = text.IsObject() ? (text.Int("added") ?? 0, text.Int("removed") ?? 0, text.Str("unit") ?? "line") : null,
            Values = values.Int("count") ?? 0, Recalculated = values.Int("recalculated") ?? 0,
            First = first.IsObject() ? (first.Str("label"), first.Str("beforeDisplay") ?? first.Str("before"), first.Str("afterDisplay") ?? first.Str("after")) : null,
        };
    }

    public string? ValueCaption(string directory)
    {
        if (Change != "edited" || Values == 0) return null;
        var recalculated = Math.Min(Recalculated, Values);
        var typed = Values - recalculated;
        static bool Quotable(string value) => value.Length <= 40 && !value.Contains('\n') && !value.Contains('\r');
        if ((typed == 1 || Values == 1) && First is { Before: { } before, After: { } after } first && Quotable(before) && Quotable(after))
            return (first.Label != null ? first.Label + " " : "") + before + " → " + after;
        return typed == 0 ? $"{LoopFormat.Of(recalculated, "value")} recalculated · {directory}" : $"{LoopFormat.Of(typed, "value")} changed · {directory}";
    }
}

public sealed record LoopLink(string Id, string Kind, string Url, string DirectoryId, string? Path, string? FileId, string? Name, string? Locator, string Scope, string Status, bool Drifted, DateTimeOffset? CreatedAt, DateTimeOffset? ExpiresAt)
{
    public static LoopLink? Read(JsonElement value) => value.Str("id") is not { } id ? null : new(id, value.Str("kind") ?? "", value.Str("url") ?? "", value.Str("directoryId") ?? "", value.Str("path"), value.Str("fileId"),
        value.Str("name"), value.Str("locator"), value.Str("scope") ?? "", value.Str("status") ?? "", value.Bool("drifted") == true, value.When("createdAt"), value.When("expiresAt")) { Token = value.Str("token") ?? "" };
    public string Token { get; init; } = "";
    public string Shares => Scope switch { "INDEXED" => "Cited part", "REDACTED" => "Redacted", "MARKED" => "Marked up", _ => "Whole file" };
    public string Title => Name ?? LoopFormat.Name(Path ?? Url);
}

public sealed record LoopReceived(string Id, string Url, string DirectoryId, string Path, string? FileId, DateTimeOffset? ReceivedAt)
{
    public static LoopReceived? Read(JsonElement value) => value.Str("id") is not { } id ? null
        : new(id, value.Str("url") ?? "", value.Str("directoryId") ?? "", value.Str("path") ?? "", value.Str("fileId"), value.When("receivedAt"));
    public string Host => Uri.TryCreate(Url, UriKind.Absolute, out var url) ? url.Host : Url;
}

/// <summary>One value a document cites from a source, and how it stands now.</summary>
public sealed record LoopCitation(string Id, string? Status, string? DocumentDirectoryId, string? DocumentPath, string? DocumentFileId, string? Text, string? Label, string? Linked, string? Current, string? Issue)
{
    public static LoopCitation Read(JsonElement value) => new(value.Str("id") ?? "", value.Str("status"), value.Str("documentDirectoryId"), value.Str("documentPath"), value.Str("documentFileId"), value.Str("text"), value.Str("label"),
        value.Str("linkedDisplay") ?? value.Str("linkedValue"), value.Str("currentDisplay") ?? value.Str("currentValue"), value.Str("issue")) { Anchor = LoopAnchor.Read(value.Get("anchor")) };
    /// <summary>Where in the source it is.</summary>
    public LoopAnchor? Anchor { get; init; }
    public string DocumentName => LoopFormat.Name(DocumentPath ?? "its document");
    public LoopHealth Health => LoopImpact.HealthOf(Status);
    public string Words => Health == LoopHealth.Changed ? $"{Linked ?? Text} → {Current ?? "?"}" : $"“{(string.IsNullOrEmpty(Text) ? Linked : Text)}”";
}

public sealed record LoopReviewItem(string Id, string Kind, string Title, string DirectoryId, string? Path, string? FileId, string[] Documents, string Detail, LoopCitation[] Links, string? Before, string? After, string? Claim)
{
    public static LoopReviewItem? Read(JsonElement value) => value.Str("id") is not { } id ? null : new(id, value.Str("kind") ?? "", value.Str("title") ?? "", value.Str("directoryId") ?? "", value.Str("path"), value.Str("fileId"),
        value.Strings("documents"), value.Str("detail") ?? "", value.Items("links").Select(LoopCitation.Read).ToArray(), value.Str("beforeDisplay") ?? value.Str("before"), value.Str("afterDisplay") ?? value.Str("after"), value.Str("claim"));
    public string? ChangeLine => Before == null || After == null || Before == After ? null : $"{Before} → {After}" + (string.IsNullOrWhiteSpace(Claim) ? "" : $" · “{Claim.Trim()}”");
    public string KindName => Kind switch
    {
        "directory" => "Directory", "changed" => "Value changed", "missing" => "Source missing", "unverified" => "To verify", "drifted" => "Changed since shared", "unreadable" => "Not fully read", _ => "To review",
    };
    public string CitedIn => Documents.Length switch
    {
        0 => "—", 1 => LoopFormat.Name(Documents[0]), _ => $"{LoopFormat.Name(Documents[0])} and {Documents.Length - 1} more",
    };
}

public sealed record LoopEdge(string From, string To, string Kind, double Weight, string? Status, int? LinkCount, (string? From, string? Text)[] Reasons, LoopCitation[] Links)
{
    public static LoopEdge? Read(JsonElement value) => value.Str("from") is not { } from || value.Str("to") is not { } to ? null : new(from, to, value.Str("kind") ?? "", value.Num("weight") ?? 1, value.Str("status"), value.Int("linkCount"),
        value.Items("reasons").Select(reason => (reason.Str("from"), reason.Str("text"))).ToArray(), value.Items("links").Select(LoopCitation.Read).ToArray());
}

/// <summary>Everything The Loop shows, as the server last told it.</summary>
public sealed class LoopOverview
{
    public DateTimeOffset? GeneratedAt { get; private init; }
    public bool Truncated { get; private init; }
    public bool HistoryTruncated { get; private init; }
    public IReadOnlyList<LoopDirectory> Directories { get; private init; } = [];
    public IReadOnlyList<LoopSource> Sources { get; private init; } = [];
    public IReadOnlyList<LoopEntry> History { get; private init; } = [];
    public IReadOnlyList<LoopLink> Outgoing { get; private init; } = [];
    public IReadOnlyList<LoopReceived> Received { get; private init; } = [];
    public IReadOnlyList<LoopReviewItem> Review { get; private init; } = [];
    public int ReviewTotal { get; private init; }
    public bool ReviewTruncated { get; private init; }
    public int Dismissed { get; private init; }
    public IReadOnlyList<LoopEdge> Edges { get; private init; } = [];
    private Dictionary<string, LoopSource> byId = [];
    private Dictionary<string, LoopDirectory> directoryById = [];
    public static readonly LoopOverview Empty = new();

    private static List<T> All<T>(JsonElement value, string name, Func<JsonElement, T?> read) where T : class => value.Items(name).Select(read).OfType<T>().ToList();

    public static LoopOverview Read(JsonElement value)
    {
        var review = All(value, "review", LoopReviewItem.Read);
        var overview = new LoopOverview
        {
            GeneratedAt = value.When("generatedAt"), Truncated = value.Bool("truncated") == true, HistoryTruncated = value.Bool("historyTruncated") == true,
            Directories = All(value, "directories", LoopDirectory.Read), Sources = All(value, "sources", LoopSource.Read), History = All(value, "history", LoopEntry.Read),
            Outgoing = All(value.Get("links"), "outgoing", LoopLink.Read), Received = All(value.Get("links"), "received", LoopReceived.Read),
            Review = review, ReviewTotal = value.Int("reviewTotal") ?? review.Count, ReviewTruncated = value.Bool("reviewTruncated") == true, Dismissed = value.Int("dismissedReviewCount") ?? 0,
            Edges = All(value.Get("network"), "edges", LoopEdge.Read),
        };
        foreach (var source in overview.Sources) overview.byId.TryAdd(source.Id, source);
        foreach (var directory in overview.Directories) overview.directoryById.TryAdd(directory.Id, directory);
        return overview;
    }

    public LoopSource? Source(string? id) => id != null && byId.TryGetValue(id, out var source) ? source : null;
    public LoopDirectory? Directory(string? id) => id != null && directoryById.TryGetValue(id, out var directory) ? directory : null;
    public string DirectoryName(string? id) => Directory(id)?.Name ?? "Removed directory";
}

public enum LoopOrder { LastEdited, RecentlyUsed, Oldest, Newest }
public enum LoopUse { All, Used, Shared }

/// <summary>The orders and filters over directories and files. Mirrors LoopOrder and LoopKindFilter.</summary>
public static class LoopLists
{
    public static string Title(this LoopOrder order) => order switch { LoopOrder.LastEdited => "Last Edited", LoopOrder.RecentlyUsed => "Recently Used", LoopOrder.Oldest => "Oldest", _ => "Newest" };

    private static List<T> Ordered<T>(IEnumerable<T> items, bool ascending, Func<T, DateTimeOffset?> date, Func<T, string> name)
    {
        var dated = items.Select(item => (item, at: date(item))).ToList();
        var known = dated.Where(pair => pair.at != null);
        var sorted = ascending ? known.OrderBy(pair => pair.at) : known.OrderByDescending(pair => pair.at);
        return sorted.ThenBy(pair => name(pair.item), LoopFormat.Natural).Concat(dated.Where(pair => pair.at == null).OrderBy(pair => name(pair.item), LoopFormat.Natural)).Select(pair => pair.item).ToList();
    }
    public static List<LoopDirectory> Sorted(this LoopOrder order, IEnumerable<LoopDirectory> directories) => Ordered(directories, order == LoopOrder.Oldest, directory => order switch
    {
        LoopOrder.LastEdited => directory.LastEditedAt, LoopOrder.RecentlyUsed => directory.LastUsedAt, _ => directory.CreatedAt ?? directory.AddedAt,
    }, directory => directory.Name);
    public static List<LoopSource> Sorted(this LoopOrder order, IEnumerable<LoopSource> sources) => Ordered(sources, order == LoopOrder.Oldest, source => order switch
    {
        LoopOrder.LastEdited => source.ModifiedAt, LoopOrder.RecentlyUsed => source.LastUsedAt, _ => source.CreatedAt ?? source.ModifiedAt,
    }, source => source.Path);
    /// <summary>Pinned directories first, both halves keeping their order.</summary>
    public static List<LoopDirectory> Pinned(IReadOnlyCollection<LoopDirectory> directories, ICollection<string> pinned) =>
        [.. directories.Where(directory => pinned.Contains(directory.Id)), .. directories.Where(directory => !pinned.Contains(directory.Id))];

    /// <summary>The server's kinds, in the order the filter lists them. The first keeps everything.</summary>
    public static readonly (string? Kind, string Title, string One)[] Kinds =
    [
        (null, "All Kinds", "File"), ("document", "Documents", "Document"), ("spreadsheet", "Spreadsheets", "Spreadsheet"), ("pdf", "PDFs", "PDF"), ("presentation", "Presentations", "Slides"), ("model", "3D Models", "3D model"),
        ("drawing", "Drawings", "Drawing"), ("image", "Images", "Image"), ("text", "Notes and Text", "Text"), ("code", "Code and Data", "Code"), ("other", "Other Files", "File"),
    ];
    public static string KindTitle(string? kind) => Kinds.FirstOrDefault(entry => entry.Kind == kind).Title ?? "Other Files";
    public static string KindName(string kind) => kind == "video" ? "Video" : Kinds.FirstOrDefault(entry => entry.Kind == kind).One ?? "File";

    public static bool Keeps(this LoopUse use, LoopSource source) => use switch { LoopUse.Used => source.Counts.Total > 0, LoopUse.Shared => source.ActiveShares > 0, _ => true };

    // MARK: Search chips

    public const int MaxChips = 4, MaxRecents = 5, MaxSuggestions = 6;
    private static bool Same(string a, string b) => string.Equals(a.Trim(), b.Trim(), StringComparison.CurrentCultureIgnoreCase);
    public enum RowKind { Query, Recent, Suggestion }

    /// <summary>What the search offers: the words typed, recent searches while nothing is, and names holding them.</summary>
    public static List<(string Label, RowKind Kind)> SearchRows(string query, IReadOnlyCollection<string> chips, IEnumerable<string> recents, IEnumerable<string> terms, int limit = MaxSuggestions)
    {
        var typed = query.Trim();
        var rows = new List<(string, RowKind)>();
        bool Free(string term) => !chips.Any(chip => Same(chip, term));
        if (typed.Length == 0) return recents.Where(Free).Take(MaxRecents).Select(term => (term, RowKind.Recent)).ToList();
        if (Free(typed)) rows.Add((typed, RowKind.Query));
        rows.AddRange(terms.Where(term => term.Contains(typed, StringComparison.CurrentCultureIgnoreCase) && !Same(term, typed) && Free(term)).Distinct(StringComparer.CurrentCultureIgnoreCase)
            .OrderBy(term => term.StartsWith(typed, StringComparison.CurrentCultureIgnoreCase) ? 0 : 1).Take(limit).Select(term => (term, RowKind.Suggestion)));
        return rows;
    }
    /// <summary>The filters after adding one. A fifth pushes out the first.</summary>
    public static List<string> Adding(IEnumerable<string> chips, string term) => chips.Where(chip => !Same(chip, term)).Append(term.Trim()).Where(chip => chip.Length > 0).TakeLast(MaxChips).ToList();
    public static List<string> Remembering(IEnumerable<string> recents, string term) => recents.Where(recent => !Same(recent, term)).Prepend(term.Trim()).Where(recent => recent.Length > 0).Take(MaxRecents).ToList();
    /// <summary>Every filter must be in the file's name, folder, directory or kind.</summary>
    public static bool Matches(LoopSource source, string directory, IEnumerable<string> chips)
    {
        string? text = null;
        return chips.All(chip => (text ??= $"{source.Path}\n{directory}\n{KindName(source.Kind)}\n{KindTitle(source.Kind)}").Contains(chip, StringComparison.CurrentCultureIgnoreCase));
    }
}

/// <summary>The top or bottom thirty files by one column. Mirrors LoopRank.</summary>
public sealed record LoopRank(bool ByUse, bool MostFirst)
{
    public const int Limit = 30;
    public static LoopRank? After(LoopRank? current, bool byUse) => current?.ByUse != byUse ? new(byUse, true) : current.MostFirst ? new(byUse, false) : null;
    public List<LoopSource> Ranked(IEnumerable<LoopSource> sources)
    {
        IOrderedEnumerable<LoopSource> sorted;
        if (ByUse) sorted = (MostFirst ? sources.OrderByDescending(source => source.Counts.Total) : sources.OrderBy(source => source.Counts.Total)).ThenByDescending(source => source.ModifiedAt ?? DateTimeOffset.MinValue);
        else
        {
            sorted = sources.OrderBy(source => source.ModifiedAt == null ? 1 : 0);
            sorted = MostFirst ? sorted.ThenByDescending(source => source.ModifiedAt) : sorted.ThenBy(source => source.ModifiedAt);
        }
        return sorted.ThenBy(source => source.Path, LoopFormat.Natural).Take(Limit).ToList();
    }
    public string Order => (ByUse, MostFirst) switch { (true, true) => "most used first", (true, false) => "least used first", (false, true) => "last edited first", _ => "edited longest ago first" };
    public string Caption(int count) => (count > Limit ? $"{(MostFirst ? "Top" : "Bottom")} {Limit} of {LoopFormat.Of(count, "file")}" : LoopFormat.Of(count, "file")) + " · " + Order;
    public static string Help(LoopRank? current, bool byUse) => After(current, byUse) is { } next ? $"Show the {(next.MostFirst ? "top" : "bottom")} {Limit}, {next.Order}" : "Show every file again";
}

/// <summary>The counts over the file list. Mirrors LoopLibrarySummary.</summary>
public sealed class LoopSummary
{
    public int Total, ChangedThisWeek, ActiveLinks, AllLinks, Drifted, Expiring;
    public Dictionary<string, int> Kinds { get; } = [];
    public LoopSummary(LoopOverview overview, string? directoryId = null, DateTimeOffset? time = null)
    {
        var now = time ?? DateTimeOffset.Now;
        bool Here(string id) => directoryId == null || id == directoryId;
        foreach (var source in overview.Sources.Where(source => Here(source.DirectoryId))) { Total++; Kinds[source.Kind] = Kinds.GetValueOrDefault(source.Kind) + 1; }
        var seen = new HashSet<string>();
        foreach (var entry in overview.History.Where(entry => Here(entry.DirectoryId) && entry.At >= now.AddDays(-7) && entry.Change != "directory-added"))
            ChangedThisWeek += entry.FileId is { } id ? seen.Add(id) ? 1 : 0 : entry.FileCount ?? 0;
        foreach (var link in overview.Outgoing.Where(link => Here(link.DirectoryId)))
        {
            AllLinks++;
            if (link.Status != "active") continue;
            ActiveLinks++;
            if (link.Drifted) Drifted++;
            if (link.ExpiresAt <= now.AddDays(7)) Expiring++;
        }
    }
    public string EditedHelp => $"{LoopFormat.Of(ChangedThisWeek, "file")} edited this week · Show recent changes";
    public string LinksHelp
    {
        get
        {
            var parts = new List<string> { LoopFormat.Of(ActiveLinks, "working link") + (AllLinks > ActiveLinks ? $" of {LoopFormat.Count(AllLinks)}" : "") };
            if (Drifted > 0) parts.Add($"{LoopFormat.Count(Drifted)} drifted");
            if (Expiring > 0) parts.Add(Expiring == 1 ? "1 expires soon" : $"{LoopFormat.Count(Expiring)} expire soon");
            return string.Join(" · ", parts) + " · Show links";
        }
    }
}

/// <summary>A directory's folders and files, as the sidebar unfolds them.</summary>
public sealed class LoopTree
{
    public sealed record Row(string Path, string Name, int Depth, LoopSource? File);
    private readonly Dictionary<string, List<LoopSource>> files = [];
    private readonly Dictionary<string, List<string>> folders = [];
    public LoopTree(IEnumerable<LoopSource> sources)
    {
        foreach (var source in sources)
        {
            if (!files.TryGetValue(source.Folder, out var list)) files[source.Folder] = list = [];
            list.Add(source);
        }
        var known = new HashSet<string>();
        foreach (var folder in files.Keys.ToArray())
            for (var path = folder; path.Length > 0 && known.Add(path); path = LoopFormat.Folder(path))
            {
                if (!folders.TryGetValue(LoopFormat.Folder(path), out var inside)) folders[LoopFormat.Folder(path)] = inside = [];
                inside.Add(path);
            }
        foreach (var inside in folders.Values) inside.Sort((a, b) => LoopFormat.Natural.Compare(LoopFormat.Name(a), LoopFormat.Name(b)));
    }
    public bool IsEmpty => files.Count == 0;
    public List<Row> Rows(Func<string, bool> isOpen)
    {
        var rows = new List<Row>();
        void Add(string folder, int depth)
        {
            foreach (var child in folders.GetValueOrDefault(folder) ?? [])
            {
                rows.Add(new(child, LoopFormat.Name(child), depth, null));
                if (isOpen(child)) Add(child, depth + 1);
            }
            foreach (var file in files.GetValueOrDefault(folder) ?? []) rows.Add(new(file.Path, file.Name, depth, file));
        }
        Add("", 1);
        return rows;
    }
}

/// <summary>What the sidebar says about each directory. Mirrors LoopSidebarActivity.</summary>
public sealed class LoopActivity
{
    public sealed record Editor(string Id, string Name, bool IsAI, int Changes, DateTimeOffset? Last);
    public DateTimeOffset? Newest { get; }
    public Dictionary<string, LoopEntry> Latest { get; } = [];
    public Dictionary<string, LoopEntry> Files { get; } = [];
    public List<Editor> Editors { get; }
    public Dictionary<string, (int Working, int Drifted)> Links { get; } = [];
    public (int Working, int Drifted) AllLinks { get; }
    public Dictionary<string, int> Waiting { get; } = [];
    public HashSet<string> WaitingFiles { get; } = [];

    public LoopActivity(LoopOverview overview, string me = "You")
    {
        var editors = new Dictionary<string, Editor>();
        static void Keep(Dictionary<string, LoopEntry> into, string key, LoopEntry entry) { if (!into.TryGetValue(key, out var other) || entry.At > (other.At ?? DateTimeOffset.MinValue)) into[key] = entry; }
        foreach (var entry in overview.History)
        {
            if (entry.At != null && (Newest == null || entry.At > Newest)) Newest = entry.At;
            var id = EditorId(entry);
            if (entry.Change == "directory-added" || id == "lasso") continue;
            Keep(Latest, entry.DirectoryId, entry);
            if (entry.FileId is { } file) Keep(Files, file, entry);
            var known = editors.GetValueOrDefault(id) ?? new(id, EditorName(entry, me), entry.Actor?.Type == "AI_AGENT", 0, null);
            editors[id] = known with { Changes = known.Changes + 1, Last = known.Last == null || entry.At > known.Last ? entry.At : known.Last };
        }
        Editors = editors.Values.OrderByDescending(editor => editor.Last ?? DateTimeOffset.MinValue).ThenBy(editor => editor.Name, StringComparer.CurrentCulture).ToList();
        int working = 0, drifted = 0;
        foreach (var link in overview.Outgoing.Where(link => link.Status == "active"))
        {
            var here = Links.GetValueOrDefault(link.DirectoryId);
            if (link.Drifted) { here.Drifted++; drifted++; } else { here.Working++; working++; }
            Links[link.DirectoryId] = here;
        }
        AllLinks = (working, drifted);
        foreach (var item in overview.Review)
        {
            Waiting[item.DirectoryId] = Waiting.GetValueOrDefault(item.DirectoryId) + 1;
            if (item.FileId is { } file) WaitingFiles.Add(file);
        }
    }

    public static bool IsLive(DateTimeOffset? date, DateTimeOffset? now = null) => date is { } at && (now ?? DateTimeOffset.Now) - at < TimeSpan.FromMinutes(10);
    /// <summary>A directory's newest change, while it is under a day old.</summary>
    public LoopEntry? Preview(string directoryId, DateTimeOffset? now = null) => Latest.GetValueOrDefault(directoryId) is { At: { } at } entry && (now ?? DateTimeOffset.Now) - at < TimeSpan.FromDays(1) ? entry : null;
    public LoopEntry? RecentChange(string fileId, DateTimeOffset? now = null) => Files.GetValueOrDefault(fileId) is { At: { } at } entry && (now ?? DateTimeOffset.Now) - at < TimeSpan.FromDays(1) ? entry : null;

    public static string EditorId(LoopEntry entry) => ChangeWords.Who(entry.Actor, entry.Source) switch
    {
        (ChangeWords.Maker.Disk, _) => "disk", (ChangeWords.Maker.Lasso, _) => "lasso", (ChangeWords.Maker.Agent, var name) => "agent:" + name.ToLowerInvariant(),
        (_, var name) => entry.Actor!.IsYou ? "self" : "person:" + name.ToLowerInvariant(),
    };
    public static string EditorName(LoopEntry entry, string me) => entry.Actor?.IsYou == true ? me : ChangeWords.Who(entry.Actor, entry.Source).Name;
    public static string LinkWords(int working, int drifted, int received)
    {
        var parts = new List<string>();
        if (working > 0) parts.Add(LoopFormat.Of(working, "link") + " working");
        if (drifted > 0) parts.Add(drifted == 1 ? "1 changed since it was shared" : $"{drifted} changed since they were shared");
        if (received > 0) parts.Add($"{received} received");
        return parts.Count == 0 ? "No shared links" : string.Join(" · ", parts);
    }
    /// <summary>Two letters that stand for a directory: "Client Files" is CF, "Payroll" PA.</summary>
    public static string Monogram(string name)
    {
        var words = new string(name.Select(letter => char.IsLetterOrDigit(letter) ? letter : ' ').ToArray()).Split(' ', StringSplitOptions.RemoveEmptyEntries);
        var letters = words.Length >= 2 ? $"{words[0][0]}{words[1][0]}" : (words.FirstOrDefault() ?? name) is var only && only.Length > 2 ? only[..2] : only;
        return letters.ToUpperInvariant();
    }
}

/// <summary>Which viewer a file opens in. Mirrors LoopViewerKind; other formats show their picture or their text.</summary>
public enum LoopViewer { Pages, Sheet, Slides, Code, Text, Wireframe, Mesh, Plan, LandXml, Picture, Media, Document, Other }

public static class LoopFiles
{
    private const long MaximumCodeBytes = 5_000_000;
    public static LoopViewer Viewer(LoopSource source)
    {
        if (source.Size <= MaximumCodeBytes)
        {
            if (source.IsCode) return LoopViewer.Code;
            if (source.Extension is "txt" or "text" or "md" or "markdown" or "mdx" or "qmd" or "rmd") return LoopViewer.Text;
        }
        return Viewer(source.Extension);
    }
    public static LoopViewer Viewer(string extension) => extension switch
    {
        "step" or "stp" => LoopViewer.Wireframe,
        "dxf" or "ifc" => LoopViewer.Plan,
        "landxml" => LoopViewer.LandXml,
        "stl" or "obj" or "ply" => LoopViewer.Mesh,
        "xlsx" or "xlsm" or "xls" or "csv" or "tsv" => LoopViewer.Sheet,
        "pptx" => LoopViewer.Slides,
        "pdf" => LoopViewer.Pages,
        "docx" => LoopViewer.Document,
        "png" or "jpg" or "jpeg" or "gif" or "bmp" or "tif" or "tiff" or "webp" or "heic" or "ico" => LoopViewer.Picture,
        "mp4" or "mov" or "m4v" or "wmv" or "avi" or "mp3" or "m4a" or "wav" => LoopViewer.Media,
        _ => LoopViewer.Other,
    };
    public static string? Hint(LoopViewer viewer) => viewer switch
    {
        LoopViewer.Wireframe or LoopViewer.Mesh => "Drag to rotate · scroll to zoom · right-drag to move",
        LoopViewer.Plan or LoopViewer.LandXml => "Drag to move · scroll to zoom",
        _ => null,
    };

    private static readonly Dictionary<string, (string What, string Export)> Native = new()
    {
        ["sldprt"] = ("SolidWorks parts", "STEP"), ["sldasm"] = ("SolidWorks assemblies", "STEP"), ["slddrw"] = ("SolidWorks drawings", "DXF"), ["ipt"] = ("Inventor parts", "STEP"), ["iam"] = ("Inventor assemblies", "STEP"),
        ["f3d"] = ("Fusion designs", "STEP"), ["catpart"] = ("CATIA parts", "STEP"), ["catproduct"] = ("CATIA products", "STEP"), ["x_t"] = ("Parasolid models", "STEP"), ["x_b"] = ("Parasolid models", "STEP"),
        ["igs"] = ("IGES models", "STEP"), ["iges"] = ("IGES models", "STEP"), ["3dm"] = ("Rhino models", "STEP"), ["dwg"] = ("AutoCAD DWG drawings", "DXF"), ["dgn"] = ("MicroStation drawings", "DXF"), ["rvt"] = ("Revit models", "IFC"),
    };
    private static readonly string[] Drawn = ["step", "stp", "ifc", "dxf", "stl", "obj", "pdf"];
    private static string Stem(string name) => (name.LastIndexOf('.') is > 0 and var dot ? name[..dot] : name).ToLowerInvariant();
    public static bool IsNativeCad(string extension) => Native.ContainsKey(extension);
    /// <summary>A drawable copy saved beside a CAD app's own file, under the same name.</summary>
    public static LoopSource? Export(LoopSource source, IEnumerable<LoopSource> files)
    {
        if (!Native.ContainsKey(source.Extension)) return null;
        var named = files.Where(file => file.Id != source.Id && file.DirectoryId == source.DirectoryId && file.Folder == source.Folder && Stem(file.Name) == Stem(source.Name)).ToArray();
        return Drawn.Select(kind => named.FirstOrDefault(file => file.Extension == kind)).FirstOrDefault(file => file != null);
    }
    public static string? CadNote(LoopSource source, LoopSource? export) => !Native.TryGetValue(source.Extension, out var format) ? null
        : export != null ? $"Shown from {export.Name}, saved beside it. Lasso can’t open {format.What} themselves."
        : $"Lasso can’t open {format.What}. Save a {format.Export} copy beside it under the same name and it shows here.";

    private static readonly Dictionary<string, string> Suggested = new()
    {
        ["f3d"] = "Autodesk Fusion", ["f3z"] = "Autodesk Fusion", ["step"] = "Autodesk Fusion or FreeCAD", ["stp"] = "Autodesk Fusion or FreeCAD", ["iges"] = "Autodesk Fusion or FreeCAD", ["igs"] = "Autodesk Fusion or FreeCAD",
        ["sldprt"] = "SOLIDWORKS", ["sldasm"] = "SOLIDWORKS", ["ipt"] = "Autodesk Inventor", ["iam"] = "Autodesk Inventor", ["dwg"] = "AutoCAD", ["dxf"] = "AutoCAD", ["rvt"] = "Autodesk Revit",
        ["ifc"] = "a BIM app such as Revit or BIMcollab", ["3dm"] = "Rhino", ["catpart"] = "CATIA", ["x_t"] = "Parasolid-based CAD", ["xlsx"] = "Microsoft Excel", ["docx"] = "Microsoft Word", ["pptx"] = "Microsoft PowerPoint",
    };
    public static string NoEditor(string extension) => $"No app on this PC edits {(extension.Length == 0 ? "this file" : $".{extension} files")}."
        + (Suggested.TryGetValue(extension, out var app) ? $" Install {app} to edit it." : "");

    private static readonly Dictionary<string, string> GoogleNative = new() { ["gdoc"] = "Google Docs", ["gsheet"] = "Google Sheets", ["gslides"] = "Google Slides", ["gdraw"] = "Google Drawings", ["gform"] = "Google Forms" };
    /// <summary>The page a Google Drive shortcut file stands for, if it names one of Google's own.</summary>
    public static (string App, Uri Page)? GooglePage(string extension, string text)
    {
        if (!GoogleNative.TryGetValue(extension, out var app)) return null;
        try
        {
            using var json = JsonDocument.Parse(text);
            if (Uri.TryCreate(json.RootElement.Str("url"), UriKind.Absolute, out var url) && url.Scheme == "https"
                && url.Host.ToLowerInvariant() is "docs.google.com" or "drive.google.com" or "sheets.google.com" or "slides.google.com") return (app, url!);
            var id = json.RootElement.Str("doc_id") ?? json.RootElement.Str("resource_id");
            return !string.IsNullOrEmpty(id) && id.All(letter => char.IsAsciiLetterOrDigit(letter) || letter is '-' or '_' or ':') ? (app, new("https://drive.google.com/open?id=" + id)) : null;
        }
        catch (JsonException) { return null; }
    }
}
