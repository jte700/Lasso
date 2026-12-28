using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Lasso.Windows.Core;

/// <summary>Another source the card offered for the same words, kept so the phrase can change to it.</summary>
public sealed record ReferenceAlternative(string Text, string Label, string Detail, string Path, string Location,
    string ObjectId, string? VersionId, string? SnapshotId, string ProjectId, string? UsageObjectId)
{
    public const int Limit = 8;
    public double? VideoTime { get; init; }
    public bool Verbatim { get; init; }

    public static ReferenceAlternative? From(Suggestion suggestion) => suggestion.ObjectId == null ? null
        : new(suggestion.InsertText, suggestion.Label, suggestion.Detail, suggestion.Path, suggestion.Location, suggestion.ObjectId,
            suggestion.VersionId, suggestion.SnapshotId, suggestion.ProjectId, suggestion.UsageObjectId)
        { VideoTime = suggestion.VideoTime, Verbatim = suggestion.Verbatim };

    /// <summary>The accepted source first, then the others as the card ranked them.</summary>
    public static ReferenceAlternative[] Offered(ReferenceAlternative? accepted, IEnumerable<ReferenceAlternative> others, bool samePassage = false)
    {
        var list = new List<ReferenceAlternative>();
        if (accepted != null) list.Add(accepted);
        foreach (var other in others)
            if (!list.Any(entry => entry.ObjectId == other.ObjectId && (entry.Text == other.Text || samePassage))) list.Add(other);
        return list.Take(Limit).ToArray();
    }
}

public enum ReferenceState { Healthy, Changed, Stale, Missing }

/// <summary>Words in another app that came from a source. Local to this PC; the document is never marked. Mirrors DependencyReference.</summary>
public sealed record Reference(string Id, string ProjectId, string ObjectId, string? VersionId, string? SnapshotId,
    string App, string DocumentContext, TextAnchor Anchor, string Label, string ValueText, string Path, string Location, DateTimeOffset CreatedAt)
{
    public ReferenceState State { get; init; }
    public double? VideoTime { get; init; }
    public string? ShareToken { get; init; }
    public ReferenceAlternative[]? Alternatives { get; init; }

    public int CurrentAlternative()
    {
        if (Alternatives == null) return -1;
        var exact = Array.FindIndex(Alternatives, entry => entry.ObjectId == ObjectId && string.Equals(entry.Text, Anchor.Text, StringComparison.OrdinalIgnoreCase));
        return exact >= 0 ? exact : Array.FindIndex(Alternatives, entry => entry.ObjectId == ObjectId);
    }

    public int OtherAlternatives => ShareToken != null || Alternatives == null ? 0 : Alternatives.Length - (CurrentAlternative() >= 0 ? 1 : 0);

    /// <summary>Why the source can or cannot be changed, as the menu says it.</summary>
    public string ChangeCaption => ShareToken != null ? "A share link keeps the source it was made for"
        : Alternatives == null ? "Lasso didn’t keep the other suggestions for these words"
        : OtherAlternatives switch
        {
            0 => "No other source was suggested for these words",
            1 => "1 other source suggested for these words",
            var count => $"{count} other sources suggested for these words",
        };

    public Reference ChangedTo(ReferenceAlternative source, TextAnchor anchor) => this with
    {
        ObjectId = source.ObjectId, VersionId = source.VersionId, SnapshotId = source.SnapshotId, ProjectId = source.ProjectId, Label = source.Label,
        ValueText = source.Detail, Path = source.Path, Location = source.Location, VideoTime = source.VideoTime, Anchor = anchor, State = ReferenceState.Healthy,
    };
}

/// <summary>The words a source change writes in place of the phrase.</summary>
public static class ReferenceSwap
{
    public static string Words(ReferenceAlternative chosen, ReferenceAlternative? current, string shown, string before)
    {
        if (chosen.Verbatim) return chosen.Text;
        // The phrase was lowered to fit its sentence, so its replacement is too.
        var lowered = current != null && current.Text != shown && string.Equals(current.Text, shown, StringComparison.OrdinalIgnoreCase);
        return InsertionCasing.Match(chosen.Text, lowered ? "a" : "", before);
    }
}

/// <summary>Every linked phrase, saved beside the app's settings.</summary>
public sealed class ReferenceStore
{
    private const int Limit = 1000;
    private readonly string path;
    private List<Reference> references = [];
    public IReadOnlyList<Reference> All => references;
    public int Revision { get; private set; }

    public ReferenceStore(string path)
    {
        this.path = path;
        try
        {
            if (File.Exists(path) && new FileInfo(path).Length < 20_000_000)
                references = (JsonSerializer.Deserialize<List<Reference>>(File.ReadAllText(path)) ?? [])
                    .Where(entry => entry is { Id: not null, ObjectId: not null, ProjectId: not null, Anchor.Text: not null, App: not null, DocumentContext: not null }).ToList();
        }
        catch (Exception error) when (error is IOException or JsonException or UnauthorizedAccessException) { }
    }

