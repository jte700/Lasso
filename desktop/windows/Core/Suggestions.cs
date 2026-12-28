using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.Json;

namespace Lasso.Windows.Core;

/// <summary>A value's recent change, as the row's dim detail names it. Mirrors desktop/AssistValueChange.swift.</summary>
public sealed record ValueChange(string Kind, string PreviousValue, string CurrentValue, string? PreviousDisplay = null,
    string? CurrentDisplay = null)
{
    public string PreviousShown => PreviousDisplay ?? PreviousValue;

    public static ValueChange? Parse(JsonElement json)
    {
        var kind = json.Str("kind");
        var previous = json.Str("previousValue");
        var current = json.Str("currentValue");
        if (kind is not ("edited" or "recalculated" or "stale-typed") || string.IsNullOrEmpty(previous) || string.IsNullOrEmpty(current)) return null;
        string? Shown(string name) => json.Str(name) is { Length: > 0 } text ? text : null;
        return new(kind, previous, current, Shown("previousDisplay"), Shown("currentDisplay"));
    }

    public string Detail(string detail)
    {
        if (Kind == "stale-typed") return "changed from " + PreviousShown;
        var shown = detail.Trim(' ', '\t');
        var value = shown.Length == 0 || shown == CurrentValue || shown == CurrentDisplay ? CurrentDisplay ?? CurrentValue : shown;
        return $"{value} · was {PreviousShown}";
    }
}

/// <summary>One row of the suggestion card. Mirrors desktop/AssistSuggestion.swift.</summary>
public sealed record Suggestion
{
    /// <summary>What gets typed into the focused app.</summary>
    public required string InsertText { get; init; }
    public required string Label { get; init; }
    public string Detail { get; init; } = "";
    public string Path { get; init; } = "";
    /// <summary>The exact sheet and cell, page, row or passage.</summary>
    public string Location { get; init; } = "";
    public CompletionReplacement? Replacement { get; init; }
    /// <summary>The indexed object behind the row; null for plain sentence completions, which link to nothing.</summary>
    public string? ObjectId { get; init; }
    public string? VersionId { get; init; }
    public string? SnapshotId { get; init; }
    public string? UsageObjectId { get; init; }
    public required string ProjectId { get; init; }
    public string? RankingReason { get; init; }
    public string? PreviewText { get; init; }
    public bool SentenceContinuation { get; init; }
    public bool Shareable { get; init; } = true;
    /// <summary>It has values below it that End narrows the card to.</summary>
    public bool Narrowable { get; init; }
    /// <summary>Code: inserted exactly as written.</summary>
    public bool Verbatim { get; init; }
    public bool TableNavigable { get; init; }
    public bool SheetPickable { get; init; }
    public string[] MatchedWords { get; init; } = [];
    public double? VideoTime { get; init; }
    /// <summary>Typed at the caret exactly as spelled, with no space put before it.</summary>
    public bool JoinsTyping { get; init; }
    public bool StartsMidLine { get; init; }
    /// <summary>Tab opens the passage picker on its document instead of inserting it.</summary>
    public bool OpensPassagePicker { get; init; }
    public bool FromPassagePicker { get; init; }
    public ValueChange? Change { get; init; }
    /// <summary>The tabbed sheet cell whose row brought this cell into the list.</summary>
    public string? RowMateOf { get; init; }
    public bool DetailDescribesSource { get; init; }

    public bool IsShareable => ObjectId != null && Shareable;
    public string? PassageObjectId => ObjectId ?? (UsageObjectId == "completion-source" ? null : UsageObjectId);
    public bool OffersWords => !TableNavigable && !Narrowable && WordChoice.Offers(InsertText, Path);
    public string Identity => $"{ProjectId}|{ObjectId ?? UsageObjectId}|{InsertText}";
    public LinkedSource? Source => ObjectId != null && SnapshotId != null ? new(ProjectId, ObjectId, SnapshotId, Label) : null;

