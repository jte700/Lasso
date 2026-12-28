using Lasso.Windows.Core;
using static Checks;

/// <summary>Which keys are Lasso's. The Mac's cases, pressed with the keys Windows has for them.</summary>
static class KeyRoutingTests
{
    private const KeyModifiers None = KeyModifiers.None, Shift = KeyModifiers.Shift, Ctrl = KeyModifiers.Control, Alt = KeyModifiers.Alt;
    private const int A = 0x41, C = 0x43, Z = KeyCodes.Z, Backquote = 0xC0;

    private static KeyDecision Press(int key, KeyModifiers modifiers, KeyRoutingState state, bool repeated = false, string? characters = null) =>
        KeyRouter.Decide(key, key == Backquote ? KeyCodes.ScopeSwitchScanCode : 0, modifiers, false, repeated, state, characters);
    private static KeyDecision Pass(KeyCommand command) => KeyDecision.Pass(command);
    private static KeyDecision Take(KeyCommand command, int delta = 0) => KeyDecision.Take(new KeyAction(command) { Delta = delta });
    private static KeyDecision Follow(bool card) => new(false, new(KeyCommand.FollowTyping) { TrackCaret = card });

    public static void Run()
    {
        Group("card keys", Card);
        Group("words, tables and undo", Words);
        Group("pickers and sharing", Pickers);
        Group("source switcher", Switcher);
    }

    private static void Card()
    {
        var idle = new KeyRoutingState();
        Check(Press(A, None, idle) == Follow(false), "typing with nothing open passes the key and schedules a suggestion");
        Check(KeyRouter.Decide(A, 0, None, true, false, new() { Popup = CardPopup.Suggestions }) == KeyDecision.Pass(), "Lasso's own keys pass untouched");
        Check(Press(KeyCodes.Tab, None, new() { IsInserting = true, Popup = CardPopup.Suggestions }) == KeyDecision.Pass(), "every key passes while an insertion is typing");
        Check(Press(KeyCodes.Escape, None, idle) == Pass(KeyCommand.EscapePassed), "Escape with nothing open reaches the host");
        Check(Press(C, Ctrl, idle) == Pass(KeyCommand.Hide), "shortcuts reach the host and close any pending box");

        var open = new KeyRoutingState { Popup = CardPopup.Suggestions, TransientOpen = true };
        Check(Press(KeyCodes.Tab, None, open) == Take(KeyCommand.Activate), "Tab accepts a visible suggestion");
        Check(Press(KeyCodes.Tab, Shift, open) == Pass(KeyCommand.Hide) && Press(KeyCodes.Tab, Ctrl, open) == Pass(KeyCommand.Hide) &&
            Press(KeyCodes.Tab, Alt, open) == Pass(KeyCommand.Hide), "Shift+Tab, Ctrl+Tab and Alt+Tab stay the app's and Windows'");
        Check(Press(KeyCodes.Up, None, open) == Take(KeyCommand.Move, -1) && Press(KeyCodes.Down, None, open) == Take(KeyCommand.Move, 1), "bare arrows move through suggestions");
        Check(Press(KeyCodes.Down, Shift, open) == Pass(KeyCommand.Hide), "Shift+Down selects text instead");
        Check(Press(KeyCodes.Return, Ctrl, open) == Take(KeyCommand.AcceptPlain), "Ctrl+Enter inserts plain text");
        Check(Press(KeyCodes.Return, Ctrl | Shift, open) == Take(KeyCommand.AcceptShared), "Ctrl+Shift+Enter shares");
        Check(Press(KeyCodes.Return, None, open) == Follow(true), "Enter alone belongs to the host");
        Check(Press(KeyCodes.Escape, None, open) == Take(KeyCommand.DismissTransient), "Escape closes the card");
        Check(Press(KeyCodes.Home, None, open) == Take(KeyCommand.FocusOut) && Press(KeyCodes.End, None, open) == Take(KeyCommand.FocusIn), "Home and End move the card's focus");
        Check(Press(KeyCodes.Left, Shift, open) == Follow(true) && Press(KeyCodes.Right, Shift, open) == Follow(true), "Shift+arrows select text even while the card is up");
        Check(Press(KeyCodes.Home, Shift, open) == Follow(true), "Shift+Home still selects to the start");
        Check(Press(KeyCodes.Home, None, idle) == Follow(false) && Press(KeyCodes.End, None, idle) == Follow(false), "with no card, Home and End belong to the host");
        Check(Press(KeyCodes.Home, Ctrl, open) == Pass(KeyCommand.Hide), "Ctrl+Home still goes to the top of the document");
        var confirm = new KeyRoutingState { Popup = CardPopup.ConfirmShare, TransientOpen = true };
        Check(Press(KeyCodes.End, None, confirm) == Follow(true), "the share question leaves End to the host");
        Check(Press(KeyCodes.Return, None, confirm) == Take(KeyCommand.ResolveConfirmation) && Press(KeyCodes.Tab, None, confirm) == Take(KeyCommand.Activate), "Enter and Tab answer the share question");
        var empty = open with { OffersChoices = false };
        Check(Press(KeyCodes.Tab, None, empty) == Follow(true) && Press(KeyCodes.Up, None, empty) == Follow(true) &&
            Press(KeyCodes.Home, None, empty) == Take(KeyCommand.FocusOut), "a card kept empty answers only Home and End");
        var source = open with { CanOpenSource = true };
        Check(Press(KeyCodes.F4, None, source) == Take(KeyCommand.OpenSource) && Press(KeyCodes.F4, None, open) == Follow(true) &&
            Press(KeyCodes.F4, Alt, source) == Pass(KeyCommand.Hide), "F4 opens the source; Alt+F4 still closes the window");
        var writing = new KeyRoutingState { WriterWorking = true };
        Check(Press(KeyCodes.Escape, None, writing) == Take(KeyCommand.StopWriter) && Press(A, None, writing) == KeyDecision.Pass(), "while a writer answers only Escape is Lasso's");
        var prompt = new KeyRoutingState { WriterPromptReady = true };
        Check(Press(KeyCodes.Tab, None, prompt) == Take(KeyCommand.WritePrompt) && Press(KeyCodes.Escape, None, prompt) == Take(KeyCommand.DismissWriterPrompt) &&
            Press(A, None, prompt) == Follow(false), "a ready prompt is written with Tab and put away with Escape");
    }

