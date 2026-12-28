using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Lasso.Windows.Core;

public sealed record ReviewActor(string Id, string? Name, string? Type)
{
    public const string MeId = "human:desktop";
    /// <summary>The name this PC's account goes by, set when the app starts.</summary>
    public static string MyName { get; set; } = "You";
    public static ReviewActor? Read(JsonElement value) => value.IsObject() ? new(value.Str("id") ?? "", value.Str("name"), value.Str("type")) : null;
    public bool IsMe => Id == MeId;
    public bool IsYou => IsMe || Type == "HUMAN_SELF";
    public bool IsAI => Type == "AI_AGENT";
    public string Shown => IsMe ? MyName : string.IsNullOrEmpty(Name) ? "Someone" : Name;
    /// <summary>How they are written in the middle of a sentence's start: "You" or their name.</summary>
    public string Lead => IsMe ? "You" : Shown;
}

public sealed record Reviewer(string Name, string Email)
{
    public static Reviewer Read(JsonElement value) => new(value.Str("name") ?? value.Str("email") ?? "", value.Str("email") ?? "");
    /// <summary>A name made from an address: jo.smith@… is "Jo Smith".</summary>
    public static Reviewer From(string address)
    {
        var email = address.Trim().ToLowerInvariant();
        return new(string.Join(" ", email.Split('@')[0].Split(['.', '-', '_'], StringSplitOptions.RemoveEmptyEntries).Select(LoopFormat.Capitalized)), email);
    }
    public static bool IsAddress(string text) => Regex.IsMatch(text.Trim(), @"^[^\s@]+@[^\s@]+\.[A-Za-z]{2,}$");
}

/// <summary>One row of the review inbox: a folder's edits, or a review someone asked for.</summary>
public sealed record InboxItem(string Id, string DirectoryId, string? RequestId, string Folder, string Title, string Preview, ReviewActor[] From, Reviewer[] Reviewers, DateTimeOffset? At, DateTimeOffset? ApprovedAt,
    string? Priority, int? Number, int Files, int? Viewed, int OpenThreads, string State, bool Snoozed, DateTimeOffset? SnoozedUntil, string[] Paths)
{
    public bool IsRequest => RequestId != null;
    public bool IsWaiting => State == "open" && !Snoozed && (IsRequest || Files > 0);
    public InboxTab? Tab => State == "approved" ? InboxTab.Approved : State != "open" || !IsRequest && Files == 0 ? null : Snoozed ? InboxTab.Snoozed : InboxTab.Open;
    public Dictionary<string, string> Reference => IsRequest ? new() { ["requestId"] = RequestId! } : new() { ["directoryId"] = DirectoryId };
    public string NoteTitle => IsRequest ? Title : Folder;
    public string FromWords => From.Length == 0 ? "Someone" : IsRequest ? From[0].Shown : From.Length > 2 ? $"{ReviewWords.Names([From[0]])} +{From.Length - 1}" : ReviewWords.Names(From);
    internal string Search => string.Join('\n', new[] { Title, Folder, Preview, Number != null ? $"#{Number}" : "" }.Concat(From.Select(person => person.Shown)).Concat(Reviewers.SelectMany(person => new[] { person.Name, person.Email })).Concat(Paths));
}

public enum InboxTab { Open, Snoozed, Approved }
public enum InboxSort { Newest, Oldest, Priority }

