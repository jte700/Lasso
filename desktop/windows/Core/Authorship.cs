using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Lasso.Windows.Core;

/// <summary>An AI's name and colour in every mark and card. Mirrors AIAgentStyle.</summary>
public sealed record AgentStyle(string Key, string Name, FolderColor Color)
{
    public static readonly FolderColor Person = Rgb(0x8EC5F4);
    private static readonly Dictionary<string, string> Aliases = new() { ["codex"] = "chatgpt", ["openai"] = "chatgpt", ["anthropic"] = "claude", ["antigravity"] = "gemini" };
    private static readonly Dictionary<string, FolderColor> Known = new()
    {
        ["claude"] = Rgb(0xD97757), ["chatgpt"] = Rgb(0x10A37F), ["gemini"] = Rgb(0x5B8DEF), ["copilot"] = Rgb(0x3BA7E5), ["perplexity"] = Rgb(0x20B8CD),
        ["mistral"] = Rgb(0xFA7A3C), ["grok"] = Rgb(0x9A9A9A), ["deepseek"] = Rgb(0x4D6BFE), ["meta-ai"] = Rgb(0x0668E1), ["qwen"] = Rgb(0x615CED),
        ["kimi"] = Rgb(0x5E9BFF), [Unrecorded.UnverifiedId] = Rgb(0x9CA3AF), [Unrecorded.PastedId] = Rgb(0xE0A84F),
    };

    private static FolderColor Rgb(int hex) => new((byte)(hex >> 16), (byte)(hex >> 8), (byte)hex);

    public static AgentStyle Of(string? agentId, string name)
    {
        var said = (agentId?.Replace("agent:", "") ?? name).ToLowerInvariant();
        var key = Aliases.FirstOrDefault(entry => said.StartsWith(entry.Key, StringComparison.Ordinal)).Value
            ?? Known.Keys.FirstOrDefault(entry => said.StartsWith(entry, StringComparison.Ordinal)) ?? said;
        return new(key, name, Known.TryGetValue(key, out var color) ? color : Rgb(0xA78BFA));
    }
}

public sealed record MarkEditor(string Name, bool You);

/// <summary>One stretch of text an AI wrote, as the server or this PC recorded it. Mirrors AIMarkInfo.</summary>
public sealed record MarkInfo(string Id, string Kind, string AgentId, string AgentName)
{
    public string? Model { get; init; }
    public string? Tool { get; init; }
    public string? Prompt { get; init; }
    public string? HostApp { get; init; }
    public string? Command { get; init; }
    public string? AskedBy { get; init; }
    public DateTimeOffset? At { get; init; }
    public int Written { get; init; }
    public int Kept { get; init; }
    public int EditedInside { get; init; }
    /// <summary>In a document with no file to compare with, so what was edited is not known.</summary>
    public bool Unsaved { get; init; }
    public string? RecordedElsewhereBy { get; init; }
    public MarkEditor[] Editors { get; init; } = [];
    public Unrecorded? Unrecorded { get; init; }
    public AgentStyle Style => AgentStyle.Of(AgentId, AgentName);

    internal static string? Text(JsonElement json, string name) => json.Str(name)?.Trim() is { Length: > 0 } text ? text : null;

    public static MarkInfo? Parse(JsonElement json)
    {
        var agent = json.Get("agent");
        if (json.Str("id") is not { } id || agent.Str("id") is not { } agentId || agent.Str("name") is not { } agentName) return null;
        JsonElement initiated = json.Get("initiatedBy"), asked = json.Get("askedBy"), recorded = json.Get("recordedBy");
        return new(id, json.Str("kind") ?? "edit", agentId, agentName)
        {
            Model = Text(json, "model"), Tool = Text(json, "tool"), Prompt = Text(json, "prompt"), HostApp = Text(json, "hostApp"), Command = Text(json, "command"),
            AskedBy = asked.IsObject() ? asked.Bool("you") == true ? "You" : Text(asked, "name") : initiated.Str("type") == "HUMAN_SELF" ? "You" : Text(initiated, "name"),
            At = DateTimeOffset.TryParse(json.Str("at"), out var at) ? at : null,
            Written = json.Int("written") ?? 0, Kept = json.Int("kept") ?? 0, EditedInside = json.Int("editedInside") ?? 0,
            RecordedElsewhereBy = recorded.Bool("you") == false ? Text(recorded, "name") : null,
            Editors = json.Items("editors").Select(editor => Text(editor, "name") is { } name ? new MarkEditor(name, editor.Bool("you") == true) : null).OfType<MarkEditor>().ToArray(),
        };
    }