    private static void Words()
    {
        var table = new KeyRoutingState { Popup = CardPopup.Suggestions, TransientOpen = true, TableNavigable = true };
        KeyDecision Navigate(string direction) => KeyDecision.Take(new KeyAction(KeyCommand.NavigateTable) { Text = direction });
        Check(Press(KeyCodes.End, None, table) == Navigate(KeyRouter.DiveDirection), "End dives into a sheet");
        Check(Press(KeyCodes.Down, None, table) == Take(KeyCommand.Move, 1), "outside a sheet Down still moves through suggestions");
        var browsing = table with { TableBrowsing = true };
        Check(Press(KeyCodes.Down, None, browsing) == Navigate("down") && Press(KeyCodes.PageUp, None, browsing) == Navigate("up") &&
            Press(KeyCodes.Left, None, browsing) == Navigate("left") && Press(KeyCodes.Right, None, browsing) == Navigate("right"), "inside a sheet plain arrows move its cells");
        Check(Press(KeyCodes.Home, None, browsing) == Take(KeyCommand.ReturnFromTable) && Press(KeyCodes.Escape, None, browsing) == Take(KeyCommand.ReturnFromTable), "Home or Escape leaves the sheet");
        Check(Press(KeyCodes.Tab, None, browsing) == Take(KeyCommand.Activate), "Tab inserts the cell reached");

        var line = new KeyRoutingState { Popup = CardPopup.Suggestions, TransientOpen = true, HighlightsLine = true };
        Check(Press(KeyCodes.End, Shift, line) == KeyDecision.Take(new KeyAction(KeyCommand.OpenWords) { Forward = true }) &&
            Press(KeyCodes.Home, Shift, line) == Take(KeyCommand.OpenWords), "Shift+Home and Shift+End open a line's words");
        var choosing = line with { ChoosingWords = true };
        KeyDecision Word(bool forward, bool selecting, bool end = false) => KeyDecision.Take(new KeyAction(KeyCommand.MoveInWords) { Forward = forward, Selecting = selecting, ToEnd = end });
        Check(Press(KeyCodes.Left, None, choosing) == Word(false, false) && Press(KeyCodes.Right, Shift, choosing) == Word(true, true) &&
            Press(KeyCodes.Right, Ctrl | Shift, choosing) == Word(true, true), "among the words arrows move and Shift selects, with or without Ctrl");
        Check(Press(KeyCodes.Home, Shift, choosing) == Word(false, true, true) && Press(KeyCodes.End, Shift, choosing) == Word(true, true, true), "Shift+Home and Shift+End select to the ends");
        Check(Press(KeyCodes.Escape, None, choosing) == Take(KeyCommand.CloseWords), "Escape closes the words, not the card");
        Check(Press(KeyCodes.Home, None, choosing) == Take(KeyCommand.FocusOut) && Press(KeyCodes.Tab, None, choosing) == Take(KeyCommand.Activate), "Home still steps out and Tab inserts the words");

        var inserted = new KeyRoutingState { CanUndoInsertion = true };
        Check(Press(Z, Ctrl, inserted) == Take(KeyCommand.UndoInsertion), "Ctrl+Z takes back what Tab inserted");
        Check(Press(Z, Ctrl | Shift, inserted) == Pass(KeyCommand.Hide) && Press(Z, Ctrl, new()) == Pass(KeyCommand.Hide), "any other undo is the app's");
        var inspecting = new KeyRoutingState { InspectorCanShare = true, TransientOpen = true };
        Check(Press(KeyCodes.Tab, None, inspecting) == Take(KeyCommand.InspectorShare), "Tab on the inspector shares its source");
    }

