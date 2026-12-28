using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text.Json;

namespace Lasso.Windows.Core;

public sealed record ReadProgress(int Percent, string Phase, string Kind)
{
    public static ReadProgress? Parse(JsonElement json) => json.Int("percent") is { } percent ? new(Math.Clamp(percent, 0, 100), json.Str("phase") ?? "", json.Str("kind") ?? "") : null;
    public string Activity => Phase switch
    {
        "waiting" => "Waiting to start", "fetching" => "Reading the app", "listing" => "Finding files", "reading" => "Reading files",
        "indexing" => Kind == "rereading" ? "Re-reading files" : "Indexing files", "saving" => "Saving the index", "warming" => "Preparing suggestions", _ => "Indexing files",
    };
}

public sealed record FolderIssue(string Message, string? Fix)
{
    public static FolderIssue? Parse(JsonElement json) => json.Str("message") is { Length: > 0 } message ? new(message, json.Get("fix").Str("label")) : null;
}

/// <summary>A folder Lasso reads.</summary>
public sealed record WorkDirectory(string Id, string Name, string RootPath, bool Active, bool Available, string? Error, FolderIssue? Issue, string? Note, ReadProgress? Progress, bool Pending, int FileCount, int OnlyInCloud)
{
    public static WorkDirectory? Parse(JsonElement json) => json.Str("id") is { } id && json.Str("rootPath") is { } path
        ? new(id, json.Str("name") ?? Path.GetFileName(path.Replace('\\', '/').TrimEnd('/')), path, json.Bool("active") == true, json.Bool("available") != false, json.Str("error"), FolderIssue.Parse(json.Get("issue")),
            json.Get("note").Str("message"), ReadProgress.Parse(json.Get("indexing")), json.Bool("pending") == true, json.Int("fileCount") ?? 0, json.Int("onlyInCloud") ?? 0) : null;

    /// <summary>Switched on and present, but not usable for suggestions.</summary>
    public bool NeedsAttention => Active && Available && !string.IsNullOrEmpty(Error);
    public bool Suggests => Active && Available && !Pending && string.IsNullOrEmpty(Error);
}

/// <summary>An app or cloud drive whose items Lasso reads. It switches on and off like a folder.</summary>
public sealed record ConnectedApp(string Id, string Provider, string Name, string? ProjectId, string Status, bool Active, int ItemCount, DateTime? LastSynced, string? Error, FolderIssue? Issue, ReadProgress? Progress, bool IsCloud, int OnlyInCloud, string? Account)
{
    public static ConnectedApp? Parse(JsonElement json) => json.Str("id") is { } id && json.Str("provider") is { } provider
        ? new(id, provider, json.Str("name") ?? provider, json.Str("projectId"), json.Str("status") ?? "ready", json.Bool("active") == true, json.Int("itemCount") ?? 0,
            DateTime.TryParse(json.Str("lastSyncedAt"), CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out var synced) ? synced : null,
            json.Str("error"), FolderIssue.Parse(json.Get("issue")), ReadProgress.Parse(json.Get("indexing")), json.Str("kind") == "cloud", json.Int("onlyInCloud") ?? 0, json.Str("account")) : null;
    public bool IsBusy => Status is "connecting" or "syncing" || Progress != null;
}

public enum CloudStep { AddFolder, SignIn, SetUp }

/// <summary>A cloud drive that can be connected from the panel.</summary>
public sealed record CloudOffer(string Provider, string Name, bool Connected, bool Available, CloudStep Step)
{
    public static CloudOffer? Parse(JsonElement json) => json.Str("provider") is { Length: > 0 } provider
        ? new(provider, json.Str("name") ?? provider, json.Bool("connected") == true, json.Bool("available") != false, json.Str("signIn") switch { "none" => CloudStep.AddFolder, "browser" => CloudStep.SignIn, _ => CloudStep.SetUp }) : null;
    public string Title => $"Connect {Name}…";
    public string Help => Step switch
    {
        CloudStep.AddFolder => $"Lasso reads your {Name} where it is on this PC. Nothing is copied or uploaded.",
        CloudStep.SignIn => $"Sign in to {Name} in your browser. Lasso only reads your files.",
        _ => $"Opens the Connect window to set up {Name} sign-in, then sign in. Lasso only reads your files.",
    };
}

