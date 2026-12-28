using System;
using System.Collections.Generic;
using System.Linq;
using System.Net.Http;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Threading;
using Lasso.Windows.Assist;
using Lasso.Windows.Core;
using Lasso.Windows.Ui;
using Microsoft.Win32;
using Application = System.Windows.Application;
using MessageBox = System.Windows.MessageBox;

namespace Lasso.Windows;

internal enum ServerState { Starting, Ready, Failed }

/// <summary>
/// Lasso as a whole: its server, the assistant, the notification-area icon with its panel, and its
/// windows. Lives on the UI thread. Mirrors the Mac's AppDelegate.
/// </summary>
internal sealed partial class LassoHost : IDisposable
{
    private readonly CancellationTokenSource lifetime = new();
    private readonly DispatcherTimer refreshTimer = new() { Interval = TimeSpan.FromSeconds(15) };
    private readonly TrayIcon tray;
    private readonly TrayPanel panel;
    private readonly HotKey loopKey;
    private ServerProcess? server;
    private Assistant? assistant;
    private SettingsWindow? settings;
    private LoopWindow? loop;
    private ConnectWindow? connect;
    private DocumentCheckWindow? check;
    private bool disposed;

    internal static LassoHost? Current { get; private set; }
    internal LassoApi? Api { get; private set; }
    internal ServerState State { get; private set; } = ServerState.Starting;
    internal bool IsQuitting => disposed;
    internal bool IsReady => State == ServerState.Ready;
    internal string? AssistantProblem => assistant?.Problem;
    /// <summary>Anything the panel or Settings shows changed.</summary>
    internal event Action? Changed;

    internal LassoHost()
    {
        Current = this;
        ReviewActor.MyName = Faces.Me;
        panel = new(this);
        tray = new(this);
        FeatureTips.TrayIcon = () => tray.Place;
        refreshTimer.Tick += (_, _) => _ = RefreshWorkspace();
        HostSettings.Changed += SettingsChanged;
        loopKey = new(1, 0x4006, 0x4C, OpenLoop); // Ctrl+Shift+L, without repeats
    }

    internal async Task StartAsync()
    {
        State = ServerState.Starting;
        WorkspaceError = null;
        Notify();
        try
        {
            var started = await ServerProcess.StartAsync(cancellationToken: lifetime.Token);
            if (disposed) { started.Dispose(); return; }
            server = started;
            started.UnexpectedExit += (_, _) => Application.Current?.Dispatcher.BeginInvoke(() => ServerStopped(started));
            Api = new(started.BaseUri!, started.ApiToken);
            State = ServerState.Ready;
            assistant = new(Api);
            assistant.StateChanged += Notify;
            assistant.WorkspaceStale += () => _ = RefreshWorkspace();
            _ = LoadRecordOnly();
            if (sentFiles is { } sent) { sentFiles = null; CheckDocument(sent); }
            await RefreshWorkspace();
            StartDrives();
            refreshTimer.Start();
            ReconcileAssistant();
            WelcomeIfNeeded();
        }
        catch (OperationCanceledException) when (disposed) { }
        catch (Exception error)
        {
            HostPaths.Log(error.ToString());
            Fail(error is OperationCanceledException ? "Lasso took too long to start." : error.Message);
        }
    }

    private void ServerStopped(ServerProcess stopped)
    {
        if (disposed || server != stopped) return;
        Unload();
        // One quiet restart, as the server saves as it goes. A second stop soon after needs a person.
        if (DateTime.UtcNow - lastRestart > TimeSpan.FromMinutes(1)) { lastRestart = DateTime.UtcNow; _ = StartAsync(); }
        else Fail("Lasso’s local server stopped. Your work is saved.");
    }
    private DateTime lastRestart;

    private void Fail(string message) { State = ServerState.Failed; WorkspaceError = message; Notify(); }

    internal void RestartServer() { Unload(); _ = StartAsync(); }

    private void Unload()
    {
        refreshTimer.Stop();
        StopDrives();
        StopChanges();
        assistant?.Dispose();
        assistant = null;
        loop?.Shut();
        loop = null;
        connect?.Close();
        check?.Close();
        Api?.Dispose();
        Api = null;
        server?.Dispose();
        server = null;
    }

    internal void Notify()
    {
        if (disposed) return;
        tray.Refresh();
        if (panel.IsVisible) panel.Refresh();
        Changed?.Invoke();
    }

    // MARK: Suggestions

    internal bool SuggestsNow => HostSettings.Current.Suggests;

