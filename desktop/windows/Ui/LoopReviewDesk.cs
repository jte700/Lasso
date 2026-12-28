using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using System.Windows.Threading;
using Lasso.Windows.Assist;
using Lasso.Windows.Core;

namespace Lasso.Windows.Ui;

/// <summary>The open review and what is being done with it. Mirrors LoopReviewModel and its inbox actions.</summary>
internal sealed class LoopReviewDesk
{
    /// <summary>A whole file is asked of an AI: it may take minutes.</summary>
    private const int Patience = 300;
    private static readonly TimeSpan MoveOn = TimeSpan.FromSeconds(0.35), ToastLasts = TimeSpan.FromSeconds(7), ProblemLasts = TimeSpan.FromSeconds(6);
    internal sealed record Notice(string Words, Action? Undo);
    internal sealed record SnoozeMenu(string[] Ids, bool FromPicked, List<Inbox.Snooze> Choices, bool OffersUndo) { internal int Lit { get; init; } internal int Rows => Choices.Count + (OffersUndo ? 1 : 0); }

    private readonly LoopStore store;
    private readonly LoopReviews reviews;
    private string? loaded, reopen, anchor;
    private IReadOnlyList<InboxItem>? taken;

    internal InboxTab Tab { get; private set; }
    internal InboxSort Sort { get; private set; }
    internal string Search { get; private set; } = "";
    internal HashSet<string> Picked { get; } = [];
    internal Review? Review { get; private set; }
    internal Dictionary<string, ReviewFileView> Files { get; } = [];
    internal string? ChosenFile { get; private set; }
    internal HashSet<string> Asking { get; } = [];
    internal bool Approving { get; private set; }
    internal bool Reverting { get; private set; }
    internal (string Path, string Snapshot)? Reverted { get; private set; }
    internal string? Problem { get; private set; }
    internal string? Flashed { get; private set; }
    internal Notice? Toast { get; private set; }
    internal SnoozeMenu? Snoozing { get; private set; }

    /// <summary>The list or what is around it changed.</summary>
    internal event Action? Changed;
    /// <summary>The user pressed C: write a comment on the open file.</summary>
    internal event Action? ComposeAsked, ApproveAsked, SearchAsked;

    internal LoopReviewDesk(LoopStore store)
    {
        (this.store, reviews) = (store, store.Inbox);
        reviews.Changed += Sync;
    }

    internal List<InboxItem> List => Inbox.List(reviews.Items, Tab, Sort, Search, reviews.Chosen);
    internal IReadOnlyList<InboxItem> All => reviews.Items;
    internal bool HasLoaded => reviews.HasLoaded;
    internal string? ListProblem => reviews.Problem;
    internal InboxItem? Item => reviews.Items.FirstOrDefault(item => item.Id == reviews.Chosen);
    internal List<ReviewFile> Ordered => Review == null ? [] : Core.Review.Ordered(Review.Files);
    internal ReviewFile? File => Ordered.FirstOrDefault(file => file.Path == ChosenFile);
    private void Tell() => Changed?.Invoke();

    // MARK: The list

    /// <summary>Follows the server's list and the review chosen elsewhere, such as from a notification.</summary>
    internal void Sync()
    {
        Picked.IntersectWith(reviews.Items.Select(item => item.Id));
        if (reopen is { } back && reviews.Items.FirstOrDefault(item => item.Id == back)?.Tab == Tab) { reopen = null; reviews.Choose(back); }
        if (Item is { } item)
        {
            // Opened from elsewhere, it may be in another tab or hidden by the search.
            if (loaded != item.Id && item.Tab is { } tab) { if (tab != Tab) { Tab = tab; Picked.Clear(); } if (List.All(each => each.Id != item.Id)) Search = ""; }
        }
        else if (List.FirstOrDefault() is { } first) { reviews.Choose(first.Id); return; }
        var id = Item?.Id;
        if (id != loaded) { loaded = id; Review = null; Files.Clear(); (ChosenFile, Reverted, Snoozing) = (null, null, null); taken = null; }
        if (id != null && !ReferenceEquals(taken, reviews.Items)) { taken = reviews.Items; _ = Load(); }
        Tell();
    }

