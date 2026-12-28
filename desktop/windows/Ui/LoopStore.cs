using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Threading;
using Lasso.Windows.Assist;
using Lasso.Windows.Core;

namespace Lasso.Windows.Ui;

internal sealed record LoopShareTarget(string ProjectId, string ObjectId, string? VersionId, string Label, string Path, JsonElement KeyLines);

/// <summary>
/// The Loop's copy of the library, read again every 20 seconds while its window is open, and what the
/// person is looking at. Mirrors LoopStore. Everything here runs on the window's thread.
/// </summary>
internal sealed class LoopStore : IDisposable
{
    internal const string Changes = "changes", Sources = "sources", Links = "links", Review = "review", Network = "network", Reviews = "reviews", DirectoryPrefix = "directory:";
    internal static readonly string[] Sections = [Sources, Changes, Reviews, Links, Review, Network];
    private const int CachedModels = 24, CachedBooks = 8, CachedChanges = 64, MoreItems = 200;

    internal LassoApi Api { get; }
    internal LoopReviews Inbox { get; }
    private readonly CancellationTokenSource closing = new();
    private readonly Dispatcher dispatcher = Dispatcher.CurrentDispatcher;
    private readonly DispatcherTimer timer = new() { Interval = TimeSpan.FromSeconds(20) };
    private readonly Dictionary<string, string?> files = [];
    private readonly Dictionary<string, ModelPreview> models = [];
    private readonly Dictionary<string, JsonElement> books = [];
    private readonly Dictionary<string, LoopChange> changes = [];
    private readonly Dictionary<string, LoopTree> trees = [];
    private readonly Stack<(string Name, Action Undo)> undo = new(), redo = new();
    private LoopTrail<string> trail = new();
    private LoopTrail<string?> networkTrail = new();
    private string? tag;
    private bool reading, again;
    private DateTimeOffset reviewsRead;

    internal LoopOverview Overview { get; private set; } = LoopOverview.Empty;
    internal LoopActivity Activity { get; private set; }
    internal HashSet<string> Flagged { get; private set; } = [];
    internal List<LoopReviewItem> MoreReview { get; } = [];
    internal bool LoadingMore { get; private set; }
    internal bool HasLoaded { get; private set; }
    internal string? Problem { get; private set; }

    internal string Section { get; private set; }
    internal string? DirectoryId => Section.StartsWith(DirectoryPrefix, StringComparison.Ordinal) ? Section[DirectoryPrefix.Length..] : null;
    internal bool ShowsSources => Section == Sources || DirectoryId != null;
    internal string? Selected { get; private set; }
    /// <summary>The problem in Needs Review that the drawer is explaining, and which of its links.</summary>
    internal LoopReviewItem? Focus { get; private set; }
    internal string? FocusLink { get; set; }
    internal string? ChangesBy { get; set; }
    /// <summary>A change to unfold when Recent Changes opens.</summary>
    internal string? ChangeFocus { get; set; }
    internal bool ReceivedLinks { get; set; }
    internal string? NetworkDirectory { get; private set; }
    /// <summary>What the pages without a search bar of their own are filtered by, typed in the sidebar.</summary>
    internal string SearchText { get; private set; } = "";
    internal List<string> Chips { get; set; } = [];

    /// <summary>The library, the section or a setting of the page changed.</summary>
    internal event Action? Changed;
    /// <summary>Another file was chosen, which only the drawer and the marked row follow.</summary>
    internal event Action? SelectionChanged;
    internal event Action<string>? Failed;
    internal event Action? SearchAsked;
    internal event Action<LoopSource>? ShareAsked;

    internal LoopStore(LassoApi api)
    {
        Api = api;
        Inbox = new(api, this);
        Activity = new(Overview, Faces.Me);
        var saved = HostSettings.Current.LoopSection;
        Section = Sections.Contains(saved) || saved.StartsWith(DirectoryPrefix, StringComparison.Ordinal) ? saved : Sources;
        timer.Tick += (_, _) => Reload();
        HostSettings.Changed += SettingsChanged;
    }

