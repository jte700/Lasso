using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Lasso.Windows.Core;

public sealed record PreviewCell(string Value, bool Cited);
public sealed record PreviewRow(int? Number, PreviewCell[] Cells)
{
    public bool IsCited => Cells.Any(cell => cell.Cited);
}

/// <summary>A block of Markdown, or one line of plain text or code.</summary>
public sealed record TextBlockModel(string Type, string Text, int Level = 0, string? Marker = null, bool? Checked = null,
    bool Cited = false, int? LineNumber = null, string[][]? Rows = null);

public sealed record SlideDeck((int Number, string? Title)[] Slides, double Aspect)
{
    public string Label(int number)
    {
        var title = Slides.FirstOrDefault(slide => slide.Number == number).Title;
        return $"Slide {number} of {Slides.Length}" + (title == null ? "" : " · " + title);
    }
}

public sealed record PdfPreview(string FileUrl, int Page, string SelectedText);
public sealed record VideoPreview(string LocalPath, double Start, double? Duration);

/// <summary>What the card shows of the highlighted row's source. Mirrors AssistDocumentPreview.</summary>
public sealed record DocumentPreview
{
    public string Filename { get; init; } = "";
    public string Path { get; init; } = "";
    public string Location { get; init; } = "";
    public string Context { get; init; } = "";
    public string? ValueText { get; init; }
    public string ObjectType { get; init; } = "SOURCE";
    public string[] Columns { get; init; } = [];
    public string[] Headers { get; init; } = [];
    public PreviewRow[] Rows { get; init; } = [];
    public int? MoreRows { get; init; }
    public TextBlockModel[] Blocks { get; init; } = [];
    public bool IsMarkdown { get; init; }
    public PdfPreview? Pdf { get; init; }
    public VideoPreview? Video { get; init; }
    public SlideDeck? Deck { get; init; }
    public int? SlideNumber { get; init; }
    public ModelPreview? Model { get; init; }
    public string? UnavailableReason { get; init; }
    public string[] History { get; init; } = [];
    public OpenTarget? OpenAt { get; init; }

    /// <summary>The value the cited cell had before its latest change, struck through beside it.</summary>
    public string? PreviousValue => History.Length >= 2 && (ValueText == null || History[0] == ValueText) ? History[1] : null;

    public static DocumentPreview? Parse(JsonElement root)
    {
        var source = root.Get("source");
        if (!source.IsObject()) return null;
        var preview = root.Get("preview");
        var kind = preview.Str("kind") ?? "";
        var history = new List<string>();
        foreach (var value in root.Items("history").Select(entry => entry.Str("value")))
            if (value != null && (history.Count == 0 || history[^1] != value)) history.Add(value);
        var model = kind == "model-plan" ? ModelPreview.Parse(preview) : null;
        var pdf = kind == "pdf" && preview.Str("fileUrl") is { Length: > 0 } file
            ? new PdfPreview(file, Math.Max(1, preview.Int("pageNumber") ?? preview.Int("page") ?? 1), preview.Str("selectedText") ?? "") : null;
        var location = Json.FirstText(preview.Str("location"), source.Str("location"));
        // One line beside where the value is, and only when it changed more than once.
        var shown = history.Take(4).ToArray();
        if (history.Count >= 3 && shown.All(value => value.Length <= 32))
        {
            var line = string.Join(" → ", shown.Reverse());
            location = location.Length == 0 ? line : $"{location} · {line}";
        }
        var markdown = preview.Str("format") == "markdown";
        var start = preview.Num("startTime");
        return new()
        {
            Filename = source.Str("filename") ?? "", Path = root.Str("path") ?? "", Location = location,
            Context = Json.FirstText(preview.Str("text"), source.Str("context")), ValueText = source.Str("valueText"),
            ObjectType = source.Str("objectType") ?? "SOURCE", Columns = preview.Strings("columns"), Headers = preview.Strings("headers"),
            Rows = preview.Items("rows").Select(row => new PreviewRow(row.Int("rowNumber"),
                row.Items("cells").Select(cell => new PreviewCell(cell.Str("value") ?? "", cell.Bool("cited") == true)).ToArray())).ToArray(),
            MoreRows = preview.Int("moreRows"), IsMarkdown = markdown,
            Blocks = kind is not ("text" or "video") ? [] : markdown
                ? preview.Items("blocks").Select(MarkdownBlock).ToArray()
                : preview.Items("lines").Select(line => new TextBlockModel("line", line.Str("value") ?? "",
                    Cited: line.Bool("cited") == true, LineNumber: line.Int("lineNumber"))).ToArray(),
            Pdf = pdf, Model = model, SlideNumber = preview.Int("slideNumber"), Deck = ParseDeck(preview.Get("deck")),
            Video = kind == "video" && preview.Str("localPath") is { Length: > 0 } path && start is >= 0 and <= 86_400
                ? new(path, start.Value, preview.Num("duration")) : null,
            UnavailableReason = kind switch
            {
                "model-unavailable" => preview.Str("reason") ?? "This indexed element has no available drawing geometry.",
                "model-plan" when model == null => "The model contains no usable drawing geometry for this preview.",
                "pdf" when pdf == null => "The indexed PDF preview address is unavailable. Select this result again to retry.",
                _ => null,
            },
            History = [.. history], OpenAt = OpenTarget.Parse(preview.Get("openAt")),
        };
    }

    private static TextBlockModel MarkdownBlock(JsonElement block) => new(block.Str("type") ?? "paragraph", block.Str("text") ?? "",
        block.Int("level") ?? 0, block.Str("marker"), block.Bool("checked"), block.Bool("cited") == true, Rows:
        block.Items("rows").Where(row => row.ValueKind == JsonValueKind.Array).Select(row => row.EnumerateArray().Select(cell => cell.ToString()).ToArray()).ToArray());

