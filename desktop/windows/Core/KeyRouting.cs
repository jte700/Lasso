using System;
using System.Linq;

namespace Lasso.Windows.Core;

// Which keys are Lasso's while its surfaces are open. Mirrors desktop/KeyRouting.swift.
//
// Keys are the Mac's wherever Windows has the same one: Command is Ctrl, fn+Left and fn+Right are
// Home and End (which is what macOS sends for them). Windows keeps two of the Mac's for itself:
//   Option+Tab  Windows switches windows with Alt+Tab, so the source switcher is Alt+` (the key above Tab).
//   fn+Tab      Windows never sees fn, so a sheet's cells open with Alt+Down, as Windows opens a drop-down.

[Flags]
public enum KeyModifiers { None = 0, Shift = 1, Control = 2, Alt = 4, Windows = 8 }

public enum CardPopup { Hidden, Suggestions, ConfirmShare, Message }

/// <summary>What the UI thread last showed, which is all a keystroke is routed on.</summary>
public sealed record KeyRoutingState
{
    public bool IsInserting { get; init; }
    /// <summary>A Lasso surface that Escape closes is open.</summary>
    public bool TransientOpen { get; init; }
    public bool SourceChooserVisible { get; init; }
    public bool ShareComposerOpen { get; init; }
    public bool PassagePickerOpen { get; init; }
    public bool InspectorCanShare { get; init; }
    public CardPopup Popup { get; init; }
    /// <summary>The card lists something to accept. One kept empty after a move only answers Home and End.</summary>
    public bool OffersChoices { get; init; } = true;
    /// <summary>The highlighted row is a line whose words Shift+Home and Shift+End open.</summary>
    public bool HighlightsLine { get; init; }
    public bool ChoosingWords { get; init; }
    public bool CanUndoInsertion { get; init; }
    public bool CanOpenSource { get; init; }
    public bool TableNavigable { get; init; }
    public bool TableBrowsing { get; init; }
    public bool SheetPickable { get; init; }
    public bool SheetPickerOpen { get; init; }
    public bool ScopeSwitcherOpen { get; init; }
    public bool ScopeListOpen { get; init; }
    public bool ScopeSwitchAvailable { get; init; }
    public bool WriterPromptReady { get; init; }
    public bool WriterWorking { get; init; }
}

public enum KeyCommand
{
    None, DismissTransient, EscapePassed, Hide, FollowTyping, Activate, AcceptPlain, AcceptShared, ResolveConfirmation,
    Move, OpenSource, ShareConfirm, ShareScope, InspectorShare, NavigateTable, ReturnFromTable, FocusOut, FocusIn,
    ShareUndo, ShareRedo, UndoInsertion, OpenWords, MoveInWords, CloseWords, PickerInsert, PickerLink, PickerMove,
    PickerCancel, PickerTypedOn, OpenSheetPicker, SheetInsert, SheetCancel, SheetUndo, SheetRedo, SheetMove,
    OpenScopeSwitcher, ScopeMove, ScopeRow, ScopeHold, ScopeChoose, ScopeCancel, ScopeTypedOn, ScopeFilterAppend,
    ScopeFilterBackspace, WritePrompt, DismissWriterPrompt, StopWriter,
}

/// <summary>Work a keystroke asks of the UI thread.</summary>
public readonly record struct KeyAction(KeyCommand Command)
{
    /// <summary>How far to move, or the columns of a sheet move.</summary>
    public int Delta { get; init; }
    public int Rows { get; init; }
    public bool Forward { get; init; }
    public bool ByLine { get; init; }
    public bool Selecting { get; init; }
    public bool ToEnd { get; init; }
    public bool TrackCaret { get; init; }
    public string? Text { get; init; }
}

public readonly record struct KeyDecision(bool Swallow, KeyAction Action)
{
    public static KeyDecision Pass(KeyCommand command = KeyCommand.None) => new(false, new(command));
    public static KeyDecision Take(KeyCommand command) => new(true, new(command));
    public static KeyDecision Take(KeyAction action) => new(true, action);
}

public static class KeyCodes
{
    public const int Back = 0x08, Tab = 0x09, Return = 0x0D, Escape = 0x1B, PageUp = 0x21, PageDown = 0x22,
        End = 0x23, Home = 0x24, Left = 0x25, Up = 0x26, Right = 0x27, Down = 0x28, Z = 0x5A, Y = 0x59, F4 = 0x73;
    /// <summary>The key above Tab on every layout, which is ` on a US keyboard. Its virtual key differs, its scan code does not.</summary>
    public const int ScopeSwitchScanCode = 0x29;
}

