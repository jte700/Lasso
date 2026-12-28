using System;
using System.Collections.Generic;
using System.Linq;

namespace Lasso.Windows.Core;

/// <summary>One choice in the source switcher. Its project id is null for All.</summary>
public sealed record ScopeEntry(string? ProjectId, string Title, string Symbol)
{
    public static readonly ScopeEntry All = new(null, "All", "lasso");
}

/// <summary>
/// Where suggestions come from: every switched-on folder and app, or one of them alone until All is
/// chosen again. The menu's switches are not touched. Mirrors desktop/SourceScope.swift.
/// </summary>
public sealed class SourceScope
{
    /// <summary>Past this many folders the held list puts the most used first.</summary>
    public const int FullListLimit = 10;

    private IReadOnlyDictionary<string, int> uses = new Dictionary<string, int>();
    public IReadOnlyList<ScopeEntry> Entries { get; private set; } = [ScopeEntry.All];
    public string? ChosenProjectId { get; private set; }
    public ScopeEntry Chosen => Entries.FirstOrDefault(entry => entry.ProjectId == ChosenProjectId) ?? ScopeEntry.All;
    public int ChosenIndex => Math.Max(0, Entries.ToList().FindIndex(entry => entry.ProjectId == ChosenProjectId));
    /// <summary>Long enough that typing to filter helps.</summary>
    public bool ListIsTrimmed => Entries.Count - 1 > FullListLimit;

    /// <summary>A chosen folder that is no longer switched on goes back to All. Returns whether it did.</summary>
    public bool Update(IEnumerable<ScopeEntry> folders, IReadOnlyDictionary<string, int>? uses = null)
    {
        if (uses != null) this.uses = uses;
        Entries = [ScopeEntry.All, .. folders.Where(entry => entry.ProjectId != null).DistinctBy(entry => entry.ProjectId)];
        if (ChosenProjectId == null || Entries.Any(entry => entry.ProjectId == ChosenProjectId)) return false;
        ChosenProjectId = null;
        return true;
    }

    /// <summary>Returns whether the choice changed.</summary>
    public bool Choose(int index)
    {
        if (index < 0 || index >= Entries.Count || Entries[index].ProjectId == ChosenProjectId) return false;
        ChosenProjectId = Entries[index].ProjectId;
        return true;
    }

    /// <summary>The entry some steps away, going round past the last back to All.</summary>
    public int Index(int from, int by) => ((from + by) % Entries.Count + Entries.Count) % Entries.Count;

    /// <summary>The held list's rows, as indexes into <see cref="Entries"/>: those whose title holds the query, best first.</summary>
    public IReadOnlyList<int> FilteredIndexes(string query = "")
    {
        var wanted = query.Trim();
        var folders = Enumerable.Range(1, Entries.Count - 1);
        int Uses(int index) => uses.GetValueOrDefault(Entries[index].ProjectId ?? "");
        if (wanted.Length == 0)
            return [0, .. ListIsTrimmed ? folders.OrderByDescending(Uses) : folders];
        bool Holds(int index) => Entries[index].Title.Contains(wanted, StringComparison.OrdinalIgnoreCase);
        return [.. Holds(0) ? new[] { 0 } : [], .. folders.Where(Holds)
            .OrderByDescending(index => Entries[index].Title.StartsWith(wanted, StringComparison.OrdinalIgnoreCase)).ThenByDescending(Uses)];
    }
}

/// <summary>
/// The apps Lasso suggests in: every app until the user switches it off. The list fills itself with
/// apps typed in. Mirrors desktop/SuggestionApps.swift; an app is its executable's name here.
/// </summary>
public sealed class SuggestionApps(IEnumerable<string> listed, IEnumerable<string> off, string own, int limit = 40)
{
    private readonly HashSet<string> off = new(off, StringComparer.OrdinalIgnoreCase);
    private List<string> listed = [.. listed];
    public IReadOnlyList<string> Listed => listed;
    public IReadOnlyCollection<string> Off => off;
    public bool Allows(string app) => !off.Contains(app);

    /// <summary>Lists an app being typed in. Returns whether the list changed.</summary>
    public bool NoteTyping(string app)
    {
        if (!Listable(app) || listed.Contains(app, StringComparer.OrdinalIgnoreCase)) return false;
        listed.Add(app);
        // Never one that is switched off: forgetting it would quietly turn its suggestions back on.
        while (listed.Count > limit && listed.FindIndex(name => !off.Contains(name)) is >= 0 and var oldest) listed.RemoveAt(oldest);
        return true;
    }

    public bool SetAllowed(string app, bool allowed)
    {
        if (!Listable(app)) return false;
        var changed = allowed ? off.Remove(app) : off.Add(app);
        return NoteTyping(app) || changed;
    }

    private bool Listable(string app) => app.Length > 0 && !string.Equals(app, own, StringComparison.OrdinalIgnoreCase);
    public string Summary => listed.Count == 0 ? "" : off.Count == 0 ? "All on" : $"{off.Count} off";
}