    public Suggestion? Choosing(WordChoice words) => words.ChosenText is { } text
        ? this with { InsertText = text, StartsMidLine = words.StartsMidLine } : null;

    /// <summary>What Tab writes, in the case of what was typed.</summary>
    public string CasedFor(string documentText)
    {
        if (Verbatim || Replacement is not { } replacement || replacement.Start > documentText.Length) return InsertText;
        return InsertionCasing.Match(InsertText, replacement.TypedText, documentText[..replacement.Start]);
    }
}

public sealed record Prediction(IReadOnlyList<Suggestion> Suggestions, string? Heading, LinkedSource? Focus, bool HasRowMates, string? WorkspaceRevision);

/// <summary>Reads the server's answer to a prediction. Mirrors GlobalAssistant.parse.</summary>
public static class PredictionParser
{
    private static readonly HashSet<string> SheetExtensions = new(StringComparer.OrdinalIgnoreCase) { ".xlsx", ".xlsm", ".xls", ".csv", ".tsv" };
    private static readonly HashSet<string> PickedExtensions = new(StringComparer.OrdinalIgnoreCase)
        { ".mov", ".mp4", ".m4v", ".pptx", ".pdf", ".docx", ".md", ".markdown", ".txt", ".text", ".rst", ".log" };

    public static Prediction Parse(JsonElement root, string requestedText, IReadOnlySet<string> activeProjects)
    {
        var prediction = root.Get("prediction");
        var context = prediction.Get("sourceContext");
        var source = context.Get("source");
        LinkedSource? focus = source.Str("id") is { } id && source.Str("snapshotId") is { } snapshot && source.Str("projectId") is { } project
            ? new(project, id, snapshot, source.Str("label") ?? "") : null;
        var heading = prediction.Str("workspaceHeading") is { Length: > 0 } workspace ? workspace.ToLowerInvariant()
            : source.Str("label") is { } label ? $"components from {label}".ToLowerInvariant() : null;
        var revision = prediction.Get("workspaceRevision") switch
        {
            { ValueKind: JsonValueKind.String } text => text.GetString(),
            { ValueKind: JsonValueKind.Number } number => number.GetRawText(),
            _ => null,
        };
        return new(Suggestions(prediction, requestedText, activeProjects), heading, focus, context.Bool("hasRowMates") == true, revision);
    }