public static class KeyRouter
{
    /// <summary>The table move that dives into a sheet without moving from where the suggestion is.</summary>
    public const string DiveDirection = "here";
    private const KeyModifiers CommandLike = KeyModifiers.Control | KeyModifiers.Alt | KeyModifiers.Windows;

    /// <param name="repeated">The key is held down.</param>
    /// <param name="characters">What the key types, which the switcher's list filters on.</param>
    public static KeyDecision Decide(int key, int scanCode, KeyModifiers modifiers, bool synthetic, bool repeated,
        KeyRoutingState state, string? characters = null)
    {
        // Our own synthesized keys are not the user typing.
        if (synthetic || state.IsInserting) return KeyDecision.Pass();
        var bare = modifiers == KeyModifiers.None;
        var command = (modifiers & CommandLike) != 0;
        if (state.WriterWorking)
            return key == KeyCodes.Escape && bare ? KeyDecision.Take(KeyCommand.StopWriter) : KeyDecision.Pass();
        var switches = scanCode == KeyCodes.ScopeSwitchScanCode && (modifiers & ~KeyModifiers.Shift) == KeyModifiers.Alt;
        if (state.ScopeSwitcherOpen) return Scope(key, switches, modifiers, repeated, state.ScopeListOpen, characters);
        var overlay = state.PassagePickerOpen || state.SheetPickerOpen || state.ShareComposerOpen || state.SourceChooserVisible;
        if (state.ScopeSwitchAvailable && switches && !overlay) return KeyDecision.Take(KeyCommand.OpenScopeSwitcher);
        if (state.WriterPromptReady && !overlay && bare)
        {
            if (key == KeyCodes.Tab) return KeyDecision.Take(KeyCommand.WritePrompt);
            if (key == KeyCodes.Escape) return KeyDecision.Take(KeyCommand.DismissWriterPrompt);
        }
        if (state.PassagePickerOpen && !state.ShareComposerOpen) return PassagePicker(key, modifiers);
        if (state.SheetPickerOpen && !state.ShareComposerOpen) return SheetPicker(key, modifiers);

        var suggesting = state.Popup == CardPopup.Suggestions;
        var words = state.ChoosingWords && suggesting && !state.SourceChooserVisible && !state.ShareComposerOpen;
        if (key == KeyCodes.Escape && !command)
        {
            if (words) return KeyDecision.Take(KeyCommand.CloseWords);
            if (state.TableBrowsing && suggesting && !state.SourceChooserVisible && !state.ShareComposerOpen)
                return KeyDecision.Take(KeyCommand.ReturnFromTable);
            if (state.TransientOpen) return KeyDecision.Take(KeyCommand.DismissTransient);
        }
        // Search controls own their keystrokes while the source chooser is open.
        if (state.SourceChooserVisible) return KeyDecision.Pass();
        if (state.ShareComposerOpen) return Share(key, modifiers);
        if (state.CanUndoInsertion && key == KeyCodes.Z && modifiers == KeyModifiers.Control)
            return KeyDecision.Take(KeyCommand.UndoInsertion);
        // Escape with nothing open belongs to the host, and must not schedule a new prediction.
        if (key == KeyCodes.Escape) return KeyDecision.Pass(KeyCommand.EscapePassed);

        if (suggesting && state.TableNavigable && state.TableBrowsing && bare && !words)
        {
            var direction = key switch
            {
                KeyCodes.Left => "left", KeyCodes.Right => "right",
                KeyCodes.Up or KeyCodes.PageUp => "up", KeyCodes.Down or KeyCodes.PageDown => "down", _ => null,
            };
            if (direction != null) return KeyDecision.Take(new KeyAction(KeyCommand.NavigateTable) { Text = direction });
            if (key is KeyCodes.Home or KeyCodes.End) return KeyDecision.Take(KeyCommand.ReturnFromTable);
        }
        if (suggesting && state.TableNavigable && !state.TableBrowsing && bare && !words && key == KeyCodes.End)
            return KeyDecision.Take(new KeyAction(KeyCommand.NavigateTable) { Text = DiveDirection });
        if (words && Words(key, modifiers) is { } choice) return choice;
        // On any row that is not a line, Shift+Home and Shift+End still select in the host.
        if (suggesting && state.OffersChoices && state.HighlightsLine && !words && modifiers == KeyModifiers.Shift &&
            key is KeyCodes.Home or KeyCodes.End)
            return KeyDecision.Take(new KeyAction(KeyCommand.OpenWords) { Forward = key == KeyCodes.End });
        // While the card is up Home and End never reach the host, so at the top or the bottom they do nothing.
        if (suggesting && bare)
        {
            if (key == KeyCodes.Home) return KeyDecision.Take(KeyCommand.FocusOut);
            if (key == KeyCodes.End) return KeyDecision.Take(KeyCommand.FocusIn);
        }
        if ((suggesting && state.OffersChoices) || state.Popup == CardPopup.ConfirmShare)
        {
            if (key == KeyCodes.Down && modifiers == KeyModifiers.Alt && suggesting && state.SheetPickable)
                return KeyDecision.Take(KeyCommand.OpenSheetPicker);
            if (key == KeyCodes.F4 && bare && suggesting && state.CanOpenSource) return KeyDecision.Take(KeyCommand.OpenSource);
            switch (key)
            {
                case KeyCodes.Tab or KeyCodes.Up or KeyCodes.Down when !bare: return KeyDecision.Pass(KeyCommand.Hide);
                case KeyCodes.Tab: return KeyDecision.Take(KeyCommand.Activate);
                case KeyCodes.Return when modifiers.HasFlag(KeyModifiers.Control):
                    return KeyDecision.Take(modifiers.HasFlag(KeyModifiers.Shift) ? KeyCommand.AcceptShared : KeyCommand.AcceptPlain);
                case KeyCodes.Return when state.Popup == CardPopup.ConfirmShare: return KeyDecision.Take(KeyCommand.ResolveConfirmation);
                case KeyCodes.Up: return KeyDecision.Take(new KeyAction(KeyCommand.Move) { Delta = -1 });
                case KeyCodes.Down: return KeyDecision.Take(new KeyAction(KeyCommand.Move) { Delta = 1 });
            }
        }
        if (state.InspectorCanShare && key == KeyCodes.Tab && bare) return KeyDecision.Take(KeyCommand.InspectorShare);
        // Other modifier chords are shortcuts, not typing. Alt opens a menu on Windows, where on the Mac it types.
        if (command) return KeyDecision.Pass(KeyCommand.Hide);
        return new(false, new(KeyCommand.FollowTyping) { TrackCaret = state.Popup != CardPopup.Hidden });
    }

