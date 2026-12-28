using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Net;
using System.Text;
using System.Text.Json;

namespace Lasso.Windows.Core;

public enum CheckOwner { Author, Ai, Unverified, PastedAtOnce, NoRecord }

/// <summary>How much of a file's visible text one owner holds. Mirrors DocumentCheckShare.</summary>
public sealed record CheckShare(CheckOwner Owner, string? AgentId, string Name, int Characters, double Share)
{
    /// <summary>Darker than unverified grey, so the two read apart in one bar.</summary>
    private static readonly FolderColor NoRecordColor = new(0x55, 0x55, 0x4F);
    public static CheckShare? Read(JsonElement json) => (json.Str("owner") switch
    {
        "author" => CheckOwner.Author, "ai" => CheckOwner.Ai, "unverified" => CheckOwner.Unverified, "pastedAtOnce" => CheckOwner.PastedAtOnce, "noRecord" => CheckOwner.NoRecord, _ => (CheckOwner?)null,
    }) is { } owner ? new(owner, json.Str("agentId"), json.Str("name") ?? "", json.Int("characters") ?? 0, json.Num("share") ?? 0) : null;

    public string Label => Owner switch
    {
        CheckOwner.Author => $"{(Name.Length == 0 ? "Author" : Name)}, the author", CheckOwner.Ai => Name.Length == 0 ? "AI" : Name,
        CheckOwner.Unverified => "Unverified", CheckOwner.PastedAtOnce => "Pasted at once", _ => "No record",
    };
    public FolderColor Color => Owner switch
    {
        CheckOwner.Author => AgentStyle.Person, CheckOwner.Ai => AgentStyle.Of(AgentId, Name).Color, CheckOwner.Unverified => AgentStyle.Of(Unrecorded.UnverifiedId, "").Color,
        CheckOwner.PastedAtOnce => AgentStyle.Of(Unrecorded.PastedId, "").Color, _ => NoRecordColor,
    };
}

public enum SignerState { None, Signed, Invalid, Library }

/// <summary>Whose record a file is answered from. Mirrors DocumentCheckSigner.</summary>
public sealed record CheckSigner(SignerState State, string? By = null, bool You = false, DateTimeOffset? WrittenAt = null, bool? Unchanged = null)
{
    public static CheckSigner Read(JsonElement json) => new(json.Str("state") switch { "signed" => SignerState.Signed, "invalid" => SignerState.Invalid, "library" => SignerState.Library, _ => SignerState.None },
        MarkInfo.Text(json, "by"), json.Bool("you") == true, json.When("writtenAt"), json.Bool("unchanged"));

    /// <summary>The name for a table cell: whose Lasso signed it, or a dash.</summary>
    public string Column => State switch { SignerState.Signed => You ? "You" : By ?? "Unknown", SignerState.Invalid => "Not valid", SignerState.Library => "Your Lasso", _ => "–" };
    public string Line
    {
        get
        {
            var whose = You ? "your Lasso" : By == null ? "a Lasso" : $"{By}’s Lasso";
            return State switch
            {
                SignerState.Signed => $"Signed by {whose}{(WrittenAt is { } at ? $" on {CheckReport.Day(at)}" : "")}. The signature is valid.{(Unchanged == false ? " Words have changed since it was signed." : "")}",
                SignerState.Invalid => $"Carries a record from {whose}, but the record was changed after it was signed, so nothing in it is counted.",
                SignerState.Library => "Answered from your Lasso’s own record of this folder.",
                _ => "Carries no AI record. Nothing recorded how it was written.",
            };
        }
    }
}

/// <summary>One marked passage of a file: its words, and the mark its card describes, or who wrote it.</summary>
public sealed record CheckPassage(string Id, string Text, int Offset, MarkInfo? Info, string? Author = null)
{
    private const int Quoted = 600;
    public string Quote => Text.Trim() is { Length: > Quoted } long_ ? long_[..Quoted].TrimEnd() + "…" : Text.Trim();
}