/// <summary>The order, tabs, picks and snoozes of the review inbox. Mirrors LoopInbox.</summary>
public static class Inbox
{
    public static List<InboxItem> Read(JsonElement answer)
    {
        static (bool, DateTimeOffset?) Snooze(JsonElement value) => (value.Get("snooze").IsObject(), value.Get("snooze").When("until"));
        var names = new Dictionary<string, string>();
        var items = new List<InboxItem>();
        foreach (var folder in answer.Items("folders"))
        {
            var id = folder.Str("directoryId") ?? "";
            var name = names[id] = folder.Str("name") ?? "";
            var (snoozed, until) = Snooze(folder);
            var files = folder.Int("files") ?? 0;
            items.Add(new("folder:" + id, id, null, name, LoopFormat.Of(files, "file") + " edited", FileNames(folder.Strings("paths"), files), folder.Items("people").Select(ReviewActor.Read).OfType<ReviewActor>().ToArray(), [], folder.When("at"),
                folder.When("approvedAt"), null, null, files, folder.Int("viewed"), folder.Int("openThreads") ?? 0, folder.Str("state") ?? "", snoozed, until, folder.Strings("paths")));
        }
        foreach (var request in answer.Items("requests"))
        {
            var id = request.Str("directoryId") ?? "";
            var (snoozed, until) = Snooze(request);
            var files = request.Int("files") ?? 0;
            var note = (request.Str("note") ?? "").Split('\n', StringSplitOptions.RemoveEmptyEntries).FirstOrDefault() ?? "";
            var title = request.Str("title");
            items.Add(new("request:" + request.Str("id"), id, request.Str("id"), names.GetValueOrDefault(id, ""), string.IsNullOrEmpty(title) ? $"Review #{request.Int("number")}" : title,
                note.Length > 0 ? note : FileNames(request.Strings("paths"), files), ReviewActor.Read(request.Get("requestedBy")) is { } by ? [by] : [], request.Items("reviewers").Select(Reviewer.Read).ToArray(), request.When("at"), request.When("approvedAt"),
                Priority(request.Str("priority")), request.Int("number"), files, null, request.Int("openThreads") ?? 0, request.Str("state") ?? "", snoozed, until, request.Strings("paths")));
        }
        return items;
    }
    public static string Priority(string? saved) => saved is "low" or "high" ? saved : "medium";
    public static string FileNames(string[] paths, int total)
    {
        if (paths.Length == 0) return LoopFormat.Of(total, "file");
        var more = Math.Max(total, paths.Length) - Math.Min(2, paths.Length);
        return string.Join(", ", paths.Take(2).Select(LoopFormat.Name)) + (more > 0 ? $" and {LoopFormat.Count(more)} more" : "");
    }

    public static List<InboxItem> List(IEnumerable<InboxItem> items, InboxTab tab, InboxSort sort, string search, string? keeping = null)
    {
        var words = search.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries);
        var shown = items.Where(item => (item.Tab == tab || tab == InboxTab.Open && item.Tab == null && item.Id == keeping) && words.All(word => item.Search.Contains(word, StringComparison.CurrentCultureIgnoreCase)));
        DateTimeOffset When(InboxItem item) => (tab == InboxTab.Approved ? item.ApprovedAt ?? item.At : item.At) ?? DateTimeOffset.MinValue;
        return (sort switch
        {
            InboxSort.Oldest => shown.OrderBy(When),
            InboxSort.Priority => shown.OrderBy(item => item.Priority switch { "high" => 0, "low" => 2, _ => 1 }).ThenByDescending(When),
            _ => shown.OrderByDescending(When),
        }).ToList();
    }
    public static string? Step(IReadOnlyList<InboxItem> list, string? from, int by)
    {
        if (list.Count == 0) return null;
        var index = IndexOf(list, from);
        return list[index < 0 ? 0 : Math.Clamp(index + by, 0, list.Count - 1)].Id;
    }
    private static int IndexOf(IReadOnlyList<InboxItem> list, string? id) { for (var index = 0; index < list.Count; index++) if (list[index].Id == id) return index; return -1; }
    /// <summary>What opens once some leave the list: the next one down, else the last one above.</summary>
    public static string? Neighbour(IReadOnlyList<InboxItem> list, string? current, ICollection<string> leaving)
    {
        if (current == null || !leaving.Contains(current)) return current;
        var index = IndexOf(list, current);
        return list.Skip(index + 1).FirstOrDefault(item => !leaving.Contains(item.Id))?.Id ?? list.Take(Math.Max(0, index)).LastOrDefault(item => !leaving.Contains(item.Id))?.Id;
    }
    public static IEnumerable<string> Range(IReadOnlyList<InboxItem> list, string? anchor, string to)
    {
        int start = IndexOf(list, anchor), end = IndexOf(list, to);
        return start < 0 || end < 0 ? [to] : list.Skip(Math.Min(start, end)).Take(Math.Abs(end - start) + 1).Select(item => item.Id);
    }

    public sealed record Snooze(string Title, string When, DateTimeOffset? Until);
    /// <summary>The times a review can be put off to. The last waits for the next save, with no time.</summary>
    public static List<Snooze> Snoozes(DateTime now)
    {
        static DateTimeOffset At(DateTime local) => new(DateTime.SpecifyKind(local, DateTimeKind.Local));
        static string Write(DateTime time, string format) => time.ToString(format, CultureInfo.CurrentCulture);
        var choices = new List<Snooze>();
        if (now.Hour < 18)
        {
            var later = new DateTime(now.Year, now.Month, now.Day, now.Hour, now.Minute, 0).AddHours(3);
            later = later.AddMinutes((15 - later.Minute % 15) % 15);
            if (later.Date == now.Date) choices.Add(new("Later today", Write(later, "h:mm tt"), At(later)));
        }
        var tomorrow = now.Date.AddDays(1).AddHours(9);
        choices.Add(new("Tomorrow", Write(tomorrow, "ddd h:mm tt"), At(tomorrow)));
        var monday = now.Date.AddDays(((int)DayOfWeek.Monday - (int)now.DayOfWeek + 7) % 7).AddHours(9);
        while (monday <= now || (monday - now.Date).TotalDays < 2) monday = monday.AddDays(7);
        choices.Add(new("Next week", Write(monday, "ddd, MMM d"), At(monday)));
        choices.Add(new("Until the next save", "", null));
        return choices;
    }
    public static string Until(DateTimeOffset? until, DateTime now)
    {
        if (until == null) return "Until the next save";
        var local = until.Value.LocalDateTime;
        return "Until " + local.ToString(local.Date == now.Date ? "h:mm tt" : (local - now).TotalDays < 6 ? "ddd h:mm tt" : "MMM d", CultureInfo.CurrentCulture);
    }
    /// <summary>"Now", "5m", "3h", "2d", then the date.</summary>
    public static string Age(DateTimeOffset? date, DateTimeOffset now) => date == null ? "" : (now - date.Value).TotalDays >= 7 ? date.Value.LocalDateTime.ToString("MMM d", CultureInfo.CurrentCulture) : LoopFormat.Capitalized(LoopFormat.Age(date, now));
    public static string Done(string verb, IReadOnlyList<string> titles) => titles.Count == 1 ? $"{verb} “{titles[0]}”" : $"{verb} {LoopFormat.Count(titles.Count)} reviews";
}

