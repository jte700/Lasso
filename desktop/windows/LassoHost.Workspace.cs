using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Net.Http;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Threading;
using Lasso.Windows.Assist;
using Lasso.Windows.Core;

namespace Lasso.Windows;

// The folders and apps Lasso reads: listed, switched, added, removed and followed while they are read.
internal sealed partial class LassoHost
{
    private const double IndexingSeconds = 30 * 60;
    private static readonly TimeSpan Follow = TimeSpan.FromSeconds(0.5), SwitchDelay = TimeSpan.FromSeconds(0.6);
    private readonly Queue<Func<Task>> queued = new();
    private readonly Dictionary<string, bool> flipped = [];
    private CancellationTokenSource changes = new();
    private bool reading, following, stale;
    private int generation;

    internal IReadOnlyList<WorkDirectory> Directories { get; private set; } = [];
    internal IReadOnlyList<ConnectedApp> Connections { get; private set; } = [];
    internal IReadOnlyList<CloudOffer> Offers { get; private set; } = [];
    internal string? WorkspaceError { get; private set; }
    /// <summary>What is being changed, and whether it has taken long enough to say so.</summary>
    internal string? Busy { get; private set; }
    internal bool BusyShown { get; private set; }
    internal bool Locked => Busy != null && BusyShown;
    internal FolderAddition? Addition { get; private set; }
    internal int Waiting { get; private set; }

    internal bool IsOn(string id, bool active) => flipped.TryGetValue(id, out var on) ? on : active;

    private void StopChanges()
    {
        generation++;
        changes.Cancel();
        changes = new();
        queued.Clear();
        flipped.Clear();
        (Busy, BusyShown, reading, following) = (null, false, false, false);
    }

    internal async Task RefreshWorkspace(bool whileBusy = false)
    {
        if (Api is not { } api || Busy != null && !whileBusy) return;
        if (reading) { stale = true; return; }
        reading = true;
        var asked = generation;
        try
        {
            do
            {
                stale = false;
                var state = await api.GetAsync("api/workspace?pending=1", lifetime.Token, 10);
                if (asked != generation || Api != api) return;
                Apply(state);
            } while (stale);
            _ = CountWaiting(api);
        }
        catch (Exception error) when (LassoApi.IsExpected(error))
        {
            if (asked != generation || disposed || Api != api || whileBusy) return;
            WorkspaceError = error is ApiException ? error.Message : "The directory status could not be loaded.";
            Notify();
        }
        finally { if (asked == generation) reading = false; }
    }

    private void Apply(JsonElement state)
    {
        if (state.Get("directories").ValueKind != JsonValueKind.Array) return;
        var open = panel.IsVisible;
        Directories = WorkspaceText.Listed(state.Items("directories").Select(WorkDirectory.Parse).OfType<WorkDirectory>().ToArray(), folder => folder.Active, folder => folder.Id, open ? Directories.Select(folder => folder.Id).ToArray() : null);
        Connections = WorkspaceText.Listed(state.Items("connections").Select(ConnectedApp.Parse).OfType<ConnectedApp>().ToArray(), app => app.Active, app => app.Id, open ? Connections.Select(app => app.Id).ToArray() : null);
        Offers = state.Items("cloudDrives").Select(CloudOffer.Parse).OfType<CloudOffer>().ToArray();
        WorkspaceError = null;
        var serving = state.Strings("activeProjectIds").ToHashSet();
        var uses = state.Get("projectUses");
        var titles = Names();
        Folder[] folders = [.. Directories.Select((folder, index) => new Folder(folder.Id, titles[index], folder.RootPath, serving.Contains(folder.Id) && folder.Suggests, uses.Int(folder.Id) ?? 0)),
            .. Connections.Where(app => app.ProjectId != null).Select(app => new Folder(app.ProjectId!, app.Name, "", app.Active && serving.Contains(app.ProjectId!), uses.Int(app.ProjectId!) ?? 0))];
        // While folders change, suggestions wait for the new list.
        assistant?.UpdateWorkspace(Busy == null ? folders : [], state.Get("revision").ValueKind is JsonValueKind.Undefined ? null : state.Get("revision").ToString());
        // The first tip waits until a folder can answer, and for the panel and The Loop's own tour, which may be up then.
        if (assistant is { } helper)
        {
            helper.Tips.Begin(folders.Any(folder => folder.Uses > 0), HostSettings.Current.WriterAgent != null);
            if (helper.Enabled && folders.Any(folder => folder.Active) && !panel.IsVisible && (HostSettings.Current.LoopToured || loop?.IsVisible != true)) helper.Tips.SuggestionsAreOn();
        }
        Notify();
        if (Busy == null && !following && (Directories.Any(folder => folder.Progress != null) || Connections.Any(app => app.IsBusy))) _ = FollowReading();
    }

    internal string[] Names() => WorkspaceText.DistinctNames(Directories.Select(folder => (folder.Name, folder.RootPath)).ToArray());

