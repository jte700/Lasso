using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Threading;
using Lasso.Windows.Core;
using Lasso.Windows.Ui;

namespace Lasso.Windows.Assist;

/// <summary>A folder in the library, as the assistant and the tray panel need it.</summary>
internal sealed record Folder(string Id, string Name, string Path, bool Active, int Uses);

/// <summary>
/// Lasso at the caret of whatever app is being typed in: reads the field, asks the local server,
/// shows the card and writes what is chosen. Everything here runs on the UI thread except the calls
/// it awaits. Mirrors the Mac's GlobalAssistant; its parts are in the files named after it.
/// </summary>
internal sealed partial class Assistant : IDisposable
{
    private readonly LassoApi api;
    private readonly AutomationReader reader = new();
    private readonly SuggestionCard card;
    private readonly Dispatcher dispatcher = Dispatcher.CurrentDispatcher;
    private readonly AssistNative.WinEventProcedure foregroundChanged;
    private readonly LinkedSourceMemory linkedSources = new();
    private readonly EscapeQuiet escapeQuiet = new();
    private readonly DispatcherTimer hostTimer = new() { Interval = TimeSpan.FromMilliseconds(120) };
    private readonly DispatcherTimer messageTimer = new();
    private KeyHook? hook;
    private IntPtr foregroundHook;
    private CardState view = new();
    private AutomationReader.Snapshot? context;
    private Rect caret;
    private AcceptedInsertion? undoable;
    private string? escapedEditor, linkedEditor;
    private LinkedSource? focused;
    private bool inserting, enabled, disposed, feedbackDismissed;
    private int generation, missedReads;
    private IReadOnlySet<string> projects = new HashSet<string>();
    private string? revision;
    private DateTime lastTypedAt, ownWriteUntil, messageShownAt;

    /// <summary>The server's folders changed under a prediction, so the list has to be read again.</summary>
    internal event Action? WorkspaceStale;
    internal event Action? StateChanged;
    internal string? Problem { get; private set; }
    internal bool Enabled => enabled;
    internal static SuggestionApps Apps { get; } = new(HostSettings.Current.AppsListed, HostSettings.Current.AppsOff, "lasso.exe");

    internal Assistant(LassoApi api)
    {
        this.api = api;
        card = new(api);
        foregroundChanged = (_, _, _, _, _, _, _) => dispatcher.BeginInvoke(AppChanged);
        hostTimer.Tick += async (_, _) => await FollowHost();
        messageTimer.Tick += (_, _) => { messageTimer.Stop(); if (view.Popup == CardPopup.Message) Hide(); };
        debounce.Tick += (_, _) => { debounce.Stop(); waitingSince = null; Refresh(); };
        unanswered.Tick += (_, _) => { unanswered.Stop(); if (view.Popup == CardPopup.Suggestions) card.Conceal(); Publish(); };
        card.RowChosen += index => { SelectRow(index); Publish(); };
        card.Inserted += () => { Activate(); Publish(); };
        card.InsertedPlain += () => { AcceptPlain(); Publish(); };
        card.Shared += () => { AcceptShared(); Publish(); };
        card.SourceOpened += () => _ = OpenSource();
        card.SteppedBack += () => { StepBack(); Publish(); };
        card.AllSourcesAsked += () => ChooseSource(allDocuments: true);
        card.ReturnedFromTable += () => { ReturnFromTable(); Publish(); };
        card.WordsOpened += () => { OpenWords(movingStart: false); Publish(); };
        card.WordsClosed += () => { Render(view with { Words = null }); Publish(); };
        card.Dismissed += () => { Dismiss(); Publish(); };
        card.AnswerChosen += index => { view = view with { Selected = index }; ResolveConfirmation(); Publish(); };
        BuildHighlights();
        BuildScope();
        BuildWriter();
        BuildPickers();
        BuildDictation();
        BuildTips();
    }

    // MARK: On and off

    internal void SetEnabled(bool on)
    {
        if (disposed || on == enabled) return;
        Problem = null;
        if (on)
        {
            hook = new((action, press) => dispatcher.BeginInvoke(DispatcherPriority.Input, () => Perform(action, press)));
            if (!hook.IsInstalled)
            {
                hook.Dispose();
                hook = null;
                Problem = "Windows did not let Lasso see typing. Restart Lasso to try again.";
                StateChanged?.Invoke();
                return;
            }
            foregroundHook = AssistNative.SetWinEventHook(3, 3, IntPtr.Zero, foregroundChanged, 0, 0, 0); // EVENT_SYSTEM_FOREGROUND
            enabled = true;
            highlightTimer.Start();
            Publish();
        }
        else
        {
            enabled = false;
            hook?.Dispose();
            hook = null;
            if (foregroundHook != IntPtr.Zero) AssistNative.UnhookWinEvent(foregroundHook);
            foregroundHook = IntPtr.Zero;
            highlightTimer.Stop();
            highlights.Clear();
            StopDictation();
            tipPause.Stop();
            tips.Close();
            CloseSurfaces();
            Hide();
            linkedSources.Forget();
            undoable = null;
        }
        StateChanged?.Invoke();
    }