/// <summary>A removable drive, and what Lasso kept from it.</summary>
public sealed record ExternalDrive(string Id, string Name, string RootPath, bool Connected, string? Decision, string[] Workspaces)
{
    public static ExternalDrive? Parse(JsonElement json) => json.Str("id") is { Length: > 0 } id && json.Str("name") is { } name && json.Str("rootPath") is { } root
        ? new(id, name, root, json.Bool("connected") == true, json.Str("pendingAction") is "connected" or "disconnected" ? json.Str("pendingAction") : null, json.Items("projects").Select(project => project.Str("name")).OfType<string>().ToArray()) : null;

    public string Title(string shown) => Decision != null ? shown + " (needs a decision)" : Connected ? shown : shown + " (offline)";
    public string Summary => !Connected
        ? Workspaces.Length == 1 ? "Disconnected. Its saved index stays searchable." : $"Disconnected. Its {Workspaces.Length} saved indexes stay searchable."
        : Workspaces.Length == 0 ? "Connected. Lasso reads only the files you choose." : "Connected. Indexed: " + string.Join(", ", Workspaces);

    /// <summary>The chosen folders as places on the drive, or null when one is not on it.</summary>
    public string[]? RelativePaths(IEnumerable<string> folders)
    {
        static string Normal(string path) => path.Replace('\\', '/').TrimEnd('/');
        var root = Normal(RootPath);
        var places = folders.Select(Normal).Select(folder => folder.Equals(root, StringComparison.OrdinalIgnoreCase) ? "." : folder.StartsWith(root + "/", StringComparison.OrdinalIgnoreCase) ? folder[(root.Length + 1)..] : null).ToArray();
        return places.Contains(null) ? null : places.OfType<string>().ToArray();
    }

    public (string Message, string Details) RemovalQuestion(string shown) => ($"Remove saved data for “{shown}”?",
        $"Lasso will delete {(Workspaces.Length == 1 ? "its indexed workspace" : $"its {Workspaces.Length} indexed workspaces")}, cached file copies and version history from this PC, including any edits not yet saved to the drive. This can’t be undone. The files on the drive are not changed.");
}

/// <summary>Folders picked for removal, with Shift choosing a run. Mirrors DirectorySelection.</summary>
public sealed record FolderSelection(IReadOnlySet<string> Ids, string? Anchor = null)
{
    public static readonly FolderSelection None = new(new HashSet<string>());
    public FolderSelection Toggling(string id, IReadOnlyList<string> order, bool range)
    {
        int start = Anchor == null ? -1 : order.ToList().IndexOf(Anchor), end = order.ToList().IndexOf(id);
        if (range && start >= 0 && end >= 0) return new(Ids.Union(order.Skip(Math.Min(start, end)).Take(Math.Abs(start - end) + 1)).ToHashSet(), id);
        return new((Ids.Contains(id) ? Ids.Where(item => item != id) : Ids.Append(id)).ToHashSet(), id);
    }
    public FolderSelection All(IEnumerable<string> order) => new(order.ToHashSet(), Anchor);
    public bool ContainsAll(IReadOnlyCollection<string> order) => order.Count > 0 && order.All(Ids.Contains);
    public FolderSelection Pruned(IReadOnlyCollection<string> order) { var kept = Ids.Where(order.Contains).ToHashSet(); return new(kept, Anchor != null && kept.Contains(Anchor) ? Anchor : null); }
    public string[] Ordered(IEnumerable<string> order) => order.Where(Ids.Contains).ToArray();
}

/// <summary>What the Add Work Directories row says while folders are added and just after.</summary>
public sealed record FolderAddition(string[] Paths, bool? Succeeded = null)
{
    private static string Key(string path) => path.Replace('\\', '/').TrimEnd('/').ToLowerInvariant();
    public bool Includes(string rootPath) => Paths.Any(path => Key(path) == Key(rootPath));

    public (string Title, string Detail, int? Percent, bool Failed) State(IReadOnlyList<WorkDirectory> folders)
    {
        var found = Paths.Select(path => folders.FirstOrDefault(folder => Key(folder.RootPath) == Key(path))).ToArray();
        var names = Paths.Zip(found, (path, folder) => folder?.Name ?? Path.GetFileName(path.Replace('\\', '/').TrimEnd('/'))).ToArray();
        var one = names.Length == 1 ? names[0] : null;
        if (Succeeded == false) return ("Couldn’t add " + (one ?? $"{Paths.Length} folders"), "", null, true);
        if (Succeeded == true)
        {
            var troubled = Array.FindIndex(found, folder => folder?.NeedsAttention == true);
            if (troubled >= 0) return ($"{names[troubled]} needs attention", "", null, true);
            var files = found.Sum(folder => folder?.FileCount ?? 0);
            return (one != null ? $"{one} is ready" : $"{Paths.Length} folders are ready", files == 1 ? "1 file" : $"{files:N0} files", null, false);
        }
        var title = one != null ? $"Adding {one}" : $"Adding {Paths.Length} folders";
        return found.Select(folder => folder?.Progress).FirstOrDefault(progress => progress != null) is { } first
            ? (title, first.Activity, found.Sum(folder => folder == null ? 0 : folder.Progress?.Percent ?? 100) / Math.Max(1, Paths.Length), false) : (title, "Waiting to start", null, false);
    }
}