public sealed record ReviewFile(string Path, string? FileId, string Change, string Kind, bool Viewed, int Comments, int OpenThreads, ReviewActor[] Editors)
{
    public string Name => LoopFormat.Name(Path);
    public static ReviewFile Read(JsonElement value) => new(value.Str("path") ?? "", value.Str("fileId"), value.Str("change") ?? "edited", value.Str("kind") ?? "file", value.Bool("viewed") == true, value.Int("comments") ?? 0,
        value.Int("openThreads") ?? 0, value.Items("editors").Select(ReviewActor.Read).OfType<ReviewActor>().ToArray());
    /// <summary>What is left to do with it, in the order the file list groups by.</summary>
    public string Group => OpenThreads > 0 ? "Open conversations" : Change == "removed" ? "Removed" : Viewed ? "Viewed" : "To review";
    public static readonly string[] Groups = ["Open conversations", "To review", "Viewed", "Removed"];
}

public sealed record Review(string DirectoryId, string Name, string State, string? RequestId, int? Number, string? Title, string? Note, string? Priority, ReviewActor? RequestedBy, Reviewer[] Reviewers,
    DateTimeOffset? BaseAt, ReviewActor? BaseBy, int Saves, ReviewActor[] People, int Requests, string? ApprovalId, ReviewActor? ApprovedBy, int ApprovalComments, ReviewFile[] Files, int MoreFiles)
{
    public static Review? Read(JsonElement answer)
    {
        var value = answer.Get("review");
        if (value.Str("directoryId") is not { } id) return null;
        var approval = value.Get("approval");
        return new(id, value.Str("name") ?? "", value.Str("state") ?? "", value.Str("requestId"), value.Int("number"), value.Str("title"), value.Str("note"), value.Str("priority"), ReviewActor.Read(value.Get("requestedBy")),
            value.Items("reviewers").Select(Reviewer.Read).ToArray(), value.Get("base").When("at"), ReviewActor.Read(value.Get("base").Get("approvedBy")), value.Int("saves") ?? 0,
            value.Items("people").Select(ReviewActor.Read).OfType<ReviewActor>().ToArray(), value.Int("requests") ?? 0, approval.Str("id"), ReviewActor.Read(approval.Get("by")), approval.Int("comments") ?? 0,
            value.Items("files").Select(ReviewFile.Read).ToArray(), value.Int("moreFiles") ?? 0);
    }
    public IEnumerable<ReviewFile> Viewable => Files.Where(file => file.Change != "removed");
    public int ViewedCount => Viewable.Count(file => file.Viewed);
    public int Unviewed => Viewable.Count(file => !file.Viewed);
    public int Edited => Math.Max(0, Files.Length + MoreFiles - Requests);
    /// <summary>The files as the list groups them, which J and K follow.</summary>
    public static List<ReviewFile> Ordered(IEnumerable<ReviewFile> files) => files.OrderBy(file => Array.IndexOf(ReviewFile.Groups, file.Group)).ToList();
    /// <summary>The file some places on from one, stopping at either end.</summary>
    public static string? Step(IReadOnlyList<ReviewFile> files, string? from, int by)
    {
        if (files.Count == 0) return null;
        var at = files.ToList().FindIndex(file => file.Path == from);
        return files[at < 0 ? 0 : Math.Clamp(at + by, 0, files.Count - 1)].Path;
    }
    public static string? NextUnviewed(IReadOnlyList<ReviewFile> files, string? after)
    {
        var start = files.ToList().FindIndex(file => file.Path == after) + 1;
        return files.Skip(start).Concat(files.Take(start)).FirstOrDefault(file => !file.Viewed && file.Change != "removed" && file.Path != after)?.Path;
    }
}