    public double KeptShare => Math.Min(1, (double)Kept / Math.Max(1, Math.Max(Written, Kept + EditedInside)));

    // MARK: What the card says

    public string Headline => Kind == "paste" ? $"Pasted from {AgentName}" : $"Written by {AgentName}";
    public string? Detail
    {
        get
        {
            var through = Kind switch { "edit" or "command" => Tool ?? "Claude Code", "writer" => "Lasso’s writer", "agent" => "Review Changes", _ => Tool };
            var said = string.Join(" · ", new[] { Model, through }.OfType<string>());
            return said.Length == 0 ? null : said;
        }
    }

    public string Evidence
    {
        get
        {
            var inside = HostApp == null ? "" : $" in {HostApp}";
            var said = Kind switch
            {
                "edit" => $"Recorded by {Tool ?? "Claude Code"}’s hook as it edited the file.",
                "command" => $"Written while {Tool ?? "Claude Code"} ran{(Command == null ? " a command" : $" “{(Command.Length > 60 ? Command[..60] : Command)}”")}.",
                "writer" => $"Typed in by Lasso’s writer{inside}.",
                "paste" => $"Copied from {Tool ?? AgentName} and pasted{inside}.",
                "agent" => "Made through Review Changes in Lasso.",
                _ => "Recorded when it was written.",
            };
            return RecordedElsewhereBy == null ? said : $"{said[..^1]} on {RecordedElsewhereBy}’s computer.";
        }
    }

    public bool Edited => !Unsaved && KeptShare < 0.995;
    public int KeptPercent => Math.Clamp((int)Math.Round(KeptShare * 100, MidpointRounding.AwayFromZero), 0, 100);
    public string KeptWords => Edited ? $"{KeptPercent}% as {AgentName} wrote it" : Kind == "paste" ? "Not edited since it was pasted." : $"Not edited since {AgentName} wrote it.";
    public string EditedWords
    {
        get
        {
            var share = $"{100 - KeptPercent}% edited";
            var names = (Editors.Any(editor => editor.You) ? new[] { "you" } : []).Concat(Editors.Where(editor => !editor.You).Select(editor => editor.Name)).Distinct().ToArray();
            return names.Length switch { 0 => share + " since", 1 => $"{share} by {names[0]}", _ => $"{share} by {string.Join(", ", names[..^1])} and {names[^1]}" };
        }
    }

    public static string When(DateTimeOffset at, DateTimeOffset now)
    {
        var ago = now - at;
        return ago.TotalSeconds < 60 ? "just now" : ago.TotalMinutes < 60 ? $"{(int)ago.TotalMinutes} min. ago" : ago.TotalHours < 24 ? $"{(int)ago.TotalHours} hr. ago"
            : ago.TotalDays < 7 ? $"{(int)ago.TotalDays} day{((int)ago.TotalDays == 1 ? "" : "s")} ago" : ago.TotalDays < 31 ? $"{(int)(ago.TotalDays / 7)} wk. ago"
            : ago.TotalDays < 365 ? $"{(int)(ago.TotalDays / 30.4)} mo. ago" : $"{(int)(ago.TotalDays / 365.25)} yr. ago";
    }
}

/// <summary>Text with no record of who wrote it, and only what is known about how it came. Mirrors AIUnrecorded.</summary>
public sealed record Unrecorded(string Kind)
{
    public const string UnverifiedId = "unverified", PastedId = "pasted-at-once";
    public string? SavedBy { get; init; }
    public string? After { get; init; }
    public bool AfterYou { get; init; }
    public DateTimeOffset? At { get; init; }
    public int Words { get; init; }
    public int? Seconds { get; init; }
    public string? Agent { get; init; }
    public string? Evidence { get; init; }
    public string? Host { get; init; }
    public Unrecorded[] Links { get; init; } = [];

    private static DateTimeOffset? Date(JsonElement json) => DateTimeOffset.TryParse(json.Str("at"), out var at) ? at : null;