/// <summary>When Lasso first read a followed file, already written. Mirrors DocumentCheckFirstRead.</summary>
public sealed record CheckFirstRead(DateTimeOffset? At, bool WhenFolderAdded, int Characters)
{
    public static CheckFirstRead? Read(JsonElement json) => json.Int("characters") is > 0 and var count ? new(json.When("at"), json.Bool("whenFolderAdded") == true, count) : null;
    public string Line
    {
        get
        {
            var on = At is { } at ? $" on {CheckReport.Day(at)}" : "";
            return WhenFolderAdded ? $"Lasso first read this file{on}, when its folder was added. Nothing recorded who wrote the words already in it."
                : $"This file first appeared{on} already holding words. Nothing recorded who wrote them.";
        }
    }
}

/// <summary>The provenance report for one file. Mirrors DocumentCheckReport.</summary>
public sealed record CheckReport(string Path, string Name)
{
    public bool IsMissing { get; init; }
    public bool Supported { get; init; }
    public int? Characters { get; init; }
    public CheckShare[] Shares { get; init; } = [];
    public double AiShare { get; init; }
    public double NoRecordShare { get; init; }
    public int PastedBlocks { get; init; }
    public int TraceCount { get; init; }
    public bool Partial { get; init; }
    public CheckSigner Signer { get; init; } = new(SignerState.None);
    public string? LastSavedBy { get; init; }
    public CheckFirstRead? FirstRead { get; init; }
    public CheckPassage[] Passages { get; init; } = [];
    public CheckEvent[] Activity { get; init; } = [];
    public int ActivityEarlier { get; init; }

    public static CheckReport? Read(JsonElement json) => json.Str("path") is not { } path ? null : new(path, json.Str("name") ?? LoopFormat.Name(path.Replace('\\', '/')))
    {
        IsMissing = json.Str("status") == "missing", Supported = json.Bool("supported") == true, Characters = json.Int("characters"),
        Shares = [.. json.Items("shares").Select(CheckShare.Read).OfType<CheckShare>()], AiShare = json.Num("aiShare") ?? 0, NoRecordShare = json.Num("noRecordShare") ?? 0,
        PastedBlocks = json.Int("pastedBlocks") ?? 0, TraceCount = json.Int("traceCount") ?? 0, Partial = json.Bool("partial") == true, Signer = CheckSigner.Read(json.Get("record")),
        LastSavedBy = MarkInfo.Text(json.Get("properties"), "lastSavedBy"), FirstRead = CheckFirstRead.Read(json.Get("firstRead")), Passages = Marked(json),
        Activity = [.. json.Items("activity").Select(CheckEvent.Read).OfType<CheckEvent>()], ActivityEarlier = json.Int("activityEarlier") ?? 0,
    };

    /// <summary>The marked passages in reading order, the author's own among them.</summary>
    private static CheckPassage[] Marked(JsonElement json)
    {
        var answer = FileAuthorship.Read(json);
        return [.. answer.Spans.Select((span, index) => answer.Marks.TryGetValue(span.MarkId, out var info) ? new CheckPassage($"{span.MarkId}:{index}", span.Anchor.Text, span.Anchor.ApproximateOffset, info) : null)
            .Concat(json.Items("authored").Select(part => part.Str("text") is { } text && part.Int("start") is { } start ? new CheckPassage($"author:{start}", text, start, null, part.Str("by") ?? "The author") : null))
            .OfType<CheckPassage>().OrderBy(passage => passage.Offset)];
    }

    // MARK: Words

    /// <summary>A share as a whole percent; a sliver above nothing reads as under one.</summary>
    public static string Percent(double share) => share is > 0 and < 0.005 ? "<1%" : $"{Math.Clamp((int)Math.Round(share * 100, MidpointRounding.AwayFromZero), 0, 100)}%";
    public static string Day(DateTimeOffset at) => at.ToLocalTime().ToString("MMM d, yyyy", CultureInfo.CurrentCulture);