    /// <summary>The folders switched on now. Links to others stop steering the card.</summary>
    internal void UpdateWorkspace(IReadOnlyList<Folder> folders, string? newRevision)
    {
        var active = folders.Where(folder => folder.Active).ToArray();
        if (newRevision != revision || !projects.SetEquals(active.Select(folder => folder.Id))) { projects = active.Select(folder => folder.Id).ToHashSet(); if (!SurfaceOpen) Hide(); }
        revision = newRevision;
        linkedSources.Keep(projects);
        UpdateScope(active);
        Publish();
    }

    /// <summary>The app being typed in, by its program's name, which is what Settings lists.</summary>
    private static string? AppOf(IntPtr window)
    {
        if (AssistNative.ProgramPath(window) is not { } path) return null;
        var name = System.IO.Path.GetFileName(path).ToLowerInvariant();
        HostSettings.Current.AppPaths[name] = path;
        return name;
    }

    private bool MayRead(IntPtr window) => enabled && projects.Count > 0 && window != IntPtr.Zero && !AssistNative.IsOwnWindow(window) && AppOf(window) is { } app && Apps.Allows(app);

    private void AppChanged()
    {
        if (disposed || !enabled) return;
        var window = AssistNative.GetForegroundWindow();
        if (AssistNative.IsOwnWindow(window)) return;
        CloseMenus();
        // The inspector is about a phrase in the app that was in front.
        if (inspector.IsVisible && context?.Foreground != window) inspector.Dismiss();
        if (context == null || context.Foreground != window) { if (!SurfaceOpen) Dismiss(); highlights.Clear(); }
        StopDictation();
        knownField = null;
        if (hook != null) hook.Suspended = AppOf(window) is { } app && !Apps.Allows(app);
        Publish();
    }

    // MARK: Keys

    private bool SurfaceOpen => composer.IsVisible || passages.IsVisible || sheets.IsVisible;

    private void Publish()
    {
        if (hook == null) return;
        var popup = card.IsVisible ? view.Popup : CardPopup.Hidden;
        var current = view.Current;
        var suggesting = popup == CardPopup.Suggestions;
        hook.State = new()
        {
            IsInserting = inserting, TransientOpen = TransientOpen, ShareComposerOpen = composer.IsVisible, SourceChooserVisible = chooser.IsVisible,
            PassagePickerOpen = passages.IsVisible, SheetPickerOpen = sheets.IsVisible, InspectorCanShare = inspector.CanShareFromKeyboard, Popup = popup,
            OffersChoices = view.Rows.Count > 0, HighlightsLine = suggesting && current?.OffersWords == true, ChoosingWords = suggesting && view.Words != null,
            CanUndoInsertion = undoable != null, CanOpenSource = current?.Path.Length > 0, TableNavigable = current?.TableNavigable == true,
            TableBrowsing = tableOrigin != null, SheetPickable = suggesting && view.Words == null && current?.SheetPickable == true,
            ScopeSwitcherOpen = scopePill.IsVisible, ScopeListOpen = scopePill.IsListing, ScopeSwitchAvailable = MayRead(AssistNative.GetForegroundWindow()),
            WriterPromptReady = offered != null && session == null && writerPill.IsVisible, WriterWorking = session != null,
        };
    }