public sealed record ReviewComment(string Id, ReviewActor Author, ReviewActor? AskedBy, string Body, DateTimeOffset? At, string? Prompt, (string? Before, string After)? Suggestion, bool Executed);

/// <summary>Where a comment hangs: a whole file, a line, a cell or a value.</summary>
public sealed record ReviewPlace(string Path, string Kind, string? Label = null, string? Current = null, int? Line = null, string? Text = null, string? Sheet = null, int? Row = null, int? Column = null, string? Value = null,
    string? Place = null, string? ObjectId = null, string? Thread = null, string? Highlighted = null)
{
    /// <summary>What the comment box says it is on, where that is more than its label.</summary>
    public string? Title { get; init; }
    /// <summary>The whole passage, where only some of its words are being changed.</summary>
    public string? Whole { get; init; }
    public bool SuggestFirst { get; init; }
    /// <summary>Whether a new value can be suggested. Values worked out from others take notes only.</summary>
    public bool Suggestable { get; init; } = true;
    public object? Spot { get; init; }
    public string? Heading => Title ?? Label;
    /// <summary>A suggestion's before and after, or null when the highlighted words are no longer in the passage.</summary>
    public (string? Before, string After)? Suggestion(string after) => Whole == null || Current == null ? (Current, after) : ReviewHighlight.Replacing(Current, Whole, after) is { } changed ? (Whole, changed) : null;
    public string Key => string.Join('|', new object?[] { Path, Kind, Thread, Line, Sheet, Row, Column, Place, ObjectId }.Select(part => part?.ToString() ?? ""));
    /// <summary>The anchor as the server reads it, with only the parts this place has.</summary>
    public Dictionary<string, object> Anchor()
    {
        var anchor = new Dictionary<string, object> { ["kind"] = Kind };
        void Add(string name, object? value) { if (value != null) anchor[name] = value; }
        Add("thread", Thread); Add("line", Line); Add("text", Text); Add("sheet", Sheet); Add("row", Row); Add("column", Column); Add("value", Value); Add("place", Place); Add("objectId", ObjectId); Add("highlighted", Highlighted);
        if (Kind == "value") Add("label", Label);
        Add("spot", Spot);
        return anchor;
    }
}

public sealed record ReviewThread(string Id, string Path, string State, string AnchorKind, ReviewActor? By, ReviewActor? AppliedBy, bool AppliedSaved, string? Place, bool Pending, (string? Before, string After)? Suggestion,
    int? Line, string? Sheet, int? Row, int? Column, string? ObjectId, string? PositionPlace, string? Highlighted, ReviewComment[] Comments)
{
    public bool IsClosed => State is "resolved" or "applied";
    /// <summary>Where on a page or slide it is, when it hangs on words the file's reader made no part of.</summary>
    public ReviewSpot? Spot { get; init; }
    public string? Current { get; init; }
    public bool EditedByAI => State == "applied" && AppliedBy?.IsAI == true;
    public IEnumerable<ReviewActor> People => Comments.Select(comment => comment.Author).DistinctBy(person => person.Id);
    private static (string?, string)? SuggestionOf(JsonElement value) => value.IsObject() ? (value.Str("before"), value.Str("after") ?? "") : null;
    public static ReviewThread Read(JsonElement value)
    {
        JsonElement anchor = value.Get("anchor"), position = value.Get("position"), applied = value.Get("applied");
        return new(value.Str("id") ?? "", value.Str("path") ?? "", value.Str("state") ?? "open", anchor.Str("kind") ?? "file", ReviewActor.Read(value.Get("by")), ReviewActor.Read(applied.Get("by")), applied.Bool("saved") == true, value.Str("place"),
            value.Bool("pending") == true, SuggestionOf(value.Get("suggestion")), position.Int("line"), position.Str("sheet"), position.Int("row"), position.Int("column"), position.Str("objectId") ?? anchor.Str("objectId"), position.Str("place"), anchor.Str("highlighted"),
            value.Items("comments").Select(comment => new ReviewComment(comment.Str("id") ?? "", ReviewActor.Read(comment.Get("author")) ?? new("", null, null), ReviewActor.Read(comment.Get("initiatedBy")), comment.Str("body") ?? "", comment.When("at"),
                comment.Str("prompt"), SuggestionOf(comment.Get("suggestion")), comment.Str("executionId") != null)).ToArray())
        {
            Spot = ReviewSpot.Read(position.Get("spot")) ?? ReviewSpot.Read(anchor.Get("spot")), Current = value.Str("current") ?? anchor.Str("value") ?? anchor.Str("label"),
        };
    }
    public (string Lead, string Detail) Summary()
    {
        string?[] where = [Place, By?.Shown];
        string Said(params string?[] parts) => string.Join(" · ", parts.Where(part => !string.IsNullOrEmpty(part)));
        if (State == "applied" && AppliedBy?.IsAI == true)
            return ($"{AppliedBy.Shown} edited", Said(Place, Comments.LastOrDefault(comment => comment.Author.IsAI)?.AskedBy is { } asker ? $"asked by {asker.Shown}" : null));
        return (State switch { "applied" => AppliedSaved ? "Suggestion saved" : "Suggestion applied", "outdated" => "Outdated", _ => "Resolved" }, Said(where));
    }
}