    private void SettingsChanged() => dispatcher.BeginInvoke(() => { if (!closing.IsCancellationRequested) Notify(); });
    internal void Notify() => Changed?.Invoke();
    internal void Fail(string message) => Failed?.Invoke(message);
    internal void AskSearch() => SearchAsked?.Invoke();
    internal void AskShare(LoopSource source) => ShareAsked?.Invoke(source);

    public void Dispose()
    {
        HostSettings.Changed -= SettingsChanged;
        Stop();
        closing.Cancel();
    }

    // MARK: Reading the library

    internal void Start() { Reload(); timer.Start(); }
    internal void Stop() => timer.Stop();

    internal async void Reload()
    {
        if (reading) { again = true; return; }
        reading = true;
        try
        {
            do
            {
                again = false;
                await Read();
            } while (again && !closing.IsCancellationRequested);
        }
        finally { reading = false; }
    }

    private async Task Read()
    {
        try
        {
            var answer = await Api.GetTaggedAsync("api/loop", HasLoaded ? tag : null, closing.Token);
            var next = answer is { } fresh ? await Task.Run(() => LoopOverview.Read(fresh.Json), closing.Token) : null;
            if (closing.IsCancellationRequested) return;
            var recovered = Problem != null;
            Problem = null;
            var now = DateTimeOffset.Now;
            if (next == null)
            {
                if (now - reviewsRead >= TimeSpan.FromSeconds(60)) { reviewsRead = now; Inbox.Refresh(); }
                if (recovered) Notify();
                return;
            }
            var first = !HasLoaded;
            if (first || next.History.FirstOrDefault()?.Id != Overview.History.FirstOrDefault()?.Id || now - reviewsRead >= TimeSpan.FromSeconds(60)) { reviewsRead = now; Inbox.Refresh(); }
            HasLoaded = true;
            tag = answer!.Value.Tag;
            Take(next);
        }
        catch (OperationCanceledException) when (closing.IsCancellationRequested) { }
        catch (Exception error) when (LassoApi.IsExpected(error))
        {
            HostPaths.Log("The Loop could not read the library: " + error.Message);
            var message = "The library couldn’t be loaded." + (error is ApiException ? " " + error.Message : "");
            if (message == Problem) return;
            Problem = message;
            Notify();
        }
    }

    private void Take(LoopOverview next)
    {
        Overview = next;
        Activity = new(next, Faces.Me);
        Flagged = next.Review.Select(item => item.FileId).OfType<string>().ToHashSet();
        MoreReview.Clear();
        files.Clear();
        trees.Clear();
        var chosen = Selected;
        if (Overview.Source(Selected) == null) Selected = null;
        if (Focus != null) Focus = ReviewItems.FirstOrDefault(item => item.Id == Focus.Id);
        if (DirectoryId is { } id && Overview.Directory(id) == null) Section = Sources;
        if (NetworkDirectory != null && Overview.Directory(NetworkDirectory) == null) NetworkDirectory = null;
        Notify();
        if (chosen != Selected) SelectionChanged?.Invoke();
    }

    // MARK: Where the person is

    internal bool CanGoBack => trail.CanGoBack;
    internal bool CanGoForward => trail.CanGoForward;
    internal void Back() => Travel(trail.Back(Section));
    internal void Forward() => Travel(trail.Forward(Section));

    private void Travel(string section)
    {
        Section = section.StartsWith(DirectoryPrefix, StringComparison.Ordinal) && Overview.Directory(section[DirectoryPrefix.Length..]) == null ? Sources : section;
        Arrived();
    }

    internal void Go(string section)
    {
        if (section == Section) { if (Selected != null) Select(null); return; }
        trail.Leave(Section, section);
        Section = section;
        Arrived();
    }

    private void Arrived()
    {
        HostSettings.Current.LoopSection = Section;
        HostSettings.Current.Save();
        (Selected, Focus, FocusLink) = (null, null, null);
        if (Section != Changes) ChangesBy = null;
        Notify();
        SelectionChanged?.Invoke();
    }

    internal void Select(string? id)
    {
        if (id == Selected && Focus == null) return;
        Selected = id;
        if (Focus?.FileId != id) (Focus, FocusLink) = (null, null);
        SelectionChanged?.Invoke();
        if (Overview.Source(id) is { } source) _ = Visit(source);
    }