    public string Summary => IsMissing ? "This file is no longer on disk." : !Supported || Characters is not { } count ? "Lasso cannot read text in this kind of file."
        : count == 0 ? "This file holds no text." : $"{LoopFormat.Count(count)} characters, not counting spaces.{(Partial ? " Only the first parts are counted." : "")}";
    public string? ActivityNote => ActivityEarlier > 0 ? $"{LoopFormat.Of(ActivityEarlier, "earlier save")} not listed." : Activity.Length == 0 ? "Nothing recorded what happened to this file, and it says nothing of itself." : null;
    public string PassagesTitle => Passages.Length == 0 ? "No marked passages" : LoopFormat.Of(Passages.Length, "marked passage");
    public string PdfName => $"{(System.IO.Path.GetFileNameWithoutExtension(Name) is { Length: > 0 } name ? name : "Document")} provenance report.pdf";

    /// <summary>What the file says of itself, each with the sign beside it.</summary>
    public (CheckFact Kind, string Text)[] Facts =>
    [
        (CheckFact.Signer, Signer.Line),
        .. FirstRead == null ? [] : new[] { (CheckFact.FirstRead, FirstRead.Line) },
        .. LastSavedBy == null ? [] : new[] { (CheckFact.SavedBy, $"Word says {LastSavedBy} saved it last.") },
        .. PastedBlocks == 0 ? [] : new[] { (CheckFact.Pasted, $"{LoopFormat.Of(PastedBlocks, "block")} of words appeared at once, faster than anyone types.") },
        .. TraceCount == 0 ? [] : new[] { (CheckFact.Links, $"{LoopFormat.Of(TraceCount, "link")} whose address says an AI cited it.") },
    ];
}

public enum CheckFact { Signer, FirstRead, SavedBy, Pasted, Links }
public enum CheckColumn { Name, Signer, AiShare, NoRecordShare, PastedBlocks }

/// <summary>The server's answer to one check, and the table of several files.</summary>
public sealed record CheckResult(CheckReport[] Files, bool Truncated, int Limit)
{
    public static CheckResult Read(JsonElement json)
    {
        var files = json.Items("files").Select(CheckReport.Read).OfType<CheckReport>().ToArray();
        return new(files, json.Bool("truncated") == true, json.Int("limit") ?? files.Length);
    }
    public string TableNote => LoopFormat.Of(Files.Length, "document") + (Truncated ? $", the first {Limit} found. Drop fewer at once to check the rest." : "");

    /// <summary>In order of one column, ties by name.</summary>
    public static CheckReport[] Sorted(IEnumerable<CheckReport> files, CheckColumn column, bool ascending)
    {
        var way = ascending ? 1 : -1;
        return [.. files.OrderBy(file => file, Comparer<CheckReport>.Create((one, two) =>
        {
            var order = way * column switch
            {
                CheckColumn.Name => LoopFormat.Natural.Compare(one.Name, two.Name), CheckColumn.Signer => LoopFormat.Natural.Compare(one.Signer.Column, two.Signer.Column),
                CheckColumn.AiShare => one.AiShare.CompareTo(two.AiShare), CheckColumn.NoRecordShare => one.NoRecordShare.CompareTo(two.NoRecordShare), _ => one.PastedBlocks.CompareTo(two.PastedBlocks),
            };
            return order != 0 ? order : LoopFormat.Natural.Compare(one.Name, two.Name);
        }))];
    }
}

// MARK: What happened to it

public enum ActorKind { Person, Ai, Lasso, Unknown }