/// <summary>A place on a page or slide, in shares of its size from the top left.</summary>
public sealed record ReviewSpot(int Page, double? X, double Y, double Width, double Height)
{
    public bool HasBox => X != null;
    public static ReviewSpot? Read(JsonElement value)
    {
        if ((value.Int("page") ?? value.Int("slide")) is not { } page) return null;
        var box = value.Get("bbox");
        return box.Num("x") is { } x && box.Num("y") is { } y ? new(page, x, y, box.Num("width") ?? 0, box.Num("height") ?? 0) : new(page, null, 0, 0, 0);
    }
    public bool Contains(double x, double y, double margin = 0) => X is { } left && x >= left - margin && x <= left + Width + margin && y >= Y - margin && y <= Y + Height + margin;
}

/// <summary>A passage or value the file's reader found, which a note can hang on.</summary>
public sealed record ReviewPart(string ObjectId, string? VersionId, string? Place, string? Label, string? Value, ReviewSpot? Spot, bool Editable)
{
    public static ReviewPart Read(JsonElement value) => new(value.Str("objectId") ?? "", value.Str("versionId"), value.Str("place"), value.Str("label"), value.Str("value"), ReviewSpot.Read(value.Get("spot")), value.Bool("editable") ?? true);
    public ReviewPlace At(string path, string? highlighted = null) => highlighted == null || highlighted == Value
        ? new(path, "value", Label, Value, Value: Value, Place: Place, ObjectId: ObjectId) { Title = Place ?? Label, Suggestable = Editable }
        : new(path, "value", Label, highlighted, Value: Value, Place: Place, ObjectId: ObjectId, Highlighted: highlighted) { Title = Place == null ? $"“{highlighted}”" : $"{Place} · “{highlighted}”", Whole = Value, SuggestFirst = true, Suggestable = Editable };

    /// <summary>The parts whose words hold all that was typed, noted and changed ones first.</summary>
    public static List<ReviewPart> Matching(IReadOnlyList<ReviewPart> parts, string filter, ICollection<string> first)
    {
        var words = filter.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries);
        return parts.Where(part => words.All(word => $"{part.Label} {part.Value} {part.Place}".Contains(word, StringComparison.CurrentCultureIgnoreCase))).OrderBy(part => first.Contains(part.ObjectId) ? 0 : 1).ToList();
    }
    /// <summary>The shortest part that holds the words, one whose box holds the point first.</summary>
    public static ReviewPart? Holding(string words, int page, double x, double y, IEnumerable<ReviewPart> parts) =>
        parts.Where(part => (part.Spot == null || part.Spot.Page == page) && part.Value != null && ReviewHighlight.Find(words, part.Value) != null)
            .OrderBy(part => part.Spot?.Contains(x, y, 0.01) == true ? 0 : 1).ThenBy(part => part.Value!.Length).FirstOrDefault();
}