    public static Unrecorded Parse(string kind, JsonElement json)
    {
        JsonElement arrival = json.Get("arrival"), burst = json.Get("burst");
        return new(kind)
        {
            SavedBy = MarkInfo.Text(arrival, "savedBy"), After = MarkInfo.Text(arrival, "after"), AfterYou = arrival.Bool("afterYou") == true,
            At = Date(kind == "unverified" ? arrival : burst), Words = burst.Int("words") ?? 0, Seconds = burst.Int("seconds"),
            Agent = MarkInfo.Text(json, "agent"), Evidence = MarkInfo.Text(json, "evidence"), Host = MarkInfo.Text(json, "host"),
            Links = json.Items("traces").Select(link => Parse("link", link)).ToArray(),
        };
    }

    public MarkInfo Info(string id) => new(id, Kind, Kind switch { "unverified" => UnverifiedId, "pastedAtOnce" => PastedId, _ => $"agent:{(Agent ?? "ai").ToLowerInvariant()}" }, Agent ?? "No record")
        { At = At, Unrecorded = this };

    public string Headline => Kind switch { "unverified" => "No record of how this was written", "pastedAtOnce" => "Pasted all at once", _ => $"Link cited by {Agent ?? "an AI"}" };

    public string[] Facts
    {
        get
        {
            var links = Links.Where(link => link.Evidence != null).Select(link => $"It holds a link {link.Agent ?? "an AI"} cited: its address carries {link.Evidence}.");
            return Kind switch
            {
                "unverified" => [AfterYou ? "Added after you last had this document." : After != null ? $"Added after {After}’s Lasso last saw this document." : "Added in a save from another computer.",
                    .. SavedBy == null ? [] : new[] { $"Word says {SavedBy} saved it last." }, .. links,
                    "Whoever added it had no Lasso running, so nothing recorded whether a person or an AI wrote it."],
                "pastedAtOnce" => [Speed, .. links, "Lasso did not see where the words came from, so it cannot say whether a person or an AI wrote them."],
                _ => [.. Evidence == null ? [] : new[] { $"Its address carries {Evidence}, which {Agent ?? "the AI"} adds to the pages it cites." }, .. Host == null ? [] : new[] { $"It points to {Host}." },
                    "The words around it may have come with it. Nothing recorded who wrote them."],
            };
        }
    }

    private string Speed
    {
        get
        {
            var count = $"{Words} word{(Words == 1 ? "" : "s")}";
            if (Seconds is not { } seconds) return $"{count} appeared in one save, faster than anyone types.";
            var gap = seconds < 90 ? $"{Math.Max(1, seconds)} second{(seconds <= 1 ? "" : "s")}" : $"{(int)Math.Round(seconds / 60.0, MidpointRounding.AwayFromZero)} minutes";
            return $"{count} appeared in a save {gap} after the one before, faster than anyone types.";
        }
    }
}

/// <summary>Where a mark's text is in its document: whole, or in pieces when it was edited inside.</summary>
public sealed record MarkSpan(string MarkId, TextAnchor Anchor, TextAnchor[] Pieces);

/// <summary>The server's record of one file.</summary>
public sealed record FileAuthorship(MarkSpan[] Spans, Dictionary<string, MarkInfo> Marks)
{
    public static FileAuthorship Parse(JsonElement root)
    {
        return root.Bool("found") == true ? Read(root) : new([], []);
    }

    /// <summary>The marks and spans of an answer known to hold a record, as a document check's report is.</summary>
    public static FileAuthorship Read(JsonElement root)
    {
        var marks = root.Items("marks").Select(MarkInfo.Parse).OfType<MarkInfo>().GroupBy(mark => mark.Id).ToDictionary(group => group.Key, group => group.Last());
        var spans = root.Items("spans").Select(span => span.Str("markId") is { } id ? Span(id, span) : null).OfType<MarkSpan>().ToList();
        foreach (var (kind, key) in new[] { ("unverified", "unverified"), ("pastedAtOnce", "pastedAtOnce"), ("link", "traces") })
        {
            var index = 0;
            foreach (var part in root.Items(key))
            {
                var id = $"{kind}:{index++}";
                if (Span(id, part) is not { } span) continue;
                spans.Add(span);
                marks[id] = Unrecorded.Parse(kind, part).Info(id);
            }
        }
        return new([.. spans], marks);
    }