    internal void Open(string? id) { if (id != null) reviews.Choose(id); }
    internal void SetTab(InboxTab tab)
    {
        if (tab == Tab) return;
        (Tab, Snoozing, reopen) = (tab, null, null);
        Picked.Clear();
        var list = List;
        if (list.All(item => item.Id != reviews.Chosen)) reviews.Choose(list.FirstOrDefault()?.Id);
        Tell();
    }
    internal void SetSort(InboxSort sort) { Sort = sort; Tell(); }
    internal void SetSearch(string words)
    {
        if (words == Search) return;
        Search = words;
        var list = List;
        if (list.Count > 0 && list.All(item => item.Id != reviews.Chosen)) reviews.Choose(list[0].Id);
        Tell();
    }

    internal void Step(int by, bool extending)
    {
        if (Inbox.Step(List, reviews.Chosen, by) is not { } next) return;
        if (extending) { if (anchor == null || Picked.Count == 0) anchor = reviews.Chosen; Picked.UnionWith(Inbox.Range(List, anchor, next)); }
        if (next != reviews.Chosen) reviews.Choose(next); else Tell();
    }
    internal void Pick(string id) { if (!Picked.Remove(id)) Picked.Add(id); anchor = id; Tell(); }
    internal void Click(string id, bool control, bool shift)
    {
        if (control) { Pick(id); return; }
        if (!shift) { reviews.Choose(id); return; }
        anchor ??= reviews.Chosen;
        Picked.UnionWith(Inbox.Range(List, anchor, id));
        Tell();
    }
    internal void PickAll() { var all = List.Select(item => item.Id).ToHashSet(); if (Picked.SetEquals(all)) Picked.Clear(); else { Picked.Clear(); Picked.UnionWith(all); } Tell(); }
    internal void Unpick() { Picked.Clear(); anchor = null; Tell(); }
    internal string[] Acted => Picked.Count > 0 ? List.Select(item => item.Id).Where(Picked.Contains).ToArray() : reviews.Chosen is { } id ? [id] : [];

    // MARK: The open review

    private async Task Load()
    {
        if (Item is not { } item) return;
        try
        {
            var answer = await store.Api.GetAsync(item.RequestId is { } request ? $"api/reviews/requests/{LassoApi.Escape(request)}" : $"api/reviews/{LassoApi.Escape(item.DirectoryId)}");
            if (loaded == item.Id && Core.Review.Read(answer) is { } review) Take(review);
        }
        catch (Exception error) when (LassoApi.IsExpected(error)) { if (loaded == item.Id && Review == null) Trouble(error is ApiException ? error.Message : "This review couldn’t be opened."); }
    }

    private void Take(Review review)
    {
        Review = review;
        if (ChosenFile == null || review.Files.All(file => file.Path != ChosenFile)) ChosenFile = Ordered.FirstOrDefault()?.Path;
        Tell();
        _ = LoadFile();
    }

    private async Task LoadFile()
    {
        if (Review is not { } review || ChosenFile is not { } path) return;
        try
        {
            var answer = await store.Api.GetAsync($"api/reviews/{LassoApi.Escape(review.DirectoryId)}/file?path={LassoApi.Escape(path)}");
            if (Review?.DirectoryId != review.DirectoryId || ReviewFileView.Read(answer) is not { } view) return;
            var same = Files.ContainsKey(path) && read.GetValueOrDefault(path) == answer.GetRawText();
            (Files[path], read[path]) = (view, answer.GetRawText());
            if (!same) Tell();
        }
        catch (Exception error) when (LassoApi.IsExpected(error)) { if (ChosenFile == path && !Files.ContainsKey(path)) Trouble(error is ApiException ? error.Message : "This file couldn’t be opened."); }
    }
    private readonly Dictionary<string, string> read = [];

    internal void Show(string? path) { if (path == null || path == ChosenFile) return; ChosenFile = path; Tell(); _ = LoadFile(); }
    internal void StepFile(int by) => Show(Core.Review.Step(Ordered, ChosenFile, by));
    internal void NextUnviewed() => Show(Core.Review.NextUnviewed(Ordered, ChosenFile));