    private static void Pickers()
    {
        var picking = new KeyRoutingState { PassagePickerOpen = true, Popup = CardPopup.Suggestions, TransientOpen = true };
        Check(Press(KeyCodes.Tab, None, picking) == Take(KeyCommand.PickerInsert) && Press(KeyCodes.Return, None, picking) == Take(KeyCommand.PickerInsert), "Tab in the picker inserts the highlight");
        Check(Press(KeyCodes.Escape, None, picking) == Take(KeyCommand.PickerCancel), "Escape goes back to the card");
        Check(Press(KeyCodes.Return, Ctrl | Shift, picking) == Take(KeyCommand.PickerLink), "Ctrl+Shift+Enter inserts a link");
        Check(Press(KeyCodes.Right, Shift, picking) == KeyDecision.Take(new KeyAction(KeyCommand.PickerMove) { Forward = true, Selecting = true }) &&
            Press(KeyCodes.Down, None, picking) == KeyDecision.Take(new KeyAction(KeyCommand.PickerMove) { Forward = true, ByLine = true }), "arrows move and extend the highlight");
        Check(Press(A, None, picking) == Pass(KeyCommand.PickerTypedOn) && Press(C, Ctrl, picking) == KeyDecision.Pass() &&
            Press(KeyCodes.Tab, Shift, picking) == Pass(KeyCommand.PickerTypedOn), "a letter closes the picker; a shortcut leaves it open");

        var card = new KeyRoutingState { Popup = CardPopup.Suggestions, TransientOpen = true, SheetPickable = true };
        Check(Press(KeyCodes.Down, Alt, card) == Take(KeyCommand.OpenSheetPicker), "Alt+Down opens a sheet suggestion's cells");
        Check(Press(KeyCodes.Tab, None, card) == Take(KeyCommand.Activate) && Press(KeyCodes.Down, None, card) == Take(KeyCommand.Move, 1), "Tab and Down on it work as before");
        Check(Press(KeyCodes.Down, Alt, card with { SheetPickable = false }) == Pass(KeyCommand.Hide), "on any other suggestion Alt+Down is the app's");
        var sheet = new KeyRoutingState { Popup = CardPopup.Suggestions, SheetPickerOpen = true, TransientOpen = true };
        Check(Press(KeyCodes.Tab, None, sheet) == Take(KeyCommand.SheetInsert) && Press(KeyCodes.Escape, None, sheet) == Take(KeyCommand.SheetCancel), "Tab inserts the highlighted cells, Escape goes back");
        Check(Press(Z, Ctrl, sheet) == Take(KeyCommand.SheetUndo) && Press(Z, Ctrl | Shift, sheet) == Take(KeyCommand.SheetRedo), "Ctrl+Z removes the latest highlight");
        Check(Press(KeyCodes.Down, Shift, sheet) == KeyDecision.Take(new KeyAction(KeyCommand.SheetMove) { Rows = 1, Selecting = true }), "Shift+Down extends the latest highlight");
        Check(Press(A, None, sheet) == Pass(KeyCommand.PickerTypedOn) && Press(C, Ctrl, sheet) == KeyDecision.Pass(), "a letter goes on to the app");

        var sharing = new KeyRoutingState { ShareComposerOpen = true, TransientOpen = true, CanUndoInsertion = true, SheetPickerOpen = true };
        Check(Press(KeyCodes.Tab, None, sharing) == Take(KeyCommand.ShareConfirm) && Press(KeyCodes.Return, None, sharing) == Take(KeyCommand.ShareConfirm), "Tab and Enter create the link");
        Check(Press(KeyCodes.Left, None, sharing) == Take(KeyCommand.ShareScope, -1) && Press(KeyCodes.Down, None, sharing) == Take(KeyCommand.ShareScope, 1), "arrows choose how much is shared");
        Check(Press(Z, Ctrl, sharing) == Take(KeyCommand.ShareUndo) && Press(Z, Ctrl | Shift, sharing) == Take(KeyCommand.ShareRedo), "Ctrl+Z undoes a redaction, not the last insertion");
        Check(Press(KeyCodes.Escape, None, sharing) == Take(KeyCommand.DismissTransient) && Press(C, Ctrl, sharing) == KeyDecision.Pass(), "Escape closes the share options");
        Check(Press(KeyCodes.Down, None, new() { SourceChooserVisible = true, TransientOpen = true }) == KeyDecision.Pass(), "the source chooser keeps its own keys");
    }