/// <summary>Who did something in a document's activity. Mirrors DocumentCheckActor.</summary>
public sealed record CheckActor(string Name, ActorKind Kind, AgentStyle? Style = null, bool You = false)
{
    /// <summary>Soft fills for people, each with the darker colour of its letter; a name always takes the same one.</summary>
    private static readonly (int Fill, int Letter)[] Tints = [(0xA7D7FD, 0x0B5C99), (0xFDDE98, 0x8A5A00), (0xF8C9FB, 0x8E2A91), (0xB9ECC8, 0x1D6B37), (0xFFCFAE, 0x9A4A12), (0xD5CCFF, 0x4B3AA8)];
    public static CheckActor Person(string? name) => name == null ? new("Not named", ActorKind.Unknown) : new(name, ActorKind.Person);
    public static CheckActor Of(string name, string? type) => type switch
    {
        "AI_AGENT" => new(name, ActorKind.Ai, AgentStyle.Of(null, name)), "SYSTEM" => new(name, ActorKind.Lasso), _ => new(name, ActorKind.Person, You: type == "HUMAN_SELF"),
    };
    public string Initial => Name.Length == 0 ? "?" : StringInfo.GetNextTextElement(Name).ToUpperInvariant();
    public (FolderColor Fill, FolderColor Letter) Tint
    {
        get
        {
            var (fill, letter) = Tints[Name.ToLowerInvariant().EnumerateRunes().Sum(rune => (long)rune.Value) % Tints.Length];
            static FolderColor Color(int hex) => new((byte)(hex >> 16), (byte)(hex >> 8), (byte)hex);
            return (Color(fill), Color(letter));
        }
    }
}

/// <summary>One line of an event's details. A name is drawn underlined.</summary>
public sealed record CheckDetail(string Label, string Value, bool Name = false);
public enum OutcomeState { Intact, Partial, Gone, Unknown, Warning }
public sealed record CheckOutcome(OutcomeState State, string Text);

/// <summary>One event of a document's activity, worded as the tab shows it. Mirrors DocumentCheckEvent.</summary>
public sealed record CheckEvent(string Id, string Kind, DateTimeOffset? At, string Title, CheckActor Actor)
{
    public string? Note { get; init; }
    public CheckDetail[] Details { get; init; } = [];
    public CheckOutcome? Outcome { get; init; }
    public string? ChangeId { get; init; }
    public bool HasDetails => Details.Length > 0 || Outcome != null;
    public string DetailsTitle => Kind == "ai" ? "See execution details" : "See details";
    public string When => At is { } at ? Said(at) : "Time not recorded";
    public static string Said(DateTimeOffset at) => $"{CheckReport.Day(at)} · {at.ToLocalTime().ToString("t", CultureInfo.CurrentCulture)}";

    public static CheckEvent? Read(JsonElement json)
    {
        var kind = json.Str("kind");
        var at = json.When("at");
        var brought = new Brought(json);
        var made = kind switch
        {
            "ai" => json.Get("mark") is { } mark && MarkInfo.Parse(mark) is { } info
                ? new CheckEvent("", kind, at ?? info.At, $"{Action(info)} · {CharactersOf(info.Written)}", new(info.AgentName, ActorKind.Ai, info.Style)) { Note = info.Prompt, Details = DetailsOf(info), Outcome = OutcomeOf(info) } : null,
            "save" or "firstRead" or "unrecorded" => Save(json, kind, at, brought),
            "signed" => Signed(json, at),
            "created" or "wordSave" => new CheckEvent("", kind, at, (kind == "created" ? "Created" : "Last saved") + (brought.Headline is { } said ? $" · {said}" : ""), CheckActor.Person(MarkInfo.Text(json, "by")))
            {
                Details = [.. MarkInfo.Text(json, "app") is { } app ? new CheckDetail[] { new("App:", app) } : [], new("Named by:", "The file’s own properties"), .. brought.Details], Outcome = brought.Outcome,
            },
            _ => null,
        };
        return made == null ? null : made with { Id = json.Str("id") ?? Guid.NewGuid().ToString(), ChangeId = MarkInfo.Text(json, "changeId") };
    }