    internal async void SetViewed(ReviewFile file, bool viewed)
    {
        if (Review is not { } review) return;
        _ = Post($"api/reviews/{LassoApi.Escape(review.DirectoryId)}/viewed", new() { ["path"] = file.Path, ["viewed"] = viewed });
        if (!viewed || Core.Review.NextUnviewed(Ordered, file.Path) is not { } next) return;
        await Task.Delay(MoveOn);
        if (ChosenFile == file.Path) Show(next);
    }
    internal void ToggleViewed() { if (File is { Change: not "removed" } file) SetViewed(file, !file.Viewed); }

    // MARK: Comments and what the AI is asked

    internal Task<bool> Comment(ReviewPlace place, string words, (string? Before, string After)? suggestion)
    {
        var body = new Dictionary<string, object?> { ["path"] = place.Path, ["anchor"] = place.Anchor(), ["body"] = words };
        if (suggestion is { } change) body["suggestion"] = new { before = change.Before, after = change.After };
        return Review == null ? Task.FromResult(false) : Post($"api/reviews/{LassoApi.Escape(Review.DirectoryId)}/threads", body);
    }

    /// <summary>Sends what a comment box holds: a comment, a suggested value, or a prompt when it starts with \.</summary>
    internal void Send(ReviewPlace place, string words, string? after)
    {
        if (ReviewWords.IsPrompt(words)) { Ask(place, words); return; }
        if (after == null) { _ = Comment(place, words, null); return; }
        if (place.Suggestion(after) is { } change) _ = Comment(place, words, change);
        else Trouble("Lasso couldn’t find the highlighted words in that passage. Highlight words inside one passage and try again.");
    }

    internal async void Ask(ReviewPlace place, string prompt)
    {
        if (Review is not { } review || !Asking.Add(place.Key)) return;
        Tell();
        var body = new Dictionary<string, object?> { ["path"] = place.Path, ["anchor"] = place.Anchor(), ["prompt"] = prompt };
        if (place.Thread != null) body["threadId"] = place.Thread;
        await Post($"api/reviews/{LassoApi.Escape(review.DirectoryId)}/ask", body, patience: Patience);
        Asking.Remove(place.Key);
        Tell();
    }

    internal static ReviewPlace PlaceOf(ReviewThread thread) => new(thread.Path, thread.AnchorKind, Line: thread.Line, Thread: thread.Id);
    internal void Reply(ReviewThread thread, string words)
    {
        if (ReviewWords.IsPrompt(words)) Ask(PlaceOf(thread), words);
        else _ = Post($"api/reviews/threads/{LassoApi.Escape(thread.Id)}/replies", new() { ["body"] = words });
    }
    internal void Resolve(ReviewThread thread, bool resolved) => _ = Post($"api/reviews/threads/{LassoApi.Escape(thread.Id)}/resolve", new() { ["resolved"] = resolved });

    internal async Task<bool> Apply(ReviewThread thread)
    {
        if (!await Post($"api/reviews/threads/{LassoApi.Escape(thread.Id)}/apply", [])) return false;
        Flashed = thread.Line is { } line ? FlashKey(thread.Path, line) : thread is { Row: { } row, Column: { } column } ? FlashKey(thread.Path, thread.Sheet, row, column) : null;
        if (Flashed is not { } lit) return true;
        Tell();
        After(TimeSpan.FromSeconds(1.3), () => { if (Flashed == lit) { Flashed = null; Tell(); } });
        return true;
    }
    internal static string FlashKey(string path, int line) => $"{path}|line|{line}";
    internal static string FlashKey(string path, string? sheet, int row, int column) => $"{path}|cell|{sheet}|{row}|{column}";

    // MARK: Taking edits back, and approving