    private static void Switcher()
    {
        var ready = new KeyRoutingState { ScopeSwitchAvailable = true };
        Check(Press(Backquote, Alt, ready) == Take(KeyCommand.OpenScopeSwitcher) && Press(Backquote, Alt | Shift, ready) == Take(KeyCommand.OpenScopeSwitcher), "Alt+` opens the switcher");
        Check(Press(Backquote, Alt, ready with { Popup = CardPopup.Suggestions }) == Take(KeyCommand.OpenScopeSwitcher), "over a card too");
        Check(Press(Backquote, Alt, new()) == Pass(KeyCommand.Hide) && Press(Backquote, Alt | Ctrl, ready) == Pass(KeyCommand.Hide) &&
            Press(Backquote, None, ready) == Follow(false), "otherwise ` is the app's");
        Check(Press(KeyCodes.Tab, Alt, ready) == Pass(KeyCommand.Hide), "Alt+Tab is always Windows'");
        foreach (var busy in new[] { ready with { PassagePickerOpen = true }, ready with { SheetPickerOpen = true }, ready with { ShareComposerOpen = true } })
            Check(Press(Backquote, Alt, busy).Action.Command != KeyCommand.OpenScopeSwitcher, "a picker or the share options keep their keys");

        var open = new KeyRoutingState { ScopeSwitcherOpen = true, ScopeSwitchAvailable = true };
        Check(Press(KeyCodes.Right, None, open) == Take(KeyCommand.ScopeMove, 1) && Press(KeyCodes.Up, None, open) == Take(KeyCommand.ScopeMove, -1), "arrows roll to the next folder");
        Check(Press(KeyCodes.Tab, None, open) == Take(KeyCommand.ScopeRow, 1) && Press(Backquote, Alt, open) == Take(KeyCommand.ScopeRow, 1) &&
            Press(KeyCodes.Tab, Shift, open) == Take(KeyCommand.ScopeRow, -1), "Tab switches between the folders and the writers");
        Check(Press(KeyCodes.Return, None, open) == Take(KeyCommand.ScopeChoose) && Press(KeyCodes.Escape, None, open) == Take(KeyCommand.ScopeCancel), "Enter keeps the folder, Escape leaves the choice");
        Check(Press(A, None, open) == Pass(KeyCommand.ScopeTypedOn) && Press(C, Ctrl, open) == Pass(KeyCommand.ScopeCancel) && Press(KeyCodes.Tab, Alt, open) == Pass(KeyCommand.ScopeCancel), "anything else closes the switcher and goes on");
        Check(Press(Backquote, Alt, open, repeated: true) == Take(KeyCommand.ScopeHold) && Press(KeyCodes.Tab, None, open, repeated: true) == Take(KeyCommand.ScopeHold), "holding opens the list");
        var listing = open with { ScopeListOpen = true };
        Check(Press(A, None, listing, characters: "f") == KeyDecision.Take(new KeyAction(KeyCommand.ScopeFilterAppend) { Text = "f" }) &&
            Press(KeyCodes.Back, None, listing) == Take(KeyCommand.ScopeFilterBackspace) && Press(A, None, listing) == Pass(KeyCommand.ScopeTypedOn), "typing filters the open list");

        var many = Enumerable.Range(1, 12).Select(i => new ScopeEntry($"f{i}", $"Folder {i}", "folder")).ToArray();
        ScopeEntry finance = new("p1", "Finance", "folder"), plans = new("p2", "Plans", "folder"), mail = new("p3", "Outlook", "mail");
        var scope = new SourceScope();
        Check(scope.Chosen == ScopeEntry.All && scope.Entries.Count == 1 && scope.FilteredIndexes().Count == 1, "with no folders the switcher offers All alone");
        scope.Update([finance, plans, mail, finance]);
        Check(scope.Entries.SequenceEqual([ScopeEntry.All, finance, plans, mail]), "All first, then each folder once");
        Check(scope.Index(0, 1) == 1 && scope.Index(3, 1) == 0 && scope.Index(0, -1) == 3, "rolling goes round both ways");
        Check(scope.Choose(2) && scope.Chosen == plans && scope.ChosenIndex == 2 && !scope.Choose(2) && !scope.Choose(9), "Enter on a folder chooses it");
        Check(!scope.Update([finance, plans]) && scope.Chosen == plans && scope.Update([finance, mail]) && scope.Chosen == ScopeEntry.All, "a chosen folder switched off goes back to All");
        var crowded = new SourceScope();
        crowded.Update(many.Take(10), new Dictionary<string, int> { ["f9"] = 4, ["f2"] = 7 });
        Check(crowded.FilteredIndexes().SequenceEqual(Enumerable.Range(0, 11)) && !crowded.ListIsTrimmed, "ten folders keep the menu's order");
        crowded.Update(many, new Dictionary<string, int> { ["f9"] = 4, ["f2"] = 7, ["f12"] = 9, ["f5"] = 4, ["f7"] = 1, ["f3"] = 2 });
        Check(crowded.FilteredIndexes().Take(6).SequenceEqual([0, 12, 2, 5, 9, 3]) && crowded.FilteredIndexes().Count == 13 && crowded.ListIsTrimmed, "past ten, the most used come first");
        Check(crowded.FilteredIndexes("folder 12").SequenceEqual([12]), "typing finds any folder");
    }
}