    private static TextAnchor? Anchor(JsonElement json, int start) => json.Str("text") is { Length: > 0 } text ? new(text, json.Str("prefix") ?? "", json.Str("suffix") ?? "", start) : null;
    private static MarkSpan? Span(string id, JsonElement json)
    {
        var start = json.Int("start") ?? 0;
        return Anchor(json, start) is not { } anchor ? null : new(id, anchor, json.Items("pieces").Select(piece => Anchor(piece, start)).OfType<TextAnchor>().ToArray());
    }
}

/// <summary>An AI app or website text was copied from. Mirrors AISource, with Windows' program names.</summary>
public sealed record AiSource(string Agent, string Tool, string App)
{
    public string AgentId => "agent:" + string.Join("-", Regex.Split(Agent.ToLowerInvariant(), @"[^\p{L}\p{N}]+").Where(part => part.Length > 0));

    private static readonly Dictionary<string, string> Apps = new()
    {
        ["chatgpt.exe"] = "ChatGPT", ["codex.exe"] = "ChatGPT", ["claude.exe"] = "Claude", ["perplexity.exe"] = "Perplexity", ["copilot.exe"] = "Copilot", ["m365copilot.exe"] = "Copilot",
        ["gemini.exe"] = "Gemini", ["grok.exe"] = "Grok", ["deepseek.exe"] = "DeepSeek", ["lechat.exe"] = "Mistral", ["qwen.exe"] = "Qwen", ["kimi.exe"] = "Kimi",
    };
    private static readonly HashSet<string> Browsers =
        ["chrome.exe", "msedge.exe", "firefox.exe", "brave.exe", "vivaldi.exe", "opera.exe", "arc.exe", "dia.exe", "comet.exe", "chatgpt atlas.exe", "atlas.exe", "zen.exe", "librewolf.exe", "chromium.exe"];
    private static readonly (string Site, string Agent)[] Sites =
    [
        ("chatgpt.com", "ChatGPT"), ("chat.openai.com", "ChatGPT"), ("claude.ai", "Claude"), ("gemini.google.com", "Gemini"), ("aistudio.google.com", "Gemini"),
        ("notebooklm.google.com", "Gemini"), ("copilot.microsoft.com", "Copilot"), ("copilot.cloud.microsoft", "Copilot"), ("m365.cloud.microsoft", "Copilot"), ("perplexity.ai", "Perplexity"),
        ("chat.mistral.ai", "Mistral"), ("grok.com", "Grok"), ("chat.deepseek.com", "DeepSeek"), ("meta.ai", "Meta AI"), ("chat.qwen.ai", "Qwen"), ("kimi.com", "Kimi"), ("kimi.moonshot.cn", "Kimi"),
    ];

    public static bool IsBrowser(string app) => Browsers.Contains(app);
    public static AiSource? OfApp(string app) => Apps.TryGetValue(app, out var agent) ? new(agent, $"the {(agent == "Mistral" ? "Le Chat" : agent)} app", app) : null;

    /// <summary>The AI behind a page's address, which a browser may show without its scheme.</summary>
    public static AiSource? OfPage(string address, string browser)
    {
        if (!Uri.TryCreate(address.Contains("://", StringComparison.Ordinal) ? address : "https://" + address, UriKind.Absolute, out var url) || url.Scheme is not ("http" or "https")) return null;
        bool Within(string site) => url.Host == site || url.Host.EndsWith("." + site, StringComparison.OrdinalIgnoreCase);
        if (Array.Find(Sites, entry => Within(entry.Site)) is { Site: not null } found) return new(found.Agent, found.Site, browser);
        return Within("x.com") && url.AbsolutePath.StartsWith("/i/grok", StringComparison.Ordinal) ? new("Grok", "x.com/i/grok", browser) : null;
    }
}

/// <summary>Text an AI wrote through this PC, kept until its document's own record has it.</summary>
public sealed record Snippet(string Id, string Kind, string AgentId, string AgentName, string? Tool, string? Prompt, string App, string AppName, string Document, string? Path, TextAnchor Anchor, DateTimeOffset CreatedAt)
{
    public string? MarkId { get; init; }
    public MarkInfo Info => new(MarkId ?? Id, Kind, AgentId, AgentName) { Tool = Tool, Prompt = Prompt, HostApp = AppName, AskedBy = "You", At = CreatedAt, Written = Anchor.Text.Length, Kept = Anchor.Text.Length, Unsaved = Path == null };