    internal async void Revert(ReviewFile file)
    {
        if (Review is not { } review || Reverting) return;
        Reverting = true;
        Tell();
        await Post($"api/reviews/{LassoApi.Escape(review.DirectoryId)}/revert", new() { ["path"] = file.Path }, answer => { if (answer.Get("undo") is var undo && undo.Str("path") is { } path && undo.Str("snapshotId") is { } snapshot) Reverted = (path, snapshot); });
        Reverting = false;
        Tell();
    }
    internal async void UndoRevert()
    {
        if (Review is not { } review || Reverted is not { } last || Reverting) return;
        Reverting = true;
        if (await Post($"api/reviews/{LassoApi.Escape(review.DirectoryId)}/restore", new() { ["path"] = last.Path, ["snapshotId"] = last.Snapshot })) { Reverted = null; if (Review?.Files.Any(file => file.Path == last.Path) == true) Show(last.Path); }
        Reverting = false;
        Tell();
    }

    /// <summary>Approves from the keyboard or the button, asking first about files not viewed.</summary>
    internal void AskApprove()
    {
        if (Picked.Count > 0) { _ = Approve(Acted); return; }
        if (Review is not { ApprovalId: null } review || Ordered.Count == 0) return;
        if (review.Unviewed > 0) ApproveAsked?.Invoke(); else ApproveOpen();
    }
    internal async void ApproveOpen()
    {
        if (reviews.Chosen is not { } id || Approving) return;
        Approving = Inbox.Neighbour(List, id, [id]) == null;
        Reverted = null;
        Tell();
        await Approve([id]);
        Approving = false;
        Tell();
    }

    internal async Task Approve(string[] ids)
    {
        var items = ids.Select(id => reviews.Items.FirstOrDefault(item => item.Id == id)).OfType<InboxItem>().Where(item => item.State == "open").ToArray();
        if (items.Length == 0) return;
        Move(items);
        var undos = new List<Func<Task>>();
        await Task.WhenAll(items.Select(async item =>
        {
            if (item.RequestId is { } request)
            {
                if (await Post($"api/reviews/requests/{LassoApi.Escape(request)}/approve", [])) undos.Add(() => Post($"api/reviews/requests/{LassoApi.Escape(request)}/undo", []));
                return;
            }
            string? approval = null;
            await Post($"api/reviews/{LassoApi.Escape(item.DirectoryId)}/approve", [], answer => approval = Core.Review.Read(answer)?.ApprovalId);
            if (approval is { } given) undos.Add(() => Post($"api/reviews/{LassoApi.Escape(item.DirectoryId)}/undo", new() { ["approvalId"] = given }));
        }));
        if (undos.Count > 0) Say(Inbox.Done("Approved", items.Select(item => item.NoteTitle).ToArray()), () => { reopen = items[0].Id; foreach (var undo in undos) _ = undo(); });
    }

    /// <summary>Undoes the approval the open review shows.</summary>
    internal void UndoApproval()
    {
        if (Review is not { ApprovalId: { } approval } review) return;
        reopen = loaded;
        if (review.RequestId is { } request) _ = Post($"api/reviews/requests/{LassoApi.Escape(request)}/undo", []);
        else _ = Post($"api/reviews/{LassoApi.Escape(review.DirectoryId)}/undo", new() { ["approvalId"] = approval });
    }

    /// <summary>Opens what comes next once some reviews leave the list, as an inbox does.</summary>
    private void Move(InboxItem[] items)
    {
        var leaving = items.Select(item => item.Id).ToHashSet();
        var next = Inbox.Neighbour(List, reviews.Chosen, leaving);
        Picked.ExceptWith(leaving);
        if (next != null && next != reviews.Chosen) reviews.Choose(next); else Tell();
    }

    // MARK: Putting off

    internal void AskSnooze(bool picked)
    {
        if (Snoozing != null) { Snoozing = null; Tell(); return; }
        var items = (picked ? Acted : reviews.Chosen is { } id ? [id] : []).Select(each => reviews.Items.FirstOrDefault(item => item.Id == each)).OfType<InboxItem>().Where(item => item.State == "open").ToArray();
        if (items.Length == 0) return;
        Snoozing = new([.. items.Select(item => item.Id)], picked, Inbox.Snoozes(DateTime.Now), items.All(item => item.Snoozed));
        Tell();
    }
    internal void Light(int by) { if (Snoozing is not { } menu) return; Snoozing = menu with { Lit = (menu.Lit + by + menu.Rows) % menu.Rows }; Tell(); }
    internal void CloseSnooze() { if (Snoozing == null) return; Snoozing = null; Tell(); }
    internal void ChooseSnooze(int row)
    {
        if (Snoozing is not { } menu || row < 0 || row >= menu.Rows) return;
        Snoozing = null;
        if (row < menu.Choices.Count) Snooze(menu.Ids, menu.Choices[row].Until); else Unsnooze(menu.Ids, null);
        Tell();
    }