    private static CheckEvent Save(JsonElement json, string kind, DateTimeOffset? at, Brought brought)
    {
        JsonElement acted = json.Get("actor"), lines = json.Get("lines");
        var source = json.Str("source");
        var still = json.Int("stillUnrecorded") ?? 0;
        var details = new List<CheckDetail>();
        if (Recorded(source) is { } how) details.Add(new("Recorded:", how));
        if (MarkInfo.Text(json.Get("initiator"), "name") is { } asked) details.Add(new("Asked by:", asked, true));
        if (MarkInfo.Text(json, "renamedFrom") is { } from) details.Add(new("Renamed from:", from));
        details.AddRange(brought.Details);
        // A save from somewhere else is told by whom Word names, not by this PC's person.
        var who = brought.Unverified ? CheckActor.Person(brought.SavedBy) : kind == "firstRead" ? new("Lasso", ActorKind.Lasso)
            : MarkInfo.Text(acted, "name") is { } name ? CheckActor.Of(name, acted.Str("type")) : CheckActor.Person(null);
        var counted = lines.Int("added") is { } added && lines.Int("removed") is { } removed ? Lines(added, removed) : null;
        var title = kind == "firstRead" ? "Lasso first read this file" : kind == "unrecorded" ? brought.Headline ?? "Words added with no record" : Saved(json.Str("change"), brought.Headline ?? counted);
        var outcome = brought.Outcome ?? (still > 0 ? new CheckOutcome(OutcomeState.Unknown, $"{CharactersOf(still)} from then are still in it, with no record of who wrote them") : null);
        // A plain save as it was heard needs no details; anything more says how Lasso knows.
        var plain = details.Count == 1 && source == "WATCHER" && outcome == null;
        return new("", kind, at, title, who) { Note = MarkInfo.Text(json, "request"), Details = plain ? [] : [.. details], Outcome = outcome };
    }

    private static CheckEvent Signed(JsonElement json, DateTimeOffset? at)
    {
        var valid = json.Bool("valid") ?? true;
        var whose = json.Bool("you") == true ? "Your Lasso" : MarkInfo.Text(json, "by") is { } by ? $"{by}’s Lasso" : "A Lasso";
        return new("", "signed", at, valid ? "AI record signed" : "AI record signed, then changed", new(whose, ActorKind.Lasso))
        {
            Details = [new("Signed by:", whose, true), .. json.Bool("unchanged") is { } unchanged ? new CheckDetail[] { new("Words since:", unchanged ? "As they were when it was signed" : "Changed since it was signed") } : []],
            Outcome = valid ? new(OutcomeState.Intact, "Signature valid") : new(OutcomeState.Warning, "Changed after it was signed, so nothing in it is counted"),
        };
    }

    // MARK: Words