    internal void ToggleSuggestions()
    {
        HostSettings.Current.Update(current => current.SuggestWhileTyping = !(current.SuggestWhileTyping ?? true));
    }

    private void SettingsChanged() => Application.Current?.Dispatcher.BeginInvoke(() =>
    {
        if (disposed) return;
        Theme.Refresh();
        ReconcileAssistant();
        Notify();
    });

    internal void ReconcileAssistant()
    {
        if (assistant == null || !IsReady) return;
        assistant.SetEnabled(HostSettings.Current.Suggests);
    }

    internal void RetrySuggestions() { assistant?.SetEnabled(false); ReconcileAssistant(); Notify(); }

    internal void ShowTipsAgain() => assistant?.Tips.ShowAgain();

    private async Task LoadRecordOnly()
    {
        try
        {
            var record = (await Api!.GetAsync("api/ai-record", lifetime.Token)).Bool("recordOnly") == true;
            if (record != HostSettings.Current.RecordOnly) HostSettings.Current.Update(current => current.RecordOnly = record);
        }
        catch (Exception error) when (LassoApi.IsExpected(error)) { }
    }

    // MARK: Windows

    internal void TogglePanel() { if (HasUnreadDrive) { OpenDrives(); return; } panel.Toggle(tray.Place); _ = RefreshWorkspace(); _ = RefreshDrives(); }
    internal void ShowPanel() { panel.Open(tray.Place); _ = RefreshWorkspace(); }

    internal void OpenLoop()
    {
        if (!IsReady || Api == null) return;
        panel.Leave();
        loop ??= new(this, Api);
        loop.Reveal();
        assistant?.Tips.Learned(FeatureTip.Loop);
    }

    /// <summary>Opened from the panel, so the keys that do the same are worth showing once.</summary>
    internal void OpenLoopByHand()
    {
        assistant?.Tips.OpenedLoopByHand();
        OpenLoop();
    }

    internal void OpenSettings(SettingsPage page = SettingsPage.Home)
    {
        panel.Leave();
        settings ??= new(this);
        settings.Reveal(page);
    }

    internal void OpenConnect(string? provider = null)
    {
        if (Api == null) return;
        panel.Leave();
        if (connect == null) { connect = new(this, Api); connect.Closed += (_, _) => { connect = null; _ = RefreshWorkspace(); }; }
        connect.Reveal(provider);
    }

    /// <summary>Opens Check a Document, on its drop zone or on the files given.</summary>
    internal void CheckDocument(string[]? paths = null)
    {
        if (Api == null) return;
        panel.Leave();
        if (check == null) { check = new(this, Api); check.Closed += (_, _) => check = null; }
        check.Reveal(paths);
    }

    private string[]? sentFiles;
    /// <summary>Checks files sent from Explorer, once the server can.</summary>
    internal void CheckWhenReady(string[] paths) { if (Api != null) CheckDocument(paths); else sentFiles = paths; }

    /// <summary>While the panel was open its rows kept their places. Now they may sort themselves.</summary>
    internal void PanelClosed() { if (!disposed) _ = RefreshWorkspace(); }

    private void WelcomeIfNeeded()
    {
        if (HostSettings.Current.Welcomed || Directories.Count > 0) return;
        HostSettings.Current.Update(current => current.Welcomed = true);
        ShowPanel();
    }

    /// <summary>A yes-or-no question, over the panel when it is open.</summary>
    internal bool Confirm(string message, string details, string action)
    {
        using var held = panel.Hold();
        return Question.Ask(message, details, action);
    }

    internal void ShowError(string message, string title)
    {
        using var held = panel.Hold();
        MessageBox.Show(message, title, MessageBoxButton.OK, MessageBoxImage.Warning);
    }

    internal string[]? ChooseFolders(string title, string? start = null)
    {
        using var held = panel.Hold();
        var picker = new OpenFolderDialog { Title = title, Multiselect = true, InitialDirectory = start ?? "" };
        return picker.ShowDialog() == true ? picker.FolderNames : null;
    }

    internal void Quit() { Dispose(); Application.Current.Shutdown(); }

    public void Dispose()
    {
        if (disposed) return;
        HostSettings.Changed -= SettingsChanged;
        disposed = true;
        lifetime.Cancel();
        loopKey.Dispose();
        settings?.Close();
        panel.Shut();
        tray.Dispose();
        DismissDriveNotice();
        Unload();
        HostSettings.Current.Save();
    }
}