    private async void Snooze(string[] ids, DateTimeOffset? until)
    {
        var items = reviews.Items.Where(item => ids.Contains(item.Id) && item.State == "open").ToArray();
        if (items.Length == 0) return;
        if (Tab != InboxTab.Snoozed) Move(items);
        if (await Post("api/reviews/snooze", new() { ["reviews"] = items.Select(item => item.Reference).ToArray(), ["until"] = until?.UtcDateTime.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", CultureInfo.InvariantCulture) }))
            Say(Inbox.Done("Snoozed", items.Select(item => item.NoteTitle).ToArray()), () => Unsnooze(items.Select(item => item.Id).ToArray(), items[0].Id));
    }
    private async void Unsnooze(string[] ids, string? back)
    {
        var items = reviews.Items.Where(item => ids.Contains(item.Id)).ToArray();
        if (items.Length == 0) return;
        if (back != null) reopen = back; else if (Tab == InboxTab.Snoozed) Move(items);
        if (await Post("api/reviews/unsnooze", new() { ["reviews"] = items.Select(item => item.Reference).ToArray() }) && back == null) Say(Inbox.Done("Unsnoozed", items.Select(item => item.NoteTitle).ToArray()), null);
    }

    // MARK: Asking people to review

    internal async Task<bool> Create(string directory, string title, string note, string priority, string[] paths, Reviewer[] people)
    {
        string? made = null;
        var done = await Post($"api/reviews/{LassoApi.Escape(directory)}/requests", new() { ["title"] = title, ["note"] = note, ["priority"] = priority, ["paths"] = paths, ["reviewers"] = people.Select(person => new { email = person.Email, name = person.Name }).ToArray() },
            answer => made = Core.Review.Read(answer)?.RequestId);
        if (!done) return false;
        (Tab, Search) = (InboxTab.Open, "");
        if (made != null) reopen = reviews.Items.FirstOrDefault(item => item.RequestId == made)?.Id ?? "request:" + made;
        return true;
    }

    // MARK: Words for a while

    private static void After(TimeSpan wait, Action then) { var timer = new DispatcherTimer { Interval = wait }; timer.Tick += (_, _) => { timer.Stop(); then(); }; timer.Start(); }
    private void Say(string words, Action? undo) { var said = new Notice(words, undo); Toast = said; Tell(); After(ToastLasts, () => { if (Toast == said) { Toast = null; Tell(); } }); }
    internal bool UndoToast() { if (Toast is not { Undo: { } undo }) return false; Toast = null; undo(); Tell(); return true; }
    internal void Trouble(string? words) { Problem = words; Tell(); if (words != null) After(ProblemLasts, () => { if (Problem == words) { Problem = null; Tell(); } }); }
    internal void AskCompose() => ComposeAsked?.Invoke();
    internal void AskSearch() => SearchAsked?.Invoke();

    private async Task<bool> Post(string path, Dictionary<string, object?> body, Action<JsonElement>? then = null, int patience = 60)
    {
        body["actor"] = LoopStore.Actor;
        try
        {
            var answer = await store.Api.PostAsync(path, body, default, patience);
            if (ReviewFileView.Read(answer) is { } file) { Files[file.Path] = file; read.Remove(file.Path); }
            if (Core.Review.Read(answer) is { } review && Review is { } open && review.DirectoryId == open.DirectoryId && review.RequestId == open.RequestId) { Review = review; if (review.Files.All(each => each.Path != ChosenFile)) ChosenFile = Ordered.FirstOrDefault()?.Path; }
            then?.Invoke(answer);
            Tell();
            taken = null;
            reviews.Refresh();
            _ = Load();
            return true;
        }
        catch (Exception error) when (LassoApi.IsExpected(error)) { Trouble(error is ApiException ? error.Message : "Lasso couldn’t do that. Try again."); return false; }
    }
}