    public static string CharactersOf(int count) => $"{LoopFormat.Count(count)} character{(count == 1 ? "" : "s")}";
    private static string Action(MarkInfo mark) => mark.Kind switch
    {
        "edit" => "Edited the file", "command" => "Ran a command that wrote to the file", "writer" => mark.HostApp == null ? "Answered a prompt" : $"Answered a prompt in {mark.HostApp}",
        "paste" => mark.HostApp == null ? "Pasted in" : $"Pasted into {mark.HostApp}", "agent" => "Made a change asked for in a review", _ => "Wrote in the file",
    };
    private static string? ToolOf(MarkInfo mark) => mark.Kind switch { "edit" or "command" => mark.Tool ?? "Claude Code", "writer" => "Lasso’s writer", "agent" => "Review Changes", _ => mark.Tool };
    private static string Recorder(MarkInfo mark) => mark.RecordedElsewhereBy is { } by ? $"{by}’s Lasso, carried in the document" : mark.Kind switch
    {
        "edit" or "command" => $"{mark.Tool ?? "Claude Code"}’s hook, as it wrote", "writer" => "Lasso’s writer, as it typed", "paste" => "Lasso, from the copy and the paste", "agent" => "Review Changes", _ => "Lasso, when it was written",
    };
    private static CheckDetail[] DetailsOf(MarkInfo mark)
    {
        var details = new List<CheckDetail>();
        if (mark.AskedBy is { } asked) details.Add(new("Asked by:", asked, true));
        if (ToolOf(mark) is { } tool) details.Add(new("Tool:", tool));
        if (mark.Model is { } model) details.Add(new("Model:", model));
        if (mark is { Kind: "command", Command: { } command }) details.Add(new("Command:", command.Length > 120 ? command[..120] : command));
        details.Add(new("Recorded by:", Recorder(mark)));
        if (mark.Editors.Length > 0) details.Add(new("Edited since by:", Listed([.. mark.Editors.Select(editor => editor.You ? "You" : editor.Name)]), true));
        return [.. details];
    }
    /// <summary>How much of what the AI wrote the document still holds as it wrote it.</summary>
    public static CheckOutcome OutcomeOf(MarkInfo mark)
    {
        if (mark.Kept == 0) return new(OutcomeState.Gone, "None of it is still in the document");
        // What was written can count a line break the words kept since do not.
        if (mark.EditedInside == 0 && mark.Kept >= mark.Written - Math.Max(2, mark.Written / 100)) return new(OutcomeState.Intact, $"Still in the document as {mark.AgentName} wrote it");
        return new(OutcomeState.Partial, $"{Math.Clamp((int)Math.Round(mark.KeptShare * 100, MidpointRounding.AwayFromZero), 1, 99)}% still as {mark.AgentName} wrote it, the rest edited since");
    }
    private static string? Recorded(string? source) => source switch
    {
        "WATCHER" => "As it was saved", "OPEN_RECONCILE" => "When Lasso next started", "IMPORT" => "When its folder was added", "AGENT_EDIT" => "Through Review Changes",
        "DOCUMENT_CHANGE" => "Lasso wrote it into the document", "DEPENDENCY_LINKED" => "When a source was linked", "EXPLICIT_CHECKPOINT" => "At a checkpoint", _ => null,
    };
    private static string Saved(string? change, string? suffix) => (change switch { "ADDED" => "Created", "RENAMED" => "Renamed", "MOVED" => "Moved", "DELETED" => "Removed", _ => "Saved" }) + (suffix == null ? "" : $" · {suffix}");
    /// <summary>"3 lines added, 1 removed"; null when nothing is counted.</summary>
    public static string? Lines(int added, int removed) => (added, removed) switch
    {
        (0, 0) => null, (_, 0) => $"{LoopFormat.Of(added, "line")} added", (0, _) => $"{LoopFormat.Of(removed, "line")} removed", _ => $"{LoopFormat.Of(added, "line")} added, {LoopFormat.Count(removed)} removed",
    };
    public static string Listed(string[] names) => names.Length switch { 0 => "", 1 => names[0], _ => $"{string.Join(", ", names[..^1])} and {names[^1]}" };

    /// <summary>Words a save brought that no record explains: unverified, or pasted at once.</summary>
    private readonly struct Brought(JsonElement json)
    {
        private readonly JsonElement unverified = json.Get("unverified"), pasted = json.Get("pastedAtOnce");
        internal bool Unverified => unverified.IsObject();
        internal string? SavedBy => MarkInfo.Text(unverified, "savedBy");
        private int Count => (Unverified ? unverified : pasted).Int("characters") ?? 0;
        internal string? Headline => Unverified ? $"{CharactersOf(Count)} with no record" : pasted.IsObject() ? $"{LoopFormat.Of(pasted.Int("words") ?? 0, "word")} appeared at once" : null;
        internal CheckDetail[] Details
        {
            get
            {
                var details = new List<CheckDetail>();
                if (Unverified)
                {
                    if (SavedBy is { } by) details.Add(new("Word names:", by, true));
                    if (unverified.Bool("afterYou") == true) details.Add(new("Version before:", "Held by your Lasso"));
                    else if (MarkInfo.Text(unverified, "after") is { } after) details.Add(new("Version before:", $"Signed by {after}’s Lasso"));
                }
                if (pasted.Int("seconds") is { } seconds) details.Add(new("Timing:", $"{LoopFormat.Of(seconds, "second")} after the save before"));
                return [.. details];
            }
        }
        internal CheckOutcome? Outcome => Unverified ? new(OutcomeState.Unknown, $"{CharactersOf(Count)} no Lasso saw being written") : pasted.IsObject() ? new(OutcomeState.Warning, $"{CharactersOf(Count)} appeared faster than anyone types") : null;
    }
}