    private static IReadOnlyList<Suggestion> Suggestions(JsonElement prediction, string text, IReadOnlySet<string> active)
    {
        var results = new List<(Suggestion Suggestion, int Rank)>();
        var identities = new HashSet<string>(StringComparer.Ordinal);

        // Every row belongs to a folder that is switched on; an older server's single-folder answer names none.
        string? Owner(params JsonElement[] values)
        {
            foreach (var value in values) if (value.Str("projectId") is { } id) return active.Contains(id) ? id : null;
            return active.Count == 1 ? active.First() : null;
        }

        void Append(Suggestion suggestion, JsonElement entry)
        {
            if (!identities.Add(suggestion.Identity)) return;
            var candidate = entry.Get("dependencyCandidate") is { ValueKind: JsonValueKind.Object } inner ? inner : entry;
            var kind = candidate.Get("anchor").Str("kind");
            var sheet = candidate.Str("path") is { } path && SheetExtensions.Contains(System.IO.Path.GetExtension(path));
            var sheetFile = sheet && candidate.Str("id") != null;
            var change = ValueChange.Parse(entry.Get("change"));
            results.Add((suggestion with
            {
                TableNavigable = kind is "table-row" or "table-cell" || sheetFile,
                SheetPickable = (sheet && kind is "table-row" or "table-cell" or "table-column") || sheetFile,
                MatchedWords = entry.Strings("matchedWords"),
                Change = change,
                Detail = change?.Detail(suggestion.Detail) ?? suggestion.Detail,
            }, entry.Int("rankOrder") ?? int.MaxValue));
        }

        var completion = prediction.Get("completion");
        if (completion.Str("insertText") is { Length: > 0 } continued)
        {
            var candidate = completion.Get("dependencyCandidate");
            var source = completion.Get("source");
            if (Owner(completion, candidate, source) is { } project)
                Append(new()
                {
                    InsertText = continued, Label = continued.Trim(' ', '\t'), Detail = "sentence", Path = source.Str("path") ?? "",
                    Replacement = new(text.Length, ""), VersionId = candidate.Str("versionId"),
                    SnapshotId = candidate.Str("snapshotId") ?? source.Str("snapshotId"), UsageObjectId = candidate.Str("id"),
                    ProjectId = project, RankingReason = candidate.Get("ranking").Str("reason"),
                    PreviewText = completion.Str("sourceSentence") ?? continued.Trim(), SentenceContinuation = true,
                    OpensPassagePicker = OpensPicker(candidate),
                }, completion);
        }

        foreach (var entry in prediction.Items("workspaceCompletions").Concat(prediction.Items("sourceCompletions")))
        {
            var candidate = entry.Get("dependencyCandidate");
            var insert = entry.Str("replacementText") ?? entry.Str("insertText") ?? "";
            var verbatim = entry.Bool("verbatim") == true;
            if (insert.Length == 0 || Owner(entry, candidate) is not { } project ||
                CompletionReplacement.Capture(entry.Int("claimStart"), entry.Int("claimEnd"), text, replacingSpaces: verbatim) is not { } replacement) continue;
            var path = candidate.Str("path")?.Trim() is { Length: > 0 } own ? own : entry.Str("provenanceLabel")?.Trim() ?? "";
            Append(new()
            {
                InsertText = insert, Label = entry.Str("label") ?? insert,
                Detail = entry.Str("detail") ?? candidate.Str("valueText") ?? entry.Str("category") ?? "",
                Path = path, Location = Location(candidate), Replacement = replacement,
                ObjectId = candidate.Str("id"), VersionId = candidate.Str("versionId"), SnapshotId = candidate.Str("snapshotId"),
                UsageObjectId = candidate.Str("id"), ProjectId = project, RankingReason = candidate.Get("ranking").Str("reason"),
                PreviewText = entry.Str("sourceSentence") ?? insert, Shareable = candidate.Bool("shareable") ?? true,
                Narrowable = candidate.Bool("narrowable") == true, Verbatim = verbatim,
                OpensPassagePicker = !verbatim && OpensPicker(candidate), RowMateOf = entry.Str("rowMateOf"),
                DetailDescribesSource = entry.Str("detail") != null,
            }, entry);
        }

        foreach (var claim in prediction.Items("claims"))
        {
            var type = claim.Str("type") ?? "";
            int? start = claim.Int("start"), end = claim.Int("end");
            var completesName = claim.Bool("partial") == true &&
                type is "ENTITY" or "STUDY_VARIABLE" or "LITERATURE" or "TABLE_REFERENCE" or "FIGURE";
            var matchedName = completesName ? CompletionReplacement.Capture(start, end, text, claim.Str("text")) : null;
            if (completesName && matchedName == null) continue;
            var typedNumber = type is "QUANTITATIVE" or "SAMPLE_SIZE" ? CompletionReplacement.TerminalNumber(text) : null;
            foreach (var candidate in claim.Items("candidates"))
            {
                var label = candidate.Str("label") ?? "";
                var value = candidate.Str("valueText") ?? candidate.Str("displayValue");
                var insert = InsertionText(type, label, value, candidate.Str("completionText"));
                if (insert.Length == 0 || Owner(candidate, claim) is not { } project) continue;
                var replacement = matchedName ?? typedNumber ?? CompletionReplacement.TypedSpelling(start, end, text, insert) ?? new(text.Length, "");
                // A quote is rewritten from its opening mark, so its link covers the whole quoted sentence and citation.
                var quote = type == "QUOTED_PHRASE" ? CompletionReplacement.Capture(start, text.Length, text) : null;
                Append(new()
                {
                    InsertText = quote == null ? insert : quote.ExpectedText + insert, Label = label,
                    Detail = candidate.Str("detail") ?? value ?? candidate.Str("objectType") ?? "",
                    Path = candidate.Str("path") ?? "", Location = Location(candidate), Replacement = quote ?? replacement,
                    ObjectId = candidate.Str("id"), VersionId = candidate.Str("versionId"), SnapshotId = candidate.Str("snapshotId"),
                    UsageObjectId = candidate.Str("id"), ProjectId = project, RankingReason = candidate.Get("ranking").Str("reason"),
                    PreviewText = Passage(candidate), Shareable = candidate.Bool("shareable") ?? true,
                    Narrowable = candidate.Bool("narrowable") == true, VideoTime = candidate.Get("anchor").Num("time"),
                    JoinsTyping = type == "QUOTED_PHRASE", DetailDescribesSource = candidate.Str("detail") != null,
                    OpensPassagePicker = OpensPicker(candidate),
                }, candidate);
            }
        }
        // The server ranks every row in one order, which its groups only split up. OrderBy keeps ties in place.
        return results.OrderBy(result => result.Rank).Select(result => result.Suggestion).ToArray();
    }

