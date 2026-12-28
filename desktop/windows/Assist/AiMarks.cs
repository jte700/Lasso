using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using Lasso.Windows.Core;

namespace Lasso.Windows.Assist;

/// <summary>
/// What an AI wrote, as this PC saw it happen and as the server's record of the open file says.
/// Mirrors AIAuthorshipHighlighter; the brackets themselves are drawn with the linked phrases.
/// </summary>
internal sealed class AiMarks(LassoApi api)
{
    private static readonly TimeSpan AnswerLife = TimeSpan.FromSeconds(5), DeletionGrace = TimeSpan.FromSeconds(3);
    private readonly SnippetStore store = new(Path.Combine(HostPaths.Root, "ai-snippets.json"));
    private readonly Dictionary<string, (FileAuthorship Record, DateTime At)> answers = new(StringComparer.OrdinalIgnoreCase);
    private readonly HashSet<string> asking = new(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<string, DateTime> missingSince = [];
    private readonly Dictionary<string, (string MarkId, bool Whole)> asked = [];
    private Dictionary<string, Snippet> snippets = [];
    private FileAuthorship? file;

    /// <summary>The server's record of the open file changed, so its marks are read again.</summary>
    internal event Action? Changed;

    /// <summary>The words to look for in the document, by ids <see cref="Found"/> understands.</summary>
    internal List<(string Id, TextAnchor Anchor)> Phrases(string app, string document, string? path)
    {
        asked.Clear();
        snippets = [];
        file = null;
        if (!HostSettings.Current.MarksAiText) return [];
        var phrases = new List<(string, TextAnchor)>();
        foreach (var snippet in store.In(app, document)) { snippets[snippet.Id] = snippet; phrases.Add((snippet.Id, snippet.Anchor)); }
        if (path == null) return phrases;
        AskIfStale(path);
        if (!answers.TryGetValue(path, out var answer)) return phrases;
        file = answer.Record;
        for (var i = 0; i < Math.Min(80, file.Spans.Length); i++)
        {
            var span = file.Spans[i];
            Ask($"file:{i}", span.MarkId, span.Anchor, true);
            for (var piece = 0; piece < span.Pieces.Length; piece++) Ask($"file:{i}:{piece}", span.MarkId, span.Pieces[piece], false);
        }
        return phrases;
        void Ask(string id, string markId, TextAnchor anchor, bool whole) { asked[id] = (markId, whole); phrases.Add((id, anchor)); }
    }

    internal List<MarkedText> Found(AutomationReader.Scan scan)
    {
        var marks = new List<MarkedText>();
        var taken = new List<TextRange>();
        var drawn = new HashSet<string>();
        bool Free(TextRange range) => !taken.Any(other => other.Start < range.End && range.Start < other.End);
        foreach (var part in scan.Found)
        {
            if (!snippets.TryGetValue(part.Id, out var snippet)) continue;
            if (!Free(part.Range)) { store.Remove(snippet.Id); continue; }
            taken.Add(part.Range);
            if (snippet.MarkId != null) drawn.Add(snippet.MarkId);
            marks.Add(new(snippet.Id, snippet.Info, InOrder(part.Bounds), Brackets.Before(part.Range, scan.Text), Brackets.After(part.Range, scan.Text)));
        }
        // Words gone for a moment may be on their way somewhere else in the document.
        foreach (var id in snippets.Keys)
        {
            if (!scan.Missing.Contains(id)) { missingSince.Remove(id); continue; }
            if (!missingSince.TryGetValue(id, out var since)) missingSince[id] = since = DateTime.UtcNow;
            if (DateTime.UtcNow - since >= DeletionGrace) { store.Remove(id); missingSince.Remove(id); }
        }
        if (file == null) return marks;
        foreach (var group in scan.Found.Where(part => asked.ContainsKey(part.Id)).GroupBy(part => part.Id.Split(':')[1]))
        {
            var markId = asked[group.First().Id].MarkId;
            if (drawn.Contains(markId) || !file.Marks.TryGetValue(markId, out var info)) continue;
            // Edited inside, a stretch is found by the pieces of it that still stand, in order.
            var parts = group.FirstOrDefault(part => asked[part.Id].Whole) is { } whole ? [whole] : group.OrderBy(part => part.Range.Start).ToArray();
            if (parts.Any(part => !Free(part.Range))) continue;
            marks.Add(new($"file:{markId}:{group.Key}", info, InOrder(parts.SelectMany(part => part.Bounds)), Brackets.Before(parts[0].Range, scan.Text), Brackets.After(parts[^1].Range, scan.Text)));
        }
        return marks;
    }

    private static System.Windows.Rect[] InOrder(IEnumerable<System.Windows.Rect> lines) => lines.OrderBy(line => Math.Round(line.Top / 3)).ThenBy(line => line.Left).ToArray();

    private async void AskIfStale(string path)
    {
        if (answers.TryGetValue(path, out var known) && DateTime.UtcNow - known.At < AnswerLife || !asking.Add(path)) return;
        try
        {
            var record = FileAuthorship.Parse(await api.GetAsync($"api/ai-authorship?path={LassoApi.Escape(path)}", default, 4));
            var before = known.Record;
            answers[path] = (record, DateTime.UtcNow);
            if (answers.Count > 24) answers.Remove(answers.MinBy(entry => entry.Value.At).Key);
            if (before == null || before.Spans.Length != record.Spans.Length || !before.Spans.Zip(record.Spans).All(pair => pair.First.MarkId == pair.Second.MarkId && pair.First.Anchor == pair.Second.Anchor)) Changed?.Invoke();
        }
        catch (Exception error) when (LassoApi.IsExpected(error)) { }
        finally { asking.Remove(path); }
    }

    internal async void RecordWritten(string kind, string agent, string agentId, string? tool, string? prompt, string text, TextAnchor? anchor, string app, string document)
    {
        var path = await DocumentPath.FindAsync(AssistNative.GetForegroundWindow());
        var appName = AppNames.Of(app);
        string? id = null;
        if (anchor != null)
        {
            id = "ai_" + Guid.NewGuid().ToString("N")[..8];
            store.Add(new(id, kind, agentId, agent, tool, prompt, app, appName, document, path, anchor, DateTimeOffset.Now));
            Changed?.Invoke();
        }
        try
        {
            var body = new Dictionary<string, object?> { ["kind"] = kind, ["agent"] = agent, ["tool"] = tool, ["prompt"] = prompt, ["text"] = text, ["hostApp"] = appName, ["documentPath"] = path };
            var mark = (await api.PostAsync("api/ai-marks", body.Where(entry => entry.Value != null).ToDictionary(entry => entry.Key, entry => entry.Value), default, 6)).Get("mark").Str("id");
            if (id != null && mark != null) store.SetMark(id, mark);
        }
        catch (Exception error) when (LassoApi.IsExpected(error)) { HostPaths.Log("AI record: " + error.Message); }
    }
}

/// <summary>A program's own name, such as "Microsoft Word" for winword.exe.</summary>
internal static class AppNames
{
    private static readonly Dictionary<string, string> Known = [];
    internal static string Of(string app)
    {
        if (Known.TryGetValue(app, out var name)) return name;
        name = Path.GetFileNameWithoutExtension(app);
        if (name.Length > 0) name = char.ToUpperInvariant(name[0]) + name[1..];
        if (!HostSettings.Current.AppPaths.TryGetValue(app, out var path)) return name;
        try { if (System.Diagnostics.FileVersionInfo.GetVersionInfo(path) is { FileDescription: { Length: > 1 and < 60 } said }) name = said; }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { }
        return Known[app] = name;
    }
}

/// <summary>The file a window shows: Word is asked, and for others the title's name is looked up among Windows' recent files.</summary>
internal static class DocumentPath
{
    private static readonly Dictionary<string, (string? Path, DateTime At)> Known = [];
    private static readonly object Lock = new();
    [DllImport("oleaut32.dll", PreserveSig = true)] private static extern int GetActiveObject(ref Guid type, IntPtr reserved, [MarshalAs(UnmanagedType.IUnknown)] out object? found);