    internal void CloseFile() { (Selected, Focus, FocusLink) = (null, null, null); SelectionChanged?.Invoke(); }
    internal void FocusOn(string link) { FocusLink = link; SelectionChanged?.Invoke(); }
    internal LoopCitation? Cited => Focus?.Links.FirstOrDefault(link => link.Id == FocusLink);

    internal void ShowProblem(LoopReviewItem item)
    {
        var moved = item.FileId != Selected;
        (Selected, Focus, FocusLink) = (item.FileId, item, item.Links.FirstOrDefault()?.Id);
        SelectionChanged?.Invoke();
        if (moved && Overview.Source(item.FileId) is { } source) _ = Visit(source);
    }

    /// <summary>A file picked in the sidebar: shown where the person is when that page lists it.</summary>
    internal void ShowFromOutline(string id)
    {
        if (Overview.Source(id) is not { } source) return;
        if (Section is not (Sources or Network) && DirectoryId != source.DirectoryId) Go(DirectoryPrefix + source.DirectoryId);
        Select(id);
    }

    internal void Open(LoopNotice notice)
    {
        if (notice.InboxId is { } review) { Go(Reviews); Inbox.Choose(review); return; }
        if (notice.Item is not { } item) return;
        Go(Review);
        ShowProblem(item);
    }

    internal void RequestReview(LoopSource source) { Go(Reviews); Inbox.Compose(source.DirectoryId, source.Path); }

    internal void SearchFor(string text) { if (text == SearchText) return; SearchText = text; trees.Clear(); Notify(); }

    internal bool CanGoBackInNetwork => networkTrail.CanGoBack || NetworkDirectory != null;
    internal void ShowNetwork(string? directory) { networkTrail.Leave(NetworkDirectory, directory); NetworkDirectory = directory; Notify(); }
    internal void NetworkBack()
    {
        var to = networkTrail.CanGoBack ? networkTrail.Back(NetworkDirectory) : null;
        while (to != null && Overview.Directory(to) == null) to = networkTrail.CanGoBack ? networkTrail.Back(to) : null;
        NetworkDirectory = to;
        Notify();
    }

    // MARK: Lists

    internal IEnumerable<LoopSource> FilesIn(string? directory) => directory == null ? Overview.Sources : Overview.Sources.Where(source => source.DirectoryId == directory);

    /// <summary>The files a page lists: its directory's, of the chosen kind, that match every chip.</summary>
    internal List<LoopSource> Listed(LoopUse use)
    {
        var kind = HostSettings.Current.LoopKind;
        return LoopOrder.LastEdited.Sorted(FilesIn(DirectoryId).Where(source => (kind == null || source.Kind == kind) && use.Keeps(source) && LoopLists.Matches(source, Overview.DirectoryName(source.DirectoryId), Chips)));
    }

    internal List<LoopDirectory> Folders(bool apps) => LoopLists.Pinned(HostSettings.Current.LoopDirectoryOrder.Sorted(Overview.Directories.Where(directory => directory.IsApp == apps)), HostSettings.Current.LoopPinned);

    internal LoopTree Tree(string directory)
    {
        if (trees.TryGetValue(directory, out var tree)) return tree;
        var query = SearchText.Trim();
        return trees[directory] = new(LoopOrder.LastEdited.Sorted(FilesIn(directory).Where(source => query.Length == 0 || source.Path.Contains(query, StringComparison.CurrentCultureIgnoreCase))));
    }

    internal static string FolderKey(string directory, string folder = "") => directory + "\n" + folder;
    internal bool IsOpen(string key) => HostSettings.Current.LoopOpenFolders.Contains(key) || SearchText.Trim().Length > 0 && DirectoryId is { } id && key.StartsWith(id + "\n", StringComparison.Ordinal);
    internal void Toggle(string key)
    {
        var open = HostSettings.Current.LoopOpenFolders;
        if (!open.Remove(key)) open.Add(key);
        HostSettings.Current.Save();
        Notify();
    }

    // MARK: Pins and colours, which can be undone

    internal bool IsPinned(string id) => HostSettings.Current.LoopPinned.Contains(id);