/// <summary>Finds highlighted words in a passage whatever its spacing, quotes and dashes. Mirrors LoopReviewHighlight.</summary>
public static class ReviewHighlight
{
    public static string? Words(string? text) => string.Join(' ', (text ?? "").Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries)) is { Length: > 0 } words ? words : null;
    public static (int Start, int Length)? Find(string piece, string whole)
    {
        var words = piece.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries);
        if (words.Length == 0) return null;
        var found = Regex.Match(whole, string.Join(@"\s+", words.Select(Pattern)), RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
        return found.Success ? (found.Index, found.Length) : null;
    }
    public static string? Replacing(string piece, string whole, string after) => piece == whole ? after : Find(piece, whole) is { } place ? whole[..place.Start] + after + whole[(place.Start + place.Length)..] : null;
    private static string Pattern(string word) => string.Concat(word.Normalize(System.Text.NormalizationForm.FormKC).Select(letter => letter switch
    {
        '\'' or '\u2018' or '\u2019' or '`' or '\u2032' => "['\u2018\u2019`\u2032]", '"' or '\u201C' or '\u201D' or '\u2033' => "[\"\u201C\u201D\u2033]",
        '-' or (>= '\u2010' and <= '\u2014') or '\u2212' => "[-\u2010-\u2014\u2212]", _ => Regex.Escape(letter.ToString()),
    }));
}

/// <summary>One file of a review, opened: its changed lines, cells or values, with the comments on them.</summary>
public sealed record ReviewFileView(string Path, string? FileId, string? FileType, string Change, string Kind, bool Code, bool Writable, bool Viewed, ReviewThread[] Threads)
{
    public sealed record Cell(string Value, string? Before, bool Changed, bool Recalculated);
    public sealed record Row(int Number, string Kind, Cell[] Cells);
    public sealed record Hunk((int Index, string Letter)[] Columns, Row[] Rows);
    public sealed record Value(string Kind, string? Label, string? Place, string? Before, string? After, bool Recalculated, string? ObjectId);
    public LoopChange.Line[][] Hunks { get; init; } = [];
    public (int Added, int Removed, bool Truncated) Lines { get; init; }
    public (string Name, Hunk[] Hunks)[] Sheets { get; init; } = [];
    public bool Csv { get; init; }
    public bool SheetTruncated { get; init; }
    public (int Cells, int Recalculated, int Added, int Removed) Counts { get; init; }
    public Value[] Values { get; init; } = [];
    public int ValueCount { get; init; }
    public bool HasLines { get; init; }
    public bool HasSheet { get; init; }
    public string? ContentHash { get; init; }
    public long? Size { get; init; }
    public ReviewPart[] Parts { get; init; } = [];
    /// <summary>Whether the file is shown as its pages, with notes pinned on them.</summary>
    public bool ShowsPages => LoopFormat.Extension(Path) is "pdf" || Parts.Length > 0 && LoopFormat.Extension(Path) is "docx" or "pptx";