    private async Task FollowReading()
    {
        following = true;
        var asked = generation;
        await Task.Delay(Follow);
        if (asked != generation) return;
        following = false;
        await RefreshWorkspace();
    }

    /// <summary>How many reviews and changes wait for the person, which puts a dot on the icon.</summary>
    private async Task CountWaiting(LassoApi api)
    {
        try
        {
            var counts = (await api.GetAsync("api/loop/summary", lifetime.Token)).Get("counts");
            var reviews = await api.GetAsync("api/reviews", lifetime.Token);
            var open = reviews.Items("requests").Count(item => item.Str("state") == "open" && item.Get("snooze").ValueKind is JsonValueKind.Undefined or JsonValueKind.Null)
                + reviews.Items("folders").Count(item => item.Str("state") == "open" && (item.Int("files") ?? 0) > 0 && item.Get("snooze").ValueKind is JsonValueKind.Undefined or JsonValueKind.Null);
            var count = (counts.Int("reviewTotal") ?? counts.Int("review") ?? 0) + open;
            if (count == Waiting) return;
            Waiting = count;
            Notify();
        }
        catch (Exception error) when (LassoApi.IsExpected(error)) { }
    }

    // MARK: Changes

    /// <summary>Makes one change at a time. A quick one, such as a switch, shows nothing unless it takes a while.</summary>
    private async Task Change(HttpMethod method, string path, object? body, string message, string failure = "Work Directories Couldn’t Be Updated", bool answersWithWorkspace = true, TimeSpan delay = default, Action<bool>? finished = null)
    {
        if (Api is not { } api) { finished?.Invoke(false); return; }
        if (Busy != null)
        {
            if (!BusyShown) queued.Enqueue(() => Change(method, path, body, message, failure, answersWithWorkspace, delay, finished));
            else { finished?.Invoke(false); Notify(); }
            return;
        }
        var asked = ++generation;
        (Busy, BusyShown, WorkspaceError, reading) = (message, delay == default, null, false);
        assistant?.UpdateWorkspace([], null);
        Notify();
        var progress = new DispatcherTimer { Interval = delay == default ? Follow : delay };
        progress.Tick += (_, _) =>
        {
            if (!BusyShown) { BusyShown = true; progress.Interval = Follow; Notify(); }
            _ = RefreshWorkspace(whileBusy: true);
        };
        progress.Start();
        JsonElement answer = default;
        string? problem = null;
        try { answer = await api.SendAsync(method, path, body, method == HttpMethod.Delete ? 120 : IndexingSeconds, changes.Token); }
        catch (Exception error) when (LassoApi.IsExpected(error)) { problem = error is ApiException ? error.Message : "The directory request could not be finished."; }
        progress.Stop();
        if (asked != generation) return;
        generation++;
        (Busy, BusyShown, reading) = (null, false, false);
        finished?.Invoke(problem == null);
        if (problem == null && answersWithWorkspace && answer.Get("directories").ValueKind == JsonValueKind.Array) Apply(answer);
        else await RefreshWorkspace();
        if (!answersWithWorkspace) await RefreshDrives();
        if (problem != null)
        {
            WorkspaceError = problem;
            Notify();
            ShowError(problem, failure);
        }
        if (queued.TryDequeue(out var next)) await next();
    }

    private Action<bool> Flip(string id, bool on)
    {
        flipped[id] = on;
        return _ => { if (flipped.TryGetValue(id, out var current) && current == on) flipped.Remove(id); };
    }

    internal void AddDirectories()
    {
        if (!IsReady || Locked || ChooseFolders("Add Work Directories") is not { Length: > 0 } paths) return;
        ShowPanel();
        Addition = new(paths);
        _ = Change(HttpMethod.Post, "api/workspace/directories", new { rootPaths = paths, actor = WorkspaceText.Actor }, paths.Length == 1 ? $"Adding {System.IO.Path.GetFileName(paths[0])}…" : $"Adding {paths.Length} directories…",
            finished: succeeded => { Addition = Addition! with { Succeeded = succeeded }; _ = ForgetAddition(); });
    }

    private async Task ForgetAddition()
    {
        var shown = Addition;
        await Task.Delay(4000);
        if (Addition != null && shown != null && Addition.Succeeded != null && Addition.Paths == shown.Paths) { Addition = null; Notify(); }
    }

    internal void ToggleDirectory(string id)
    {
        if (Directories.FirstOrDefault(folder => folder.Id == id) is not { } directory) return;
        SetDirectory(id, flipped.TryGetValue(id, out var current) ? !current : !directory.Active || directory.NeedsAttention);
        OfferSwitcherTip();
    }
    /// <summary>Has Lasso read a directory, or pause it.</summary>
    internal void SetDirectory(string id, bool on)
    {
        _ = Change(HttpMethod.Post, $"api/workspace/directories/{LassoApi.Escape(id)}", new { active = on, actor = WorkspaceText.Actor }, on ? "Activating and indexing directory…" : "Pausing directory…", delay: SwitchDelay, finished: Flip(id, on));
    }