    /// <summary>Where pasted words are before the caret, allowing for an editor that restyled them.</summary>
    public static TextRange? Pasted(string pasted, string before)
    {
        static string Clean(string text) => text.Replace("\r\n", "\n").Replace('\r', '\n').Replace('\u2028', '\n').Replace('\u2029', '\n');
        var wanted = Clean(pasted.Trim());
        // Positions are the field's own, so its breaks are only swapped one for one.
        var field = before.Replace('\r', '\n').Replace('\u2028', '\n').Replace('\u2029', '\n');
        if (wanted.Length == 0) return null;
        if (field.LastIndexOf(wanted, StringComparison.Ordinal) is >= 0 and var start) return new(start, start + wanted.Length);
        var opening = wanted[..Math.Min(60, wanted.IndexOf('\n') is > 0 and var line ? line : wanted.Length)];
        start = field.LastIndexOf(opening, StringComparison.Ordinal);
        if (start < 0) return null;
        var end = field.TrimEnd().Length;
        return end > start && end - start >= wanted.Length * 0.8 && end - start <= wanted.Length * 1.25 ? new(start, end) : null;
    }
}

public sealed class SnippetStore
{
    private const int Limit = 500;
    private readonly string path;
    private readonly List<Snippet> snippets = [];

    public SnippetStore(string path)
    {
        this.path = path;
        try { if (File.Exists(path)) snippets.AddRange((JsonSerializer.Deserialize<List<Snippet>>(File.ReadAllText(path)) ?? []).Where(entry => entry is { Id: not null, App: not null, Document: not null, Anchor.Text: not null })); }
        catch (Exception error) when (error is IOException or JsonException or UnauthorizedAccessException) { }
    }

    public Snippet[] In(string app, string document) => snippets.Where(entry => entry.App == app && entry.Document == document).OrderByDescending(entry => entry.CreatedAt).Take(80).ToArray();
    public void Add(Snippet snippet) { snippets.Add(snippet); if (snippets.Count > Limit) snippets.RemoveRange(0, snippets.Count - Limit); Save(); }
    public void SetMark(string id, string markId) { var index = snippets.FindIndex(entry => entry.Id == id); if (index < 0) return; snippets[index] = snippets[index] with { MarkId = markId }; Save(); }
    public void Remove(string id) { if (snippets.RemoveAll(entry => entry.Id == id) > 0) Save(); }

    private void Save()
    {
        try { File.WriteAllText(path + ".tmp", JsonSerializer.Serialize(snippets)); File.Move(path + ".tmp", path, true); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { }
    }
}

/// <summary>How much room there is beside marked text for its bracket.</summary>
public enum BracketRoom { None, Tight, Wide }

public static class Brackets
{
    private static bool IsSpace(char unit) => unit is '\t' or ' ' or '\u00A0';
    private static bool IsBreak(char unit) => unit is '\n' or '\r' or '\u2028' or '\u2029';

    public static BracketRoom Before(TextRange range, string text)
    {
        var at = range.Start - 1;
        if (at < 0 || at >= text.Length || IsBreak(text[at])) return BracketRoom.Wide;
        return !IsSpace(text[at]) ? BracketRoom.None : at == 0 || IsSpace(text[at - 1]) || IsBreak(text[at - 1]) ? BracketRoom.Wide : BracketRoom.Tight;
    }

    public static BracketRoom After(TextRange range, string text)
    {
        var at = range.End;
        if (at >= text.Length || IsBreak(text[at])) return BracketRoom.Wide;
        return !IsSpace(text[at]) ? BracketRoom.None : at + 1 >= text.Length || IsSpace(text[at + 1]) || IsBreak(text[at + 1]) ? BracketRoom.Wide : BracketRoom.Tight;
    }

    public static double Gap(BracketRoom room, double height) => room switch { BracketRoom.Wide => 3, BracketRoom.Tight => Math.Min(3, Math.Max(0.6, height * 0.076 - 0.7)), _ => 0 };
}