    public static ReviewFileView? Read(JsonElement answer)
    {
        var value = answer.Get("file");
        if (value.Str("path") is not { } path) return null;
        JsonElement lines = value.Get("lines"), sheet = value.Get("sheet"), counts = sheet.Get("counts");
        static Cell CellOf(JsonElement cell) => new(cell.Str("value") ?? "", cell.Str("before"), cell.Bool("changed") == true, cell.Bool("recalculated") == true);
        return new(path, value.Str("fileId"), value.Str("fileType"), value.Str("change") ?? "edited", value.Str("kind") ?? "file", value.Bool("code") == true, value.Bool("writable") == true, value.Bool("viewed") == true,
            value.Items("threads").Select(ReviewThread.Read).ToArray())
        {
            HasLines = lines.IsObject(), HasSheet = sheet.IsObject(),
            Hunks = lines.Items("hunks").Select(hunk => hunk.Items("lines").Select(line => new LoopChange.Line(line.Str("kind") ?? "", line.Str("text") ?? "", line.Int("before"), line.Int("after"))).ToArray()).ToArray(),
            Lines = (lines.Int("added") ?? 0, lines.Int("removed") ?? 0, lines.Bool("truncated") == true),
            Csv = sheet.Bool("csv") == true, SheetTruncated = sheet.Bool("truncated") == true, Counts = (counts.Int("cells") ?? 0, counts.Int("recalculated") ?? 0, counts.Int("rowsAdded") ?? 0, counts.Int("rowsRemoved") ?? 0),
            Sheets = sheet.Items("sheets").Select(entry => (entry.Str("name") ?? "", entry.Items("hunks").Select(hunk =>
            {
                var rows = hunk.Items("rows").Select(row => new Row(row.Int("number") ?? 0, row.Str("kind") ?? "", row.Items("cells").Select(CellOf).ToArray()));
                var heading = hunk.Get("heading");
                if (heading.IsObject()) rows = rows.Prepend(new(heading.Int("number") ?? 0, "heading", heading.Strings("cells").Select(cell => new Cell(cell, null, false, false)).ToArray()));
                return new Hunk(hunk.Items("columns").Select(column => (column.Int("index") ?? 0, column.Str("letter") ?? "")).ToArray(), rows.ToArray());
            }).ToArray())).ToArray(),
            Values = value.Items("values").Select(entry => new Value(entry.Str("kind") ?? "modified", entry.Str("label"), entry.Str("place"), entry.Str("before"), entry.Str("after"), entry.Bool("recalculated") == true, entry.Str("objectId"))).ToArray(),
            ValueCount = value.Int("valueCount") ?? 0, ContentHash = value.Str("contentHash"), Size = value.Get("size").Num("after") is { } size ? (long)size : null,
            Parts = value.Items("spots").Select(ReviewPart.Read).Where(part => part.ObjectId.Length > 0).ToArray(),
        };
    }
    /// <summary>The file as The Loop's viewers take it, or null when it is no longer in the folder.</summary>
    public LoopSource? Source(string directoryId, LoopOverview overview)
    {
        if (Change == "removed") return null;
        if (overview.Source(FileId) is { } listed && listed.Path == Path) return ContentHash == null || ContentHash == listed.ContentHash ? listed : listed with { ContentHash = ContentHash, Size = Size ?? listed.Size };
        return new(FileId ?? Path, directoryId, Path, LoopFormat.Name(Path), FileType ?? "file", Size ?? 0, ContentHash, null, null, null, new(0, 0, 0, 0, 0), 0, 0, FileType, false);
    }
    /// <summary>"Lines 4–9", or a diff header for code.</summary>
    public string HunkTitle(LoopChange.Line[] hunk)
    {
        int[] before = hunk.Where(line => line.Before != null).Select(line => line.Before!.Value).ToArray(), after = hunk.Where(line => line.After != null).Select(line => line.After!.Value).ToArray();
        return Code ? $"@@ -{before.FirstOrDefault()},{before.Length} +{after.FirstOrDefault()},{after.Length} @@" : after.Length == 0 ? "Removed lines" : after[0] == after[^1] ? $"Line {after[0]}" : $"Lines {after[0]}–{after[^1]}";
    }
    public ReviewPlace CellPlace(string sheet, int row, int column, string? value) =>
        new(Path, "cell", (Csv ? "" : sheet + "!") + PredictionParser.ColumnName(column) + row, value, Sheet: sheet, Row: row, Column: column, Value: value);
    /// <summary>Whether a comment here starts as a suggested value: where that was asked for, or Lasso can write it back.</summary>
    public bool SuggestsFirst(ReviewPlace place) => place.Suggestable && place.SuggestFirst || place.Suggestable && Writable && place.Current != null && place.Kind is "value" or "cell";
}

/// <summary>What the review pages say. Mirrors LoopReviewWords.</summary>
public static class ReviewWords
{
    public static bool IsPrompt(string text) => text.TrimStart().StartsWith('\\');
    public static bool HasWords(string text) => text.Replace("\\", "").Trim().Length > 0;
    public static string Names(IReadOnlyList<ReviewActor> people)
    {
        var shown = people.Select((person, index) => person.IsMe ? index == 0 ? "You" : "you" : person.Shown).ToArray();
        return shown.Length switch { 0 => "No one", 1 => shown[0], 2 => $"{shown[0]} and {shown[1]}", 3 => $"{shown[0]}, {shown[1]} and {shown[2]}", _ => $"{shown[0]}, {shown[1]} and {shown.Length - 2} others" };
    }
    public static string ReviewerNames(IEnumerable<Reviewer> reviewers) => Names(reviewers.Select(person => new ReviewActor("email:" + person.Email, person.Name, "HUMAN_COLLABORATOR")).ToArray());

