using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using System.Windows;
using Lasso.Windows.Core;
using Lasso.Windows.Ui;

namespace Lasso.Windows.Assist;

// The source switcher, and the grey words at the caret.
internal sealed partial class Assistant
{
    private readonly SourceScope scope = new();
    private readonly WriterChoice writers = new(HostSettings.Current.WriterAgent);
    private readonly GhostText ghost = new();
    private ScopePill scopePill = null!;

    private void BuildScope()
    {
        scopePill = new(scope, writers);
        scopePill.Chosen += () => { ChooseShownScope(); Publish(); };
        mouse.Pressed += _ => { if (scopePill.IsVisible && !scopePill.IsMouseOver) { scopePill.Hide(); Publish(); } };
    }

    private void UpdateScope(IReadOnlyList<Folder> folders)
    {
        var before = scope.Entries;
        scope.Update(folders.Select(folder => new ScopeEntry(folder.Id, folder.Name, "folder")), folders.ToDictionary(folder => folder.Id, folder => folder.Uses));
        if (!before.SequenceEqual(scope.Entries)) scopePill.Hide();
        if (card.IsVisible) Render(view);
    }

    private async Task OpenScopeSwitcher()
    {
        var window = AssistNative.GetForegroundWindow();
        Rect? known = card.IsVisible || context?.Foreground == window ? caret : null;
        Dismiss();
        CloseMenus();
        _ = RefreshWriters();
        // With no caret to stand by, it opens at the pointer.
        var cursor = MouseWatch.Cursor;
        scopePill.Open(known ?? new Rect(cursor.X, cursor.Y - 18, 1, 18));
        UpdateMouseWatch();
        Publish();
        if (await reader.CaptureAsync() is { } seen && scopePill.IsVisible && seen.CaretBounds != known) scopePill.MoveTo(seen.CaretBounds);
    }

    private void ChooseShownScope()
    {
        if (!scopePill.IsVisible) return;
        if (scopePill.FolderIndex != scope.ChosenIndex) tips.Learned(FeatureTip.Folders);
        scope.Choose(scopePill.FolderIndex);
        ChooseWriter(scopePill.WriterIndex);
        scopePill.Hide();
        escapeQuiet.Clear();
        escapedEditor = null;
        feedbackDismissed = false;
        ScheduleRefresh();
    }

    private void UpdateGhost()
    {
        if (!card.IsVisible || view is not { Popup: CardPopup.Suggestions, Words: null } || SurfaceOpen || context == null || view.Current is not { OpensPassagePicker: false } row ||
            FieldPlan(row, context.Before) is not { } plan || GhostLayout.Remainder(plan) is not { } rest) { ghost.Withdraw(); return; }
        ghost.Offer(rest, context, caret, reader);
    }
}