    /// <summary>Among a line's words the arrows are a text field's, a word at a time, with or without Ctrl.</summary>
    private static KeyDecision? Words(int key, KeyModifiers modifiers)
    {
        if ((modifiers & (KeyModifiers.Alt | KeyModifiers.Windows)) != 0) return null;
        var selecting = modifiers.HasFlag(KeyModifiers.Shift);
        return key switch
        {
            KeyCodes.Left or KeyCodes.Right => KeyDecision.Take(new KeyAction(KeyCommand.MoveInWords)
                { Forward = key == KeyCodes.Right, Selecting = selecting }),
            KeyCodes.Home or KeyCodes.End when selecting => KeyDecision.Take(new KeyAction(KeyCommand.MoveInWords)
                { Forward = key == KeyCodes.End, Selecting = true, ToEnd = true }),
            _ => null,
        };
    }

    private static KeyDecision PassagePicker(int key, KeyModifiers modifiers)
    {
        var control = modifiers.HasFlag(KeyModifiers.Control);
        var shift = modifiers.HasFlag(KeyModifiers.Shift);
        var other = (modifiers & (KeyModifiers.Alt | KeyModifiers.Windows)) != 0;
        switch (key)
        {
            case KeyCodes.Escape when !control && !other: return KeyDecision.Take(KeyCommand.PickerCancel);
            case KeyCodes.Tab when !control && !other && !shift: return KeyDecision.Take(KeyCommand.PickerInsert);
            case KeyCodes.Return when control && shift: return KeyDecision.Take(KeyCommand.PickerLink);
            case KeyCodes.Return: return other ? KeyDecision.Pass() : KeyDecision.Take(KeyCommand.PickerInsert);
            case KeyCodes.Left or KeyCodes.Right or KeyCodes.Up or KeyCodes.Down:
                return control || other ? KeyDecision.Pass() : KeyDecision.Take(new KeyAction(KeyCommand.PickerMove)
                    { Forward = key is KeyCodes.Right or KeyCodes.Down, ByLine = key is KeyCodes.Up or KeyCodes.Down, Selecting = shift });
            default: return KeyDecision.Pass(control || other ? KeyCommand.None : KeyCommand.PickerTypedOn);
        }
    }