    private void Perform(KeyAction action, KeyPress press)
    {
        if (disposed || !enabled) return;
        HeardKey(press);
        switch (action.Command)
        {
            case KeyCommand.DismissTransient: DismissTransient(); break;
            case KeyCommand.EscapePassed: StopDictation(); if (debounce.IsEnabled || request != null || context != null) Dismiss(); spokenCard = null; break;
            case KeyCommand.Hide: knownField = null; Dismiss(); break;
            case KeyCommand.FollowTyping:
                lastTypedAt = DateTime.UtcNow;
                TextMoved();
                FollowTextChange(ShadowText.For(press.Key, press.Modifiers, press.Characters));
                break;
            case KeyCommand.Activate: if (view.Popup == CardPopup.ConfirmShare) ResolveConfirmation(); else Activate(); break;
            case KeyCommand.AcceptPlain: AcceptPlain(); break;
            case KeyCommand.AcceptShared: AcceptShared(); break;
            case KeyCommand.ResolveConfirmation: ResolveConfirmation(); break;
            case KeyCommand.Move: Move(action.Delta); break;
            case KeyCommand.OpenSource: _ = OpenSource(); break;
            case KeyCommand.ShareConfirm: composer.Confirm(); break;
            case KeyCommand.ShareScope: composer.MoveScope(action.Delta); break;
            case KeyCommand.ShareUndo: composer.UndoEdit(); break;
            case KeyCommand.ShareRedo: composer.RedoEdit(); break;
            case KeyCommand.InspectorShare: inspector.ShareFromKeyboard(); break;
            case KeyCommand.NavigateTable: tableQueue.Enqueue(action.Text!); _ = NavigateTable(); break;
            case KeyCommand.ReturnFromTable: ReturnFromTable(); break;
            case KeyCommand.FocusOut: view = view with { Words = null }; if (focused != null) StepBack(); else Render(view); break;
            case KeyCommand.FocusIn: view = view with { Words = null }; NarrowFocus(); break;
            case KeyCommand.UndoInsertion: _ = UndoInsertion(); break;
            case KeyCommand.OpenWords: OpenWords(movingStart: action.Forward); break;
            case KeyCommand.MoveInWords: Render(view with { Words = view.Words?.Move(action.Forward, action.Selecting, action.ToEnd) }); break;
            case KeyCommand.CloseWords: Render(view with { Words = null }); break;
            case KeyCommand.PickerInsert: passages.Insert(); break;
            case KeyCommand.PickerLink: passages.Link(); break;
            case KeyCommand.PickerMove: passages.MoveSelection(action.Forward, action.ByLine, action.Selecting); break;
            case KeyCommand.PickerCancel: passages.Cancel(); break;
            case KeyCommand.PickerTypedOn: passages.Dismiss(); sheets.Dismiss(); Hide(); FollowTextChange(null); break;
            case KeyCommand.OpenSheetPicker: if (view.Current is not { } sheet || !OpenSheetPicker(sheet)) Activate(); break;
            case KeyCommand.SheetInsert: sheets.Insert(); break;
            case KeyCommand.SheetCancel: sheets.Cancel(); break;
            case KeyCommand.SheetUndo: sheets.Undo(); break;
            case KeyCommand.SheetRedo: sheets.Redo(); break;
            case KeyCommand.SheetMove: sheets.Move(action.Delta, action.Rows, action.Selecting); break;
            case KeyCommand.OpenScopeSwitcher: _ = OpenScopeSwitcher(); break;
            case KeyCommand.ScopeMove: scopePill.Move(action.Delta); break;
            case KeyCommand.ScopeRow: scopePill.SwitchRow(action.Delta); break;
            case KeyCommand.ScopeHold: scopePill.List(""); break;
            case KeyCommand.ScopeChoose: ChooseShownScope(); break;
            case KeyCommand.ScopeCancel: scopePill.Hide(); break;
            case KeyCommand.ScopeTypedOn: scopePill.Hide(); FollowTextChange(null); break;
            case KeyCommand.ScopeFilterAppend: scopePill.List(scopePill.Query + action.Text); break;
            case KeyCommand.ScopeFilterBackspace: if (scopePill.Query.Length > 0) scopePill.List(scopePill.Query[..^1]); break;
            case KeyCommand.WritePrompt: _ = WritePrompt(); break;
            case KeyCommand.DismissWriterPrompt: DismissWriterPrompt(); break;
            case KeyCommand.StopWriter: StopWriter(); break;
        }
        Publish();
    }

    private bool TransientOpen => card.IsVisible || menu.IsVisible || inspector.IsVisible || composer.IsVisible || writerPill.IsVisible || provenance.IsVisible;

    /// <summary>Escape closes the surface on top, and typing on in the same words does not bring the card back.</summary>
    private void DismissTransient()
    {
        if (composer.IsVisible) { composer.Cancel(); return; }
        if (menu.IsVisible || inspector.IsVisible || provenance.IsVisible) { CloseMenus(); inspector.Dismiss(); return; }
        if (view.Popup == CardPopup.ConfirmShare) { pendingShare = null; Render(view with { Popup = CardPopup.Suggestions, Selected = askedRow }); return; }
        if (writerPill.IsVisible) writerPill.Hide();
        feedbackDismissed = true;
        if (context != null) { escapeQuiet.Escaped(context.Before); escapedEditor = context.Editor; }
        Dismiss();
    }

    private void CloseMenus() { menu.Dismiss(); provenance.Dismiss(); }
    private void CloseSurfaces() { CloseMenus(); inspector.Dismiss(); scopePill.Hide(); writerPill.Hide(); composer.Dismiss(); passages.Dismiss(); sheets.Dismiss(); chooser.Dismiss(); }