    public static SlideDeck? ParseDeck(JsonElement json)
    {
        var slides = json.Items("slides").Where(slide => slide.Int("number") > 0)
            .Select(slide => (slide.Int("number")!.Value, slide.Str("title")?.Trim() is { Length: > 0 } title ? title : null)).ToArray();
        return slides.Length == 0 ? null : new(slides, json.Num("aspect") is > 0 and var aspect ? Math.Clamp(aspect, 0.2, 5) : 16.0 / 9);
    }
}

/// <summary>Where in a file the citation is, so the file can be opened there. The server's openAt.</summary>
public sealed partial record OpenTarget(string? Sheet, string? Cell, int? Page, int? Line, int? Slide)
{
    /// <summary>The cited words, and which time they appear.</summary>
    public string? Text { get; init; }
    public int Occurrence { get; init; } = 1;
    public double? Time { get; init; }

    [GeneratedRegex("^[A-Z]{1,3}[1-9][0-9]{0,6}$")] private static partial Regex CellName();

    /// <summary>Only what is safe to hand to another program: a real cell, a sheet's plain name, a sensible number.</summary>
    public static OpenTarget? Parse(JsonElement json)
    {
        if (!json.IsObject()) return null;
        static int? Within(int? value, int most) => value >= 1 && value <= most ? value : null;
        var sheet = json.Str("sheet") is { Length: > 0 and <= 255 } name && !name.Any(char.IsControl) ? name : null;
        var text = json.Str("text")?.Trim() is { Length: > 0 } words ? words[..Math.Min(words.Length, 1200)] : null;
        return new(sheet, json.Str("cell") is { } cell && CellName().IsMatch(cell) ? cell : null, Within(json.Int("page"), 1_000_000),
            Within(json.Int("line"), 100_000_000), Within(json.Int("slide"), 100_000)) { Text = text, Occurrence = Within(json.Int("occurrence"), 10_000) ?? 1, Time = json.Num("time") is >= 0 and var time ? time : null };
    }
}

/// <summary>The typed words a suggestion matched, found whole in its preview.</summary>
public static class WordMarks
{
    public static IReadOnlyList<TextRange> Find(IEnumerable<string> words, string text) =>
        words.Where(word => word.Length > 0).Distinct(StringComparer.OrdinalIgnoreCase).SelectMany(word =>
            Regex.Matches(text, @"(?<![\p{L}\p{N}])" + Regex.Escape(word) + @"(?![\p{L}\p{N}])", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)
                .Select(match => new TextRange(match.Index, match.Index + match.Length)))
            .OrderBy(range => range.Start).ToArray();
}

[Flags]
public enum InlineStyle { Plain = 0, Bold = 1, Italic = 2, Code = 4, Strike = 8, Link = 16 }

/// <summary>Markdown's inline syntax as styled runs. The server has already split the blocks.</summary>
public static class InlineMarkdown
{
    private static readonly Regex Token = new(
        @"\\(?<plain>[\\`*_{}\[\]()#+\-.!~|>])|(?<ticks>`+)(?<code>.+?)(?<!`)\k<ticks>(?!`)|!?\[(?<link>[^\]\n]*)\]\([^)\s]*(?:\s+""[^""]*"")?\)" +
        @"|(?<!\w)(?<b>\*\*|__)(?=\S)(?<bold>.+?)(?<=\S)\k<b>|\*\*(?=\S)(?<bold>.+?)(?<=\S)\*\*|~~(?=\S)(?<strike>.+?)(?<=\S)~~" +
        @"|(?<!\w)_(?=\S)(?<italic>.+?)(?<=\S)_(?!\w)|\*(?=[^\s*])(?<italic>.+?)(?<=[^\s*])\*(?!\*)",
        RegexOptions.Compiled | RegexOptions.CultureInvariant, TimeSpan.FromMilliseconds(200));

    public static IReadOnlyList<(string Text, InlineStyle Style)> Parse(string text)
    {
        var runs = new List<(string, InlineStyle)>();
        try { Add(text, InlineStyle.Plain, runs, 0); }
        catch (RegexMatchTimeoutException) { return [(text, InlineStyle.Plain)]; }
        return runs;
    }

    private static void Add(string text, InlineStyle style, List<(string, InlineStyle)> runs, int depth)
    {
        void Plain(string part)
        {
            if (part.Length == 0) return;
            if (runs.Count > 0 && runs[^1].Item2 == style) runs[^1] = (runs[^1].Item1 + part, style);
            else runs.Add((part, style));
        }
        var at = 0;
        if (depth < 6) foreach (Match match in Token.Matches(text))
        {
            Plain(text[at..match.Index]);
            at = match.Index + match.Length;
            if (match.Groups["plain"].Success) Plain(match.Groups["plain"].Value);
            else if (match.Groups["code"].Success) runs.Add((match.Groups["code"].Value, style | InlineStyle.Code));
            else if (match.Groups["link"].Success) Add(match.Groups["link"].Value, style | InlineStyle.Link, runs, depth + 1);
            else if (match.Groups["bold"].Success) Add(match.Groups["bold"].Value, style | InlineStyle.Bold, runs, depth + 1);
            else if (match.Groups["italic"].Success) Add(match.Groups["italic"].Value, style | InlineStyle.Italic, runs, depth + 1);
            else Add(match.Groups["strike"].Value, style | InlineStyle.Strike, runs, depth + 1);
        }
        Plain(text[at..]);
    }
}