    internal void TogglePin(string id)
    {
        var pinned = IsPinned(id);
        void Set(bool on) => HostSettings.Current.Update(settings => { settings.LoopPinned.Remove(id); if (on) settings.LoopPinned.Add(id); });
        Do((pinned ? "Unpin " : "Pin ") + Overview.DirectoryName(id), () => Set(!pinned), () => Set(pinned));
    }

    internal void SetColor(string id, FolderColor? color)
    {
        var previous = HostSettings.Current.FolderColors.GetValueOrDefault(id);
        if (color?.Hex == previous) return;
        void Set(string? hex) => HostSettings.Current.Update(settings => { if (hex == null) settings.FolderColors.Remove(id); else settings.FolderColors[id] = hex; });
        Do("Colour Change", () => Set(color?.Hex), () => Set(previous));
    }

    private void Do(string name, Action act, Action back)
    {
        redo.Clear();
        void Run() { act(); undo.Push((name, () => { back(); redo.Push((name, Run)); })); }
        Run();
    }

    internal bool Undo() { if (!undo.TryPop(out var last)) return false; last.Undo(); return true; }
    internal bool Redo() { if (!redo.TryPop(out var last)) return false; last.Undo(); return true; }

    // MARK: Needs Review

    internal IEnumerable<LoopReviewItem> ReviewItems => Overview.Review.Concat(MoreReview);
    internal int ReviewCount => Math.Max(Overview.ReviewTotal, Overview.Review.Count);
    internal bool HasMoreReview => Overview.Review.Count + MoreReview.Count < ReviewCount;

    internal async void LoadMoreReview()
    {
        if (LoadingMore || !HasMoreReview) return;
        LoadingMore = true;
        Notify();
        try
        {
            var page = await Api.GetAsync($"api/loop/review?offset={Overview.Review.Count + MoreReview.Count}&limit={MoreItems}", closing.Token);
            var known = ReviewItems.Select(item => item.Id).ToHashSet();
            MoreReview.AddRange(page.Items("items").Select(LoopReviewItem.Read).OfType<LoopReviewItem>().Where(item => known.Add(item.Id)));
        }
        catch (Exception error) when (LassoApi.IsExpected(error)) { }
        LoadingMore = false;
        if (!closing.IsCancellationRequested) Notify();
    }

    internal void Dismiss(IReadOnlyCollection<string> ids)
    {
        if (ids.Count == 0) return;
        if (Focus != null && ids.Contains(Focus.Id)) (Focus, FocusLink) = (null, null);
        Post("api/loop/notifications/dismiss", new { itemIds = ids }, "The notification couldn’t be dismissed.");
    }

    internal async void RestoreDismissed()
    {
        try { await Api.SendAsync(System.Net.Http.HttpMethod.Delete, "api/loop/notifications/dismiss", new { all = true }, token: closing.Token); }
        catch (Exception error) when (LassoApi.IsExpected(error)) { Say("Dismissed items couldn’t be restored.", error); }
        Reload();
    }

    internal string? DocumentOf(LoopCitation link)
    {
        if (Overview.Source(link.DocumentFileId) is { } source && FileOf(source) is { } file) return file;
        if (Overview.Directory(link.DocumentDirectoryId) is not { Offline: false } directory || link.DocumentPath is not { } path) return null;
        var root = Path.GetFullPath(directory.RootPath);
        var place = Path.GetFullPath(Path.Combine(root, path.Replace('/', Path.DirectorySeparatorChar)));
        return place.StartsWith(root.TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase) && File.Exists(place) ? place : null;
    }

    internal void OpenDocument(LoopCitation link)
    {
        if (DocumentOf(link) is not { } file) { Fail($"{link.DocumentName} isn’t on this PC right now."); return; }
        SourceOpener.Open(file, string.IsNullOrEmpty(link.Text) ? null : new OpenTarget(null, null, null, null, null) { Text = link.Text });
    }

    internal void RetryDirectory(string id) => Post($"api/workspace/directories/{LassoApi.Escape(id)}/fix", new { actor = Actor }, "The directory couldn’t be tried again.");