/// <summary>Words and order shared by everything that lists folders. Mirrors WorkspaceAPI.</summary>
public static class WorkspaceText
{
    private const int Named = 5;
    public static readonly object Actor = new { id = "human:desktop", displayName = "Desktop", actorType = "HUMAN_SELF" };

    /// <summary>Two folders of one name are told apart by their paths.</summary>
    public static string[] DistinctNames(IReadOnlyList<(string Name, string Path)> folders) => folders.Select(folder => folders.Count(other => other.Name == folder.Name) > 1 ? folder.Path : folder.Name).ToArray();

    /// <summary>Switched-on first. While the list is being read its rows hold their places, so none moves from under the pointer.</summary>
    public static T[] Listed<T>(IReadOnlyList<T> items, Func<T, bool> isOn, Func<T, string> id, IReadOnlyList<string>? holding)
    {
        T[] sorted = [.. items.Where(isOn), .. items.Where(item => !isOn(item))];
        if (holding == null) return sorted;
        var places = holding.Select((held, index) => (held, index)).ToDictionary(pair => pair.held, pair => pair.index);
        return [.. sorted.Where(item => places.ContainsKey(id(item))).OrderBy(item => places[id(item)]), .. sorted.Where(item => !places.ContainsKey(id(item)))];
    }

    public static string RemovalCommand(int count) => count switch { 0 => "Remove Selected Directories", 1 => "Remove 1 Directory…", _ => $"Remove {count} Directories…" };

    public static (string Message, string Details) RemovalQuestion(IReadOnlyList<string> names)
    {
        if (names.Count == 1) return ($"Remove “{names[0]}” from Lasso?", "Lasso will stop indexing this directory and will no longer suggest its contents. The folder and its files will remain on your PC, and you can add it again at any time.");
        var hidden = names.Count - Math.Min(Named, names.Count);
        var list = hidden > 0 ? $"{string.Join(", ", names.Take(Named))} and {hidden} more" : $"{string.Join(", ", names.SkipLast(1))} and {names[^1]}";
        return ($"Remove {names.Count} directories from Lasso?", $"{list} will no longer be indexed or suggested. The folders and their files will remain on your PC, and you can add them again at any time.");
    }

    private static string Files(int count) => count == 1 ? "1 file" : $"{count} files";
    public static string? CloudNote(int count) => count > 0 ? $"{Files(count)} {(count == 1 ? "is" : "are")} only in the cloud, not on this PC, so Lasso has not read {(count == 1 ? "it" : "them")}." : null;
    public static string CloudAction(int count) => $"Download {(count == 1 ? "1 File" : $"{count} Files")} to This PC";

    public static string Ago(DateTime then, DateTime now)
    {
        var gone = now - then;
        if (gone.TotalSeconds < 60) return "just now";
        static string Say(double value, string unit) { var whole = (int)value; return $"{whole} {unit}{(whole == 1 ? "" : "s")} ago"; }
        return gone.TotalMinutes < 60 ? Say(gone.TotalMinutes, "minute") : gone.TotalHours < 24 ? Say(gone.TotalHours, "hour") : gone.TotalDays < 7 ? Say(gone.TotalDays, "day") : gone.TotalDays < 31 ? Say(gone.TotalDays / 7, "week") : gone.TotalDays < 365 ? Say(gone.TotalDays / 30.4, "month") : Say(gone.TotalDays / 365, "year");
    }

    public static string? DriveNotice(IReadOnlyList<string> added, IReadOnlyList<string> removed)
    {
        if (added.Count > 0 && removed.Count > 0) return "External drives changed. Choose what to index or whether to keep disconnected indexes.";
        if (added.Count > 0) return $"{(added.Count == 1 ? added[0] : $"{added.Count} external drives")} connected. Open Lasso to index a drive or choose folders.";
        return removed.Count > 0 ? $"{(removed.Count == 1 ? removed[0] : $"{removed.Count} external drives")} disconnected. Open Lasso to keep or remove any saved indexes." : null;
    }
}