    /// <summary>What accepting a claim's candidate types: its name or its value, by what the writer is asking for.</summary>
    public static string InsertionText(string type, string label, string? value, string? completion)
    {
        var completes = !string.IsNullOrWhiteSpace(completion);
        return type switch
        {
            "QUOTED_PHRASE" => completion ?? "",
            // A column's value describes it for the preview; acceptance types its name.
            "STUDY_VARIABLE" => completes ? completion! : label,
            "ENTITY" when completes => completion!,
            "ENTITY" or "DATASET_REFERENCE" or "FIGURE" or "TABLE_REFERENCE" or "METHOD" when label.Length > 0 => label,
            _ => value ?? label,
        };
    }

    private static string? Passage(JsonElement candidate)
    {
        if (candidate.Str("quotedPhrase")?.Trim() is { Length: > 0 } quoted) return quoted;
        return candidate.Get("metadata").Str("componentType") == "TEXT_EXCERPT" &&
            candidate.Str("valueText")?.Trim() is { Length: > 0 } sentence ? sentence : null;
    }

    public static bool OpensPicker(JsonElement candidate) => candidate.Str("id") != null && candidate.Str("path") is { } path &&
        PickedExtensions.Contains(System.IO.Path.GetExtension(path)) && candidate.Get("anchor").IsObject() &&
        candidate.Get("metadata").Str("componentType") is "TEXT_EXCERPT" or "PDF_EXCERPT" or "VIDEO_SEGMENT";

    public static string Location(JsonElement candidate)
    {
        var anchor = candidate.Get("anchor");
        var metadata = candidate.Get("metadata");
        var kind = anchor.Str("kind");
        if (kind == "cad-property" && (anchor.Str("label") ?? candidate.Str("label")) is { } label)
            return metadata.Str("entityName") is { Length: > 0 } part && label.StartsWith(part + " ", StringComparison.Ordinal)
                ? label[(part.Length + 1)..] : label;
        var sheet = anchor.Str("sheet") ?? metadata.Str("sheet") ?? "";
        if (anchor.Int("rowIndex") is int row && anchor.Int("columnIndex") is int column && column >= 0)
        {
            var cell = ColumnName(column) + row;
            return sheet.Length == 0 ? cell : $"{sheet}!{cell}";
        }
        if ((anchor.Int("pageNumber") ?? metadata.Int("pageNumber")) is int page) return $"p. {page}";
        if ((anchor.Str("rowKey") ?? metadata.Str("rowKey")) is { Length: > 0 } rowKey)
            return sheet.Length == 0 ? rowKey : $"{sheet} · {rowKey}";
        if (anchor.Int("slideNumber") is int slide) return $"Slide {slide}";
        if (kind == "video-time" && (anchor.Num("time") ?? anchor.Num("start")) is double time) return TimeLabel(time);
        if (kind == "line-range" && anchor.Int("lineStart") is int first)
            return anchor.Int("lineEnd") is int last && last > first ? $"Lines {first}–{last}" : $"Line {first}";
        return sheet;
    }