    /// <summary>Turns a link off. One already stopped, as by a second click, is not a problem.</summary>
    internal async void StopSharing(LoopLink link)
    {
        try
        {
            if (link.Kind == "DEPENDENCY") await Api.SendAsync(System.Net.Http.HttpMethod.Delete, $"api/dependency-shares/{LassoApi.Escape(link.Token)}", token: closing.Token);
            else await Api.PostAsync($"api/object-shares/{LassoApi.Escape(link.Token)}/revoke", token: closing.Token);
        }
        catch (ApiException error) when (error.Status == 404) { }
        catch (Exception error) when (LassoApi.IsExpected(error)) { Say("The link couldn’t be stopped.", error); }
        Reload();
    }

    internal void KeepLinked(LoopCitation link) => Post($"api/dependencies/{LassoApi.Escape(link.Id)}/revise", new { action = "KEEP_HISTORICAL", actor = Actor }, "The link couldn’t be kept.");
    internal void RemoveLink(LoopCitation link) => Post($"api/dependencies/{LassoApi.Escape(link.Id)}/revise", new { action = "REMOVE", actor = Actor }, "The link couldn’t be removed.");
    internal static object Actor => new { id = ReviewActor.MeId, displayName = "Desktop", actorType = "HUMAN_SELF" };

    /// <summary>Asks the server to do something, says so when it couldn't, and reads the library again.</summary>
    internal async void Post(string path, object body, string failure)
    {
        try { await Api.PostAsync(path, body, closing.Token); }
        catch (Exception error) when (LassoApi.IsExpected(error)) { Say(failure, error); }
        if (!closing.IsCancellationRequested) Reload();
    }

    internal void Say(string failure, Exception error) { if (!closing.IsCancellationRequested) Fail(error is ApiException ? $"{failure} {error.Message}" : failure); }

    // MARK: Files

    /// <summary>The file where it stands, or null while its drive is away.</summary>
    internal string? FileOf(LoopSource source)
    {
        var key = source.DirectoryId + "\n" + source.Path;
        if (files.TryGetValue(key, out var known)) return known;
        string? found = null;
        if (Overview.Directory(source.DirectoryId) is { Offline: false, RootPath.Length: > 0 } directory)
        {
            var root = Path.GetFullPath(directory.RootPath);
            var file = Path.GetFullPath(Path.Combine(root, source.Path.Replace('/', Path.DirectorySeparatorChar)));
            if (file.StartsWith(root.TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase) && File.Exists(file)) found = file;
        }
        return files[key] = found;
    }

    /// <summary>The file, or Lasso's own copy of it kept apart from the original.</summary>
    internal async Task<string> Resolve(LoopSource source, CancellationToken token)
    {
        if (FileOf(source) is { } file) return file;
        if (source.ContentHash is not { Length: > 0 } hash || !hash.All(char.IsAsciiLetterOrDigit)) throw new ApiException(404, "This file isn’t on this PC, and Lasso has no copy of it.");
        var name = string.Concat(source.Name.Select(letter => Path.GetInvalidFileNameChars().Contains(letter) ? '_' : letter));
        var folder = Path.Combine(HostPaths.Root, "Loop", hash);
        var copy = Path.Combine(folder, name);
        if (File.Exists(copy)) return copy;
        var bytes = await Api.BytesAsync($"api/loop/file?{Query(source)}", token);
        Directory.CreateDirectory(folder);
        var part = copy + ".part";
        await File.WriteAllBytesAsync(part, bytes, token);
        File.Move(part, copy, true);
        return copy;
    }

    internal static string Query(LoopSource source) => $"directory={LassoApi.Escape(source.DirectoryId)}&path={LassoApi.Escape(source.Path)}";

    internal async Task<LoopShareTarget> ShareTarget(LoopSource source, CancellationToken token)
    {
        var target = (await Api.GetAsync($"api/loop/share-target?{Query(source)}", token)).Get("target");
        return target.Str("projectId") is { } project && target.Str("objectId") is { } id ? new(project, id, target.Str("versionId"), target.Str("label") ?? source.Name, source.Path, target.Get("keyLines"))
            : throw new ApiException(404, "Lasso can’t find this file in its library.");
    }

    internal async Task<JsonElement> Preview(LoopSource source, string? element, CancellationToken token)
    {
        if (Overview.Directory(source.DirectoryId)?.SnapshotId is not { } snapshot) return default;
        return (await Api.GetAsync($"api/snapshots/{LassoApi.Escape(snapshot)}/preview?path={LassoApi.Escape(source.Path)}" + (element == null ? "" : $"&elementId={LassoApi.Escape(element)}"), token, 120)).Get("preview");
    }