/// <summary>
/// One file's report as the page it is printed to a PDF from: white US Letter paper, breaking only between passages
/// and events. Mirrors DocumentCheckPDF. Every word from the file or its record is escaped; the page runs no script.
/// </summary>
public static class CheckPaper
{
    private static string Said(string? text) => WebUtility.HtmlEncode(text ?? "");
    private static string Hex(FolderColor color) => $"#{color.R:X2}{color.G:X2}{color.B:X2}";
    private static string Share(double share) => (share * 100).ToString("0.###", CultureInfo.InvariantCulture);
    private const string Style = """
        @page{size:letter;margin:40pt}*{box-sizing:border-box}body{margin:0;font:12px/1.42 "Segoe UI Variable Text","Segoe UI",sans-serif;color:#141412;-webkit-print-color-adjust:exact;print-color-adjust:exact;overflow-wrap:anywhere}
        h1{font-size:20px;margin:3px 0 4px;font-weight:600}h2{font-size:13px;font-weight:600;margin:26px 0 12px;padding-bottom:8px;border-bottom:1px solid #1414121f}
        .s{color:#141412ad}.f{color:#14141273}.b{font-weight:600}p{margin:0 0 6px}.bar{display:flex;gap:2px;height:14px;border-radius:7px;overflow:hidden;background:#1414121f;margin:18px 0 10px}.bar i{min-width:2px}
        .key{display:flex;flex-wrap:wrap;gap:6px 14px;margin-bottom:18px}.dot{display:inline-block;width:8px;height:8px;border-radius:4px;margin-right:6px}.facts{border-bottom:1px solid #1414121f;padding-bottom:14px;margin-bottom:16px}
        .part{display:flex;gap:14px;align-items:flex-start;margin-bottom:12px;break-inside:avoid}.words{flex:1;border-left:3px solid;padding-left:10px;font-size:13px;white-space:pre-wrap}
        .card{width:300px;flex:none;border:1px solid #1414121f;background:#1414120b;border-radius:12px;padding:12px 13px;font-size:11px}.card .t{font-size:13px;font-weight:600}.ask{border-radius:8px;padding:7px 9px;background:#1414120d;margin:8px 0;font-size:12px}
        .e{position:relative;padding:0 0 26px 19px;break-inside:avoid}.e:before{content:"";position:absolute;left:0;top:4px;width:8px;height:8px;border-radius:4px;background:#adadad}.e:after{content:"";position:absolute;left:3.5px;top:21px;bottom:5px;width:1px;background:#ebebeb}.e:last-of-type:after{display:none}
        .e .t{font-size:13px;font-weight:500}.box{background:#f5f5f5;border-radius:8px;padding:11px 14px;margin:9px 0 0 18px}.who{margin-top:5px}.pill{border-radius:7px;padding:1px 6px;font-size:10px;margin-left:6px;color:#fff}
        """;