    /// <summary>The sentence over a review's files.</summary>
    public static string Headline(Review review, DateTime now)
    {
        if (review.RequestId != null)
        {
            var files = LoopFormat.Of(review.Files.Length, "file");
            return $"{review.RequestedBy?.Lead ?? "Someone"} " + (review.Reviewers.Length == 0 ? $"asked for a review of {files}" : $"asked {ReviewerNames(review.Reviewers)} to review {files}") + $" in {review.Name}";
        }
        var since = review.BaseBy != null ? $"since {(review.BaseBy.IsMe ? "you" : review.BaseBy.Shown)} approved {Day(review.BaseAt, now)}" : $"since Lasso first read it {Day(review.BaseAt, now)}";
        var asked = review.Requests == 1 ? "1 change requested" : $"{LoopFormat.Count(review.Requests)} changes requested";
        if (review.Edited == 0) return review.Requests > 0 ? asked : $"Nothing edited {since}".TrimEnd();
        var lead = $"{Names(review.People)} edited {LoopFormat.Of(review.Edited, "file")} {since}".TrimEnd();
        return review.Requests > 0 ? $"{lead} · {asked}" : lead;
    }
    public static string Day(DateTimeOffset? date, DateTime now) => date?.LocalDateTime is not { } local ? "" : local.Date == now.Date ? "today" : local.Date == now.Date.AddDays(-1) ? "yesterday" : local.ToString("MMM d", CultureInfo.CurrentCulture);
    public static string Ago(DateTimeOffset? date, DateTime now)
    {
        if (date?.LocalDateTime is not { } local) return "";
        var seconds = (now - local).TotalSeconds;
        return seconds < 60 ? "Just now" : seconds < 3600 ? $"{(int)(seconds / 60)} min ago" : seconds < 86_400 ? $"{(int)(seconds / 3600)} hr ago" : Day(date, now);
    }
    /// <summary>What people did, without their names: "edited 3 files since you approved yesterday".</summary>
    public static string? Action(Review review, DateTime now)
    {
        if (review.RequestId == null && review.Edited == 0) return null;
        var line = Headline(review, now);
        var lead = (review.RequestId != null ? review.RequestedBy?.Lead ?? "Someone" : Names(review.People)) + " ";
        return line.StartsWith(lead, StringComparison.Ordinal) ? line[lead.Length..] : null;
    }
    public static string? EditedBy(IReadOnlyList<ReviewActor> editors) => editors.Count == 0 ? null : "Edited by " + Names(editors);
    public static string Saves(int count) => count == 1 ? "Saved once" : $"Saved {LoopFormat.Count(count)} times";
    public static string NotViewed(int count) => LoopFormat.Of(count, "file") + " not viewed yet";
    public static string Unlisted(int listed, int more) => $"Lasso lists the first {LoopFormat.Count(listed)} files. Approving covers all {LoopFormat.Count(listed + more)}.";
    public static (string Lead, string Detail) Approved(Review review) => ($"{review.ApprovedBy?.Lead ?? "Someone"} approved these changes", review.ApprovalComments == 0 ? "" : "with " + LoopFormat.Of(review.ApprovalComments, "comment"));
    public static string Change(string change) => change switch { "added" => "New", "removed" => "Removed", "renamed" => "Renamed", "moved" => "Moved", "unchanged" => "Change requested", "review" => "To review", _ => "Edited" };
    public static string SheetCounts((int Cells, int Recalculated, int Added, int Removed) counts)
    {
        var parts = new List<string>();
        if (counts.Cells - counts.Recalculated is > 0 and var typed) parts.Add(LoopFormat.Of(typed, "cell"));
        if (counts.Recalculated > 0) parts.Add($"{LoopFormat.Count(counts.Recalculated)} recalculated");
        if (counts.Added > 0) parts.Add(LoopFormat.Of(counts.Added, "row") + " added");
        if (counts.Removed > 0) parts.Add(LoopFormat.Of(counts.Removed, "row") + " removed");
        return parts.Count == 0 ? "No cells changed" : string.Join(" · ", parts);
    }
}

/// <summary>What the bell lists. Mirrors LoopNotification.</summary>
public sealed record LoopNotice(string Id, string Priority, string Title, string Detail, string Place, LoopReviewItem? Item, string? InboxId)
{
    public bool IsReview => InboxId != null;
    public static List<LoopNotice> All(LoopOverview overview, IEnumerable<InboxItem> inbox) =>
    [
        .. overview.Review.Select(item => new LoopNotice("review:" + item.Id, "high", item.Path != null ? LoopFormat.Name(item.Path) : overview.DirectoryName(item.DirectoryId), item.ChangeLine ?? item.Detail, item.KindName, item, null)),
        .. inbox.Where(item => item.IsWaiting && item.IsRequest).Select(item => new LoopNotice("request:" + item.RequestId, item.Priority ?? "medium", item.Title, LoopFormat.Of(item.Files, "file")
            + (item.Reviewers.Length == 0 ? "" : item.Reviewers.Length == 1 ? $" · for {item.Reviewers[0].Name}" : $" · for {item.Reviewers[0].Name} and {item.Reviewers.Length - 1} more"), overview.DirectoryName(item.DirectoryId), null, item.Id)),
        .. inbox.Where(item => item.IsWaiting && !item.IsRequest).Select(item => new LoopNotice("folder:" + item.DirectoryId, "low", item.Folder, $"{LoopFormat.Of(item.Files, "file")} edited since last approved", "Review Changes", null, item.Id)),
    ];
    public bool Matches(string query) => query.Trim() is var words && (words.Length == 0 || new[] { Title, Detail, Place }.Any(text => text.Contains(words, StringComparison.CurrentCultureIgnoreCase)));
}