    private static KeyDecision SheetPicker(int key, KeyModifiers modifiers)
    {
        var control = modifiers.HasFlag(KeyModifiers.Control);
        var shift = modifiers.HasFlag(KeyModifiers.Shift);
        var other = (modifiers & (KeyModifiers.Alt | KeyModifiers.Windows)) != 0;
        switch (key)
        {
            case KeyCodes.Escape when !control && !other: return KeyDecision.Take(KeyCommand.SheetCancel);
            case KeyCodes.Tab when !control && !other && !shift: return KeyDecision.Take(KeyCommand.SheetInsert);
            case KeyCodes.Return when !other: return KeyDecision.Take(KeyCommand.SheetInsert);
            case KeyCodes.Y when control && !other && !shift: return KeyDecision.Take(KeyCommand.SheetRedo);
            case KeyCodes.Z when control && !other: return KeyDecision.Take(shift ? KeyCommand.SheetRedo : KeyCommand.SheetUndo);
            case KeyCodes.Left or KeyCodes.Right or KeyCodes.Up or KeyCodes.Down:
                return control || other ? KeyDecision.Pass() : KeyDecision.Take(new KeyAction(KeyCommand.SheetMove)
                {
                    Delta = key == KeyCodes.Left ? -1 : key == KeyCodes.Right ? 1 : 0,
                    Rows = key == KeyCodes.Up ? -1 : key == KeyCodes.Down ? 1 : 0, Selecting = shift,
                });
            default: return KeyDecision.Pass(control || other ? KeyCommand.None : KeyCommand.PickerTypedOn);
        }
    }

    private static KeyDecision Scope(int key, bool switches, KeyModifiers modifiers, bool repeated, bool listing, string? characters)
    {
        if (switches)
            return repeated ? KeyDecision.Take(KeyCommand.ScopeHold)
                : KeyDecision.Take(new KeyAction(KeyCommand.ScopeRow) { Delta = modifiers.HasFlag(KeyModifiers.Shift) ? -1 : 1 });
        // Any other shortcut, Alt+Tab among them, is the app's or Windows' own.
        if ((modifiers & CommandLike) != 0) return KeyDecision.Pass(KeyCommand.ScopeCancel);
        switch (key)
        {
            case KeyCodes.Tab when repeated: return KeyDecision.Take(KeyCommand.ScopeHold);
            case KeyCodes.Tab:
                return KeyDecision.Take(new KeyAction(KeyCommand.ScopeRow) { Delta = modifiers.HasFlag(KeyModifiers.Shift) ? -1 : 1 });
            case KeyCodes.Right or KeyCodes.Down: return KeyDecision.Take(new KeyAction(KeyCommand.ScopeMove) { Delta = 1 });
            case KeyCodes.Left or KeyCodes.Up: return KeyDecision.Take(new KeyAction(KeyCommand.ScopeMove) { Delta = -1 });
            case KeyCodes.Return: return KeyDecision.Take(KeyCommand.ScopeChoose);
            case KeyCodes.Escape: return KeyDecision.Take(KeyCommand.ScopeCancel);
            case KeyCodes.Back when listing: return KeyDecision.Take(KeyCommand.ScopeFilterBackspace);
        }
        return listing && !string.IsNullOrEmpty(characters) && !characters.Any(char.IsControl)
            ? KeyDecision.Take(new KeyAction(KeyCommand.ScopeFilterAppend) { Text = characters })
            : KeyDecision.Pass(KeyCommand.ScopeTypedOn);
    }

    private static KeyDecision Share(int key, KeyModifiers modifiers)
    {
        if (key == KeyCodes.Y && modifiers == KeyModifiers.Control) return KeyDecision.Take(KeyCommand.ShareRedo);
        if (key == KeyCodes.Z && (modifiers & ~KeyModifiers.Shift) == KeyModifiers.Control)
            return KeyDecision.Take(modifiers.HasFlag(KeyModifiers.Shift) ? KeyCommand.ShareRedo : KeyCommand.ShareUndo);
        if ((modifiers & CommandLike) != 0) return KeyDecision.Pass();
        return key switch
        {
            KeyCodes.Tab when modifiers.HasFlag(KeyModifiers.Shift) => KeyDecision.Pass(),
            KeyCodes.Tab or KeyCodes.Return => KeyDecision.Take(KeyCommand.ShareConfirm),
            KeyCodes.Left or KeyCodes.Up => KeyDecision.Take(new KeyAction(KeyCommand.ShareScope) { Delta = -1 }),
            KeyCodes.Right or KeyCodes.Down => KeyDecision.Take(new KeyAction(KeyCommand.ShareScope) { Delta = 1 }),
            _ => KeyDecision.Pass(),
        };
    }
}