    // MARK: The card

    private void Render(CardState next)
    {
        view = next with { Insertion = HostSettings.Current.Insertion, ScopeTitle = scope.ChosenProjectId == null ? null : scope.Chosen.Title };
        if (context == null) return;
        card.Present(view, caret);
        UpdateGhost();
    }

    private void Show(IReadOnlyList<Suggestion> rows, int selected)
    {
        if (context == null) { Hide(); return; }
        feedbackDismissed = false;
        unanswered.Stop();
        Render(view with { Popup = CardPopup.Suggestions, Rows = rows, Selected = Math.Clamp(selected, 0, Math.Max(0, rows.Count - 1)), Focused = focused != null, Browsing = tableOrigin != null });
        if (!hostTimer.IsEnabled) hostTimer.Start();
        LoadPreview();
        Publish();
    }

    /// <summary>A short message where the card stands. It gives way to the next words typed.</summary>
    private void Flash(string message, string detail = "", double seconds = 2.2)
    {
        if (feedbackDismissed || context == null) return;
        generation++;
        messageShownAt = DateTime.UtcNow;
        Render(new() { Popup = CardPopup.Message, Message = message, Detail = detail });
        messageTimer.Stop();
        messageTimer.Interval = TimeSpan.FromSeconds(seconds);
        messageTimer.Start();
        Publish();
    }

    private void SelectRow(int index)
    {
        if (index < 0 || index >= view.Rows.Count) return;
        ResetTable();
        Render(view with { Selected = index, Words = null, Browsing = false });
        LoadPreview();
    }

    private void Move(int delta)
    {
        if (view.Popup == CardPopup.ConfirmShare) { Render(view with { Selected = (view.Selected + delta + 2) % 2 }); return; }
        if (tableOrigin != null) ReturnFromTable();
        if (view.Rows.Count > 0) SelectRow((view.Selected + delta + view.Rows.Count) % view.Rows.Count);
    }

    private void OpenWords(bool movingStart)
    {
        if (view.Popup != CardPopup.Suggestions || view.Current is not { OffersWords: true } row || WordChoice.Open(row.InsertText, movingStart) is not { } words) return;
        generation++;
        debounce.Stop();
        CancelPrediction();
        Render(view with { Words = words });
    }

    /// <summary>Follows the caret while the card is up, and closes it when the field, its words or its app are no longer the ones it answered.</summary>
    private async Task FollowHost()
    {
        if (followingHost || inserting || context == null || !card.IsVisible) return;
        followingHost = true;
        try
        {
            var token = generation;
            var seen = await reader.CaptureAsync();
            if (token != generation || context == null || !card.IsVisible || SurfaceOpen) return;
            if (seen == null)
            {
                // Web pages answer nothing for a moment while they lay out again.
                if (AssistNative.GetForegroundWindow() != context.Foreground || ++missedReads > 6) Dismiss();
                return;
            }
            missedReads = 0;
            if (!AutomationReader.SameElement(seen, context)) { Dismiss(); return; }
            var typing = DateTime.UtcNow - lastTypedAt < TimeSpan.FromMilliseconds(700) || IsDictating;
            if (!typing && !CompletionTransaction.Equivalent(seen.Before, context.Before)) { Dismiss(); return; }
            if (seen.CaretBounds == caret) return;
            caret = seen.CaretBounds;
            card.Place(caret);
            UpdateGhost();
        }
        finally { followingHost = false; }
    }
    private bool followingHost;

    private void Dismiss() { Hide(); spokenCard = null; }

    /// <summary>Takes the card down and drops whatever was being asked for it.</summary>
    private void Hide()
    {
        KeepSpokenCard();
        ResetTable();
        generation++;
        askedAhead = newestRead = null;
        readAgain = false;
        debounce.Stop();
        waitingSince = null;
        unanswered.Stop();
        messageTimer.Stop();
        hostTimer.Stop();
        CancelPrediction();
        CancelPreview();
        displayed = null;
        focused = null;
        landing = null;
        pendingShare = null;
        missedReads = 0;
        linkedSources.EndMove();
        WithdrawWriterPrompt();
        view = new();
        ghost.Withdraw();
        card.Conceal();
        Publish();
    }

    public void Dispose()
    {
        if (disposed) return;
        SetEnabled(false);
        disposed = true;
        StopWriter();
        CloseSurfaces();
        foreach (var window in new Window[] { card, scopePill, writerPill, menu, composer, passages, sheets, provenance, ghost, highlights }) window.Close();
        chooser.Shut();
        DisposeHighlights();
        inspector.Dispose();
        mouse.Dispose();
        tips.Close();
        reader.Dispose();
    }
}