    public static string Html(CheckReport report, DateTimeOffset now)
    {
        var page = new StringBuilder($"<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><title>Provenance report: {Said(report.Name)}</title><style>{Style}</style></head><body>");
        page.Append($"<p class=\"f b\" style=\"margin:0\">Provenance report</p><h1>{Said(report.Name)}</h1><p class=\"s\" style=\"margin:0\">{Said(report.Path)}</p><p class=\"s\">{Said(report.Summary)} Checked {Said(CheckReport.Day(now))}.</p>");
        if (report.Shares.Length > 0)
        {
            page.Append("<div class=\"bar\">").AppendJoin("", report.Shares.Select(share => $"<i style=\"width:{Share(share.Share)}%;background:{Hex(share.Color)}\"></i>")).Append("</div><div class=\"key\">");
            page.AppendJoin("", report.Shares.Select(share => $"<span><i class=\"dot\" style=\"background:{Hex(share.Color)}\"></i><b style=\"font-weight:500\">{Said(share.Label)}</b> <span class=\"s\">{Said(CheckReport.Percent(share.Share))}</span></span>")).Append("</div>");
        }
        page.Append("<div class=\"facts\">").AppendJoin("", report.Facts.Select(fact => $"<p>{Said(fact.Text)}</p>")).Append($"</div><p class=\"f b\" style=\"margin-bottom:12px\">{Said(report.PassagesTitle)}</p>");
        foreach (var passage in report.Passages) page.Append($"<div class=\"part\"><div class=\"words\" style=\"border-color:{Hex(passage.Info?.Style.Color ?? AgentStyle.Person)}\">{Said(passage.Quote)}</div><div class=\"card\">{Card(passage, now)}</div></div>");
        page.Append("<h2>Activity</h2>").AppendJoin("", report.Activity.Select(Event));
        if (report.ActivityNote is { } note) page.Append($"<p class=\"f\">{Said(note)}</p>");
        return page.Append("</body></html>").ToString();
    }

    private static string Card(CheckPassage passage, DateTimeOffset now)
    {
        if (passage.Info is not { } info) return $"<p class=\"t\">Written by {Said(passage.Author ?? "The author")}</p><p class=\"s\">{Said(AuthorNote)}</p>";
        var when = info.At is { } at ? $"<span class=\"s\" style=\"float:right\">{Said(MarkInfo.When(at, now))}</span>" : "";
        if (info.Unrecorded is { } part) return $"{when}<p class=\"t\">{Said(part.Headline)}</p>" + string.Concat(part.Facts.Select(fact => $"<p class=\"s\">{Said(fact)}</p>"));
        var card = new StringBuilder($"{when}<p class=\"t\" style=\"color:{Hex(info.Style.Color)};margin-bottom:1px\">{Said(info.Headline)}</p>");
        if (info.Detail is { } detail) card.Append($"<p class=\"s\">{Said(detail)}</p>");
        if (info.Prompt is { } prompt) card.Append($"<div class=\"ask\"><span class=\"s b\" style=\"font-size:10.5px\">{Said(info.AskedBy == null ? "Asked" : $"Asked by {(info.AskedBy == "You" ? "you" : info.AskedBy)}")}</span><br>“{Said(prompt.Length > 220 ? prompt[..220] + "…" : prompt)}”</div>");
        card.Append($"<p class=\"s\">{Said(info.KeptWords)}</p>");
        if (info.Edited) card.Append($"<p class=\"s\">{Said(info.EditedWords)}</p>");
        card.Append($"<p class=\"s\">{Said(info.Evidence)}</p>");
        if (info.RecordedElsewhereBy is { } by) card.Append($"<p class=\"s\">Carried in the document, signed by {Said(by)}’s Lasso.</p>");
        return card.ToString();
    }
    public const string AuthorNote = "Lasso recorded these words in a save to this file, and no AI’s record covers them.";

    private static string Event(CheckEvent happened)
    {
        var event_ = new StringBuilder($"<div class=\"e\"><div class=\"f\">{Said(happened.When)}</div><div class=\"t\">{Said(happened.Title)}</div><div class=\"who s\">{Said(happened.Actor.Name)}");
        if (happened.Actor.Style is { } style) event_.Append($"<span class=\"pill\" style=\"background:{Hex(style.Color)}\">AI</span>");
        event_.Append("</div>");
        if (happened.Note is { } note) event_.Append($"<div class=\"box\">{Said(note)}</div>");
        if (happened.HasDetails)
        {
            event_.Append("<div class=\"box\">").AppendJoin("", happened.Details.Select(detail => $"<p><span class=\"f\">{Said(detail.Label)}</span> {Said(detail.Value)}</p>"));
            if (happened.Outcome is { } outcome) event_.Append($"<p><span class=\"f\">Result</span> {Said(outcome.Text)}</p>");
            event_.Append("</div>");
        }
        return event_.Append("</div>").ToString();
    }
}