    /// <summary>An Office program that is already running, or null.</summary>
    internal static dynamic? Running(string program)
    {
        if (Type.GetTypeFromProgID(program) is not { } type) return null;
        var id = type.GUID;
        return GetActiveObject(ref id, IntPtr.Zero, out var found) == 0 ? found : null;
    }

    internal static Task<string?> FindAsync(IntPtr window) => Task.Run(() =>
    {
        var title = AssistNative.WindowTitle(window);
        var app = Path.GetFileName(AssistNative.ProgramPath(window) ?? "").ToLowerInvariant();
        if (title.Length == 0 || app.Length == 0) return null;
        var key = app + "|" + title;
        lock (Lock) if (Known.TryGetValue(key, out var known) && DateTime.UtcNow - known.At < TimeSpan.FromSeconds(20)) return known.Path;
        string? path = null;
        try { path = app == "winword.exe" ? Word() : Recent(title); }
        // Word answers nothing while one of its dialogs is open.
        catch (Exception error) when (error is COMException or InvalidCastException or IOException or UnauthorizedAccessException or ArgumentException or Microsoft.CSharp.RuntimeBinder.RuntimeBinderException) { }
        lock (Lock) { if (Known.Count > 60) Known.Clear(); Known[key] = (path, DateTime.UtcNow); }
        return path;
    });

    private static string? Word()
    {
        var word = Running("Word.Application");
        if (word == null || word!.Documents.Count == 0) return null;
        string path = word!.ActiveDocument.FullName;
        return Path.IsPathFullyQualified(path) && File.Exists(path) ? path : null;
    }

    private static string? Recent(string title)
    {
        var name = title.Split(" - ")[0].Trim(' ', '*', '●');
        if (name.Length is 0 or > 200 || name.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0) return null;
        var folder = new DirectoryInfo(Environment.GetFolderPath(Environment.SpecialFolder.Recent));
        // Windows may hide a file's extension in its title.
        var link = folder.EnumerateFiles(name + "*.lnk").Where(file => { var target = file.Name[..^4]; return target.Equals(name, StringComparison.OrdinalIgnoreCase) || Path.GetFileNameWithoutExtension(target).Equals(name, StringComparison.OrdinalIgnoreCase); })
            .OrderByDescending(file => file.LastWriteTimeUtc).FirstOrDefault();
        if (link == null || Type.GetTypeFromProgID("WScript.Shell") is not { } type) return null;
        dynamic shell = Activator.CreateInstance(type)!;
        string target = shell.CreateShortcut(link.FullName).TargetPath;
        return File.Exists(target) ? target : null;
    }
}