    public Reference? Find(string id) => references.Find(entry => entry.Id == id);
    public void Add(Reference reference)
    {
        references.RemoveAll(entry => entry.Id == reference.Id);
        references.Add(reference);
        if (references.Count > Limit) references.RemoveRange(0, references.Count - Limit);
        Save();
    }
    public void Remove(string id) { if (references.RemoveAll(entry => entry.Id == id) > 0) Save(); }
    public void Update(Reference reference)
    {
        var index = references.FindIndex(entry => entry.Id == reference.Id);
        if (index < 0 || references[index] == reference) return;
        references[index] = reference;
        Save();
    }

    public Reference[] In(string app, string context) =>
        references.Where(entry => entry.App == app && entry.DocumentContext == context).ToArray();

    private void Save()
    {
        Revision++;
        try
        {
            File.WriteAllText(path + ".tmp", JsonSerializer.Serialize(references));
            File.Move(path + ".tmp", path, true);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { }
    }
}

/// <summary>Which document a window shows, from its title, without the parts that change while it is written in.</summary>
public static partial class DocumentIdentity
{
    [GeneratedRegex(@"^\s*(?:[*●•]\s*|\(\d+\+?\)\s*)+|\s*(?:\*|\s-\s(?:Saved|Saving\.\.\.|Compatibility Mode|Autosaved|Last saved.*?|Read-Only))(?=\s-\s|$)", RegexOptions.IgnoreCase)]
    private static partial Regex Passing();

    public static string Of(string title) => Passing().Replace(title, "").Trim();
}

/// <summary>Links that go along when linked words are copied. Mirrors ReferenceClipboard.</summary>
public static class CarriedLinks
{
    public sealed record Carried(Reference Reference, TextRange Range);
    private const int LongestCopy = 200_000;

    private static string Clean(string text) => text.Replace('\r', '\n').Replace('\u2028', '\n').Replace('\u2029', '\n').Replace('\u00A0', ' ').Replace('\u202F', ' ');
    private static TextRange? Find(TextAnchor anchor, string text) => TextAnchorResolver.Resolve(new(Clean(anchor.Text), Clean(anchor.PrefixContext), Clean(anchor.SuffixContext), anchor.ApproximateOffset), Clean(text)) is { IsResolved: true } found ? found.Range : null;

    /// <summary>The links inside copied words.</summary>
    /// <param name="selection">What is selected in the document, which after a copy is what was copied.</param>
    /// <param name="cut">Links whose words were just taken out of the document.</param>
    public static List<Carried> Of(string copied, string document, TextRange? selection, IEnumerable<Reference> standing, IEnumerable<Reference> cut)
    {
        var carried = new List<Carried>();
        if (copied.Length is 0 or > LongestCopy) return carried;
        var text = Clean(copied);
        foreach (var reference in standing)
        {
            // Only the selected place counts: the same number elsewhere is not the linked one.
            if (selection is not { } chosen || Find(reference.Anchor, document) is not { } at || at.Start < chosen.Start || at.End > chosen.End) continue;
            var words = Clean(reference.Anchor.Text);
            var nth = Count(Clean(document)[chosen.Start..at.Start], words);
            var start = -1;
            for (var i = 0; i <= nth; i++) { start = text.IndexOf(words, start + 1, StringComparison.Ordinal); if (start < 0) break; }
            if (start >= 0) carried.Add(new(reference, new(start, start + words.Length)));
        }
        foreach (var reference in cut) if (Find(reference.Anchor, copied) is { } at) carried.Add(new(reference, at));
        return carried.DistinctBy(entry => (entry.Range, entry.Reference.ObjectId)).ToList();
    }

    private static int Count(string text, string words)
    {
        var count = 0;
        for (var at = text.IndexOf(words, StringComparison.Ordinal); at >= 0; at = text.IndexOf(words, at + words.Length, StringComparison.Ordinal)) count++;
        return count;
    }

    /// <summary>Where the carried words stand once pasted before the caret.</summary>
    public static IEnumerable<Carried> Placed(IReadOnlyList<Carried> carried, string copied, TextRange pasted, string field)
    {
        string text = Clean(copied), page = Clean(field);
        foreach (var entry in carried)
        {
            var words = text[entry.Range.Start..entry.Range.End];
            var nth = Count(text[..entry.Range.Start], words);
            var start = pasted.Start - 1;
            for (var i = 0; i <= nth; i++) { start = page.IndexOf(words, start + 1, StringComparison.Ordinal); if (start < 0) break; }
            if (start >= pasted.Start && start + words.Length <= pasted.End) yield return entry with { Range = new(start, start + words.Length) };
        }
    }
}