    internal async Task<ModelPreview?> Model(LoopSource source, string? element, CancellationToken token)
    {
        var key = source.ContentHash + "#" + element;
        if (models.TryGetValue(key, out var known)) return known;
        var preview = await Preview(source, element, token);
        var model = await Task.Run(() => ModelPreview.Parse(preview), token);
        if (model == null) return null;
        if (models.Count >= CachedModels) models.Clear();
        return models[key] = model;
    }

    internal async Task<JsonElement> Book(LoopSource source, string? version, CancellationToken token)
    {
        var key = $"{source.DirectoryId}\n{source.Path}\n{source.ContentHash}";
        if (version == null && books.TryGetValue(key, out var known)) return known;
        var book = await Api.GetAsync($"api/loop/sheet?{Query(source)}" + (version == null ? "" : $"&version={LassoApi.Escape(version)}"), token);
        if (version != null) return book;
        if (books.Count >= CachedBooks) books.Clear();
        return books[key] = book;
    }

    internal LoopChange? KnownChange(string id) => changes.GetValueOrDefault(id);
    internal async Task<LoopChange> Change(string id, CancellationToken token)
    {
        if (changes.TryGetValue(id, out var known)) return known;
        var change = LoopChange.Read(await Api.GetAsync($"api/loop/change?id={LassoApi.Escape(id)}", token));
        if (changes.Count >= CachedChanges) changes.Clear();
        return changes[id] = change;
    }

    private async Task Visit(LoopSource source)
    {
        try { await Api.PostAsync("api/loop/visits", new { directoryId = source.DirectoryId, path = source.Path }, closing.Token); }
        catch (Exception error) when (LassoApi.IsExpected(error)) { HostPaths.Log("The Loop could not record a visit: " + error.Message); }
    }

    /// <summary>Opens a file in the app that edits it.</summary>
    internal void Edit(LoopSource source)
    {
        if (FileOf(source) is { } file && !SourceOpener.Open(file, null)) Fail(LoopFiles.NoEditor(source.Extension));
    }

    internal void Reveal(LoopSource source)
    {
        if (FileOf(source) is { } file) SourceOpener.Reveal(file);
        else Fail("This file isn’t on this PC right now. Connect the drive it is on and try again.");
    }
}

/// <summary>The reviews waiting on people, and the one that is open. Mirrors LoopReviewModel's lists.</summary>
internal sealed class LoopReviews(LassoApi api, LoopStore store)
{
    private string? tag;
    private bool reading;
    internal List<InboxItem> Items { get; private set; } = [];
    internal bool HasLoaded { get; private set; }
    internal string? Problem { get; private set; }
    internal string? Chosen { get; private set; }
    /// <summary>A review being written: the directory it starts in and a file already ticked.</summary>
    internal (string? Directory, string? Path)? Draft { get; private set; }
    internal event Action? Changed;

    internal int Waiting => Items.Count(item => item.IsWaiting);
    internal IEnumerable<InboxItem> In(string directory) => Items.Where(item => item.IsWaiting && item.DirectoryId == directory);

    internal void Choose(string? id) { if (id == Chosen) return; Chosen = id; Changed?.Invoke(); }
    internal void Compose(string? directory, string? path) { Draft = (directory, path); Changed?.Invoke(); }
    internal void Composed() { Draft = null; Changed?.Invoke(); }

    internal async void Refresh()
    {
        if (reading) return;
        reading = true;
        try
        {
            if (await api.GetTaggedAsync("api/reviews", HasLoaded ? tag : null) is { } answer)
            {
                (Items, tag) = (Inbox.Read(answer.Json), answer.Tag);
                (HasLoaded, Problem) = (true, null);
                store.Notify();
                Changed?.Invoke();
            }
            else if (Problem != null) { Problem = null; Changed?.Invoke(); }
        }
        catch (Exception error) when (LassoApi.IsExpected(error))
        {
            Problem = "The reviews couldn’t be loaded." + (error is ApiException ? " " + error.Message : "");
            Changed?.Invoke();
        }
        finally { reading = false; }
    }
}