    /// <summary>A time as a player shows it: 0:02, 12:40, 1:02:03.</summary>
    public static string TimeLabel(double seconds)
    {
        var whole = (long)Math.Floor(Math.Clamp(seconds, 0, 360_000_000));
        long hours = whole / 3600, minutes = whole % 3600 / 60, rest = whole % 60;
        return hours > 0 ? $"{hours}:{minutes:00}:{rest:00}" : $"{minutes}:{rest:00}";
    }

    /// <summary>A sheet column's letters, from 0 for A.</summary>
    public static string ColumnName(int index)
    {
        var name = new StringBuilder();
        for (; index >= 0; index = index / 26 - 1) name.Insert(0, (char)('A' + index % 26));
        return name.ToString();
    }
}

/// <summary>Files of an indexed folder, never one outside it. Mirrors desktop/AssistSourceIdentity.swift.</summary>
public static class SourceIdentity
{
    /// <summary>One key per owning file, so everything from a document stays one colour.</summary>
    public static string Key(string path, string objectId)
    {
        if (string.IsNullOrWhiteSpace(path)) return "object:" + objectId;
        var parts = new List<string>();
        foreach (var part in path.Trim().Replace('\\', '/').Split('/', StringSplitOptions.RemoveEmptyEntries))
        {
            if (part == ".") continue;
            if (part == ".." && parts.Count > 0 && parts[^1] != "..") parts.RemoveAt(parts.Count - 1);
            else parts.Add(part);
        }
        return "file:" + string.Join('/', parts).Normalize(NormalizationForm.FormC).ToLowerInvariant();
    }

    /// <summary>A path written one way, so two can be compared.</summary>
    public static string Normal(string path) => path.Trim().Replace('\\', '/').Normalize(NormalizationForm.FormC);

    /// <summary>The source's file on this PC, or null when its path, or a link inside the folder, leads out of the folder.</summary>
    public static string? LocalFile(string projectRoot, string sourcePath)
    {
        if (!System.IO.Path.IsPathFullyQualified(projectRoot) || string.IsNullOrWhiteSpace(sourcePath)) return null;
        try
        {
            var root = Resolve(System.IO.Path.GetFullPath(projectRoot));
            var file = Resolve(System.IO.Path.GetFullPath(System.IO.Path.Combine(root,
                sourcePath.Trim().Replace('/', System.IO.Path.DirectorySeparatorChar))));
            var prefix = System.IO.Path.TrimEndingDirectorySeparator(root) + System.IO.Path.DirectorySeparatorChar;
            var comparison = OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal;
            return file.StartsWith(prefix, comparison) && File.Exists(file) ? file : null;
        }
        catch (Exception error) when (error is IOException or ArgumentException or UnauthorizedAccessException or NotSupportedException) { return null; }
    }

    /// <summary>Follows every link on the way to the path, as the last component alone is not enough to stay inside a folder.</summary>
    private static string Resolve(string path)
    {
        var root = System.IO.Path.GetPathRoot(path) ?? "";
        var resolved = root;
        foreach (var part in path[root.Length..].Split(System.IO.Path.DirectorySeparatorChar, StringSplitOptions.RemoveEmptyEntries))
        {
            resolved = System.IO.Path.Combine(resolved, part);
            FileSystemInfo entry = Directory.Exists(resolved) ? new DirectoryInfo(resolved) : new FileInfo(resolved);
            if (entry.Exists && entry.LinkTarget != null && entry.ResolveLinkTarget(true) is { } target) resolved = target.FullName;
        }
        return resolved;
    }
}