    internal void FixDirectory(string id)
    {
        if (Directories.FirstOrDefault(folder => folder.Id == id) is not { Issue.Fix: { } fix } directory) return;
        _ = Change(HttpMethod.Post, $"api/workspace/directories/{LassoApi.Escape(id)}/fix", new { actor = WorkspaceText.Actor }, $"{(fix == "Re-read Files" ? "Re-reading" : "Retrying")} {directory.Name}…");
    }

    /// <summary>Returns whether the person said yes.</summary>
    internal bool RemoveDirectories(IReadOnlyList<string> ids)
    {
        var names = Directories.Zip(Names()).Where(pair => ids.Contains(pair.First.Id)).Select(pair => pair.Second).ToArray();
        if (names.Length == 0 || !IsReady || Locked) return false;
        var (message, details) = WorkspaceText.RemovalQuestion(names);
        if (!Confirm(message, details, "Remove")) return false;
        _ = ids.Count == 1 ? Change(HttpMethod.Delete, $"api/workspace/directories/{LassoApi.Escape(ids[0])}", null, $"Removing {names[0]}…")
            : Change(HttpMethod.Delete, "api/workspace/directories", new { projectIds = ids }, $"Removing {ids.Count} directories…");
        return true;
    }

    internal void RevealDirectory(string id)
    {
        if (Directories.FirstOrDefault(folder => folder.Id == id) is not { Available: true } directory) return;
        try { Process.Start(new ProcessStartInfo("explorer.exe") { ArgumentList = { "/select,", directory.RootPath }, UseShellExecute = false })?.Dispose(); }
        catch (Exception error) when (error is System.ComponentModel.Win32Exception or InvalidOperationException) { HostPaths.Log("Reveal: " + error.Message); }
    }

    internal async void DownloadCloudFiles(string projectId)
    {
        if (Api is not { } api) return;
        try { await api.PostAsync($"api/workspace/directories/{LassoApi.Escape(projectId)}/download"); }
        catch (Exception error) when (LassoApi.IsExpected(error)) { ShowError(error.Message, "The Files Couldn’t Be Downloaded"); }
        await RefreshWorkspace();
    }

    // MARK: Connected apps

    internal void ToggleConnection(string id)
    {
        if (Connections.FirstOrDefault(app => app.Id == id) is not { } app) return;
        var on = !IsOn(id, app.Active);
        _ = Change(HttpMethod.Post, $"api/connections/{LassoApi.Escape(id)}", new { active = on }, on ? $"Switching on {app.Name}…" : $"Pausing {app.Name}…", "The Connected App Couldn’t Be Updated", delay: SwitchDelay, finished: Flip(id, on));
        OfferSwitcherTip();
    }

    internal async void SyncConnection(string id)
    {
        if (Api is not { } api) return;
        var sync = Assistant.Quietly(api.PostAsync($"api/connections/{LassoApi.Escape(id)}/sync", null, lifetime.Token, IndexingSeconds));
        await Task.WhenAny(sync, Task.Delay(300));
        await RefreshWorkspace();
        await sync;
        await RefreshWorkspace();
    }

    internal bool Disconnect(string id)
    {
        if (Connections.FirstOrDefault(app => app.Id == id) is not { } app) return false;
        if (!Confirm($"Disconnect {app.Name}?", "Lasso stops reading it and removes the copy of its items from this PC. Nothing changes in the app itself, and you can connect it again any time.", "Disconnect")) return false;
        _ = Change(HttpMethod.Delete, $"api/connections/{LassoApi.Escape(id)}", null, $"Disconnecting {app.Name}…", "The App Couldn’t Be Disconnected");
        return true;
    }

    internal async void ConnectCloud(CloudOffer offer)
    {
        if (Api is not { } api) return;
        if (offer.Step == CloudStep.SetUp) { OpenConnect(offer.Provider); return; }
        if (offer.Step == CloudStep.AddFolder)
        {
            await Change(HttpMethod.Post, "api/connections", new { provider = offer.Provider }, $"Connecting {offer.Name}…", $"{offer.Name} Couldn’t Be Connected", answersWithWorkspace: false);
            return;
        }
        try
        {
            var answer = await api.PostAsync("api/connections", new { provider = offer.Provider });
            if (SourceOpener.OpenWeb(answer.Str("authorizeUrl") ?? "")) panel.Leave();
        }
        catch (ApiException error) when (error.Status == 409) { OpenConnect(offer.Provider); }
        catch (Exception error) when (LassoApi.IsExpected(error)) { ShowError(error.Message, $"{offer.Name} Sign-In Couldn’t Start"); }
        await RefreshWorkspace();
    }

    private async void OfferSwitcherTip()
    {
        if (assistant is not { Enabled: true } || Directories.Count + Connections.Count < 2) return;
        await Task.Delay(600);
        assistant?.Tips.SwitchedFromMenu(panel.IsVisible ? panel.Position : null);
    }
}
