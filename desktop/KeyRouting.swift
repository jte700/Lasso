//  The keyboard tap, kept off the main thread.
//
//  A session event tap holds every keystroke in every app until its callback
//  returns. The callback therefore runs on its own thread and only reads a
//  snapshot the main thread publishes; it never waits for the main thread,
//  where Accessibility reads of a slow host could otherwise stall all typing
//  until macOS disables the tap. Anything the key should do inside Lasso is
//  handed to the main thread afterwards.

import Cocoa

/// What the main thread last showed, which is all a keystroke is routed on.
struct KeyRoutingState: Equatable {
    enum Popup: Equatable { case hidden, suggestions, confirmShare, message }

    var isInserting = false
    /// A Lasso surface that Escape closes is open.
    var transientOpen = false
    var sourceChooserVisible = false
    /// The share options are open, in the suggestion popup or the source inspector.
    var shareComposerOpen = false
    /// The passage picker is open over the card, and takes Tab, Escape and the arrows.
    var passagePickerOpen = false
    /// The source inspector shows a source its Share Link can share.
    var inspectorCanShare = false
    var popup: Popup = .hidden
    /// The card lists something to accept. One kept empty after a move only
    /// answers fn+Left and fn+Right.
    var offersChoices = true
    /// The highlighted row is a line whose words ⇧fn+Left and ⇧fn+Right open.
    var highlightsLine = false
    /// The card shows a line's words, which take the arrows.
    var choosingWords = false
    /// Lasso's last Tab or inserted link is the last change in the field, so
    /// ⌘Z takes it back.
    var canUndoInsertion = false
    var tableNavigable = false
    var tableBrowsing = false
    /// The highlighted suggestion is a spreadsheet's or CSV's, which fn+Tab opens in the sheet picker.
    var sheetPickable = false
    /// The sheet picker is open over the card, and takes Tab, Escape, ⌘Z and the arrows.
    var sheetPickerOpen = false
    /// The ⌥Tab switcher is open, and takes Tab, the arrows, Return and Escape.
    var scopeSwitcherOpen = false
    /// The switcher shows its list of folders, held open by ⌥Tab, where ↑ and ↓ move.
    var scopeListOpen = false
    /// ⌥Tab opens the switcher: suggestions are on, a folder is switched on,
    /// and the app is not one Lasso stays quiet in.
    var scopeSwitchAvailable = false
    /// The pill by the caret offers a backslash prompt to the chosen AI writer: Tab hands it over.
    var writerPromptReady = false
    /// An AI writer is answering into the field, and Escape stops it.
    var writerWorking = false
}

/// Work a keystroke asks of the main thread.
enum KeyAction: Equatable {
    case dismissTransient
    case escapePassed
    case hide
    case followTyping(trackCaret: Bool)
    case activate
    case acceptPlain
    case acceptShared
    case resolveConfirmation
    case move(Int)
    case shareConfirm
    case shareScope(Int)
    case inspectorShare
    case navigateTable(String)
    case returnFromTable
    case focusOut
    case focusIn
    case shareUndo
    case shareRedo
    case undoInsertion
    /// ⇧fn+Left or ⇧fn+Right on a highlighted line: its words, every one
    /// selected, with the selection's start or end to move.
    case openWords(movingStart: Bool)
    /// An arrow among a line's words.
    case moveInWords(forward: Bool, selecting: Bool, toEnd: Bool)
    /// Escape among a line's words goes back to the card's list.
    case closeWords
    /// Tab, Return or ⌘Return in the passage picker: the highlighted words.
    case pickerInsert
    /// ⇧⌘Return in the passage picker: the highlighted words as a share link.
    case pickerLink
    /// An arrow in the passage picker moves or, with ⇧, extends the highlight.
    case pickerMove(forward: Bool, byLine: Bool, extending: Bool)
    /// Escape in the passage picker goes back to the card.
    case pickerCancel
    /// A key typed into the app while the picker is open closes it, and the key goes on to the app.
    case pickerTypedOn
    /// fn+Tab on a spreadsheet's or CSV's suggestion: its sheet, to highlight cells from.
    case openSheetPicker
    /// Tab or Return in the sheet picker: the highlighted cells.
    case sheetInsert
    /// Escape in the sheet picker goes back to the card.
    case sheetCancel
    /// ⌘Z in the sheet picker takes back the latest highlight, and ⇧⌘Z brings it back.
    case sheetUndo
    case sheetRedo
    /// An arrow in the sheet picker moves the latest highlight a cell or, with ⇧, widens it.
    case sheetMove(columns: Int, rows: Int, extending: Bool)
    /// ⌥Tab: the switcher opens on the folder suggestions come from now.
    case openScopeSwitcher
    /// Tab or ⌥Tab in the switcher rolls its row to the next folder or writer, ⇧Tab to the one before.
    case scopeMove(Int)
    /// ↓ in the switcher shows who writes a prompt; ↑ goes back to where suggestions come from.
    case scopeRow(Int)
    /// ⌥Tab held down: the switcher shows its folders as a list instead of rolling through them.
    case scopeHold
    /// Return in the switcher keeps the folder it shows.
    case scopeChoose
    /// Escape, or a shortcut, closes the switcher and leaves the choice as it was.
    case scopeCancel
    /// A key typed into the app while the switcher is open closes it, and the key goes on to the app.
    case scopeTypedOn
    /// Typing while the ⌥Tab folder list is open filters the list in place.
    case scopeFilterAppend(String)
    /// Backspace while the ⌥Tab folder list is open deletes the last filter character.
    case scopeFilterBackspace
    /// Tab on a backslash prompt: it is erased and the chosen writer answers in its place.
    case writePrompt
    /// Escape on a backslash prompt: the pill stays away for the rest of the sentence.
    case dismissWriterPrompt
    /// Escape while a writer is answering stops it; what it has written stays.
    case stopWriter
}

enum KeyDecision: Equatable {
    case pass(KeyAction?)
    case swallow(KeyAction)
}

enum KeyRouter {
    private static let tab: Int64 = 48, returnKey: Int64 = 36, enter: Int64 = 76, escape: Int64 = 53, deleteKey: Int64 = 51
    private static let z: Int64 = 6
    private static let left: Int64 = 123, right: Int64 = 124, down: Int64 = 125, up: Int64 = 126
    /// What macOS sends for fn+← and fn+→ (and a full keyboard's own Home and End keys).
    private static let home: Int64 = 115, end: Int64 = 119
    /// What macOS sends for fn+↑ and fn+↓.
    private static let pageUp: Int64 = 116, pageDown: Int64 = 121
    /// The table move that dives into a sheet without moving from where the suggestion is.
    static let diveDirection = "here"
    /// ⌥Tab opens the switcher: Tab accepts a suggestion, ⌥Tab chooses where they come from.
    static let scopeSwitchKey: Int64 = tab

    /// `repeated` is a key held down, which macOS sends again and again.
    static func decide(keyCode: Int64, flags: CGEventFlags, synthetic: Bool, repeated: Bool = false,
                       state: KeyRoutingState, characters: String? = nil) -> KeyDecision {
        // Our own synthesized keys are not the user typing.
        if synthetic || state.isInserting { return .pass(nil) }
        // While a writer answers, its words are the only thing Lasso does in the field:
        // Escape stops it, and every other key is the app's, with no card following it.
        if state.writerWorking {
            let bare = flags.intersection([.maskShift, .maskCommand, .maskControl, .maskAlternate]).isEmpty
            return keyCode == escape && bare ? .swallow(.stopWriter) : .pass(nil)
        }
        if state.scopeSwitcherOpen {
            return scopeDecision(keyCode, flags: flags, repeated: repeated, listing: state.scopeListOpen, characters: characters)
        }
        if state.scopeSwitchAvailable, keyCode == scopeSwitchKey, flags.contains(.maskAlternate),
           flags.intersection([.maskCommand, .maskControl]).isEmpty,
           !state.passagePickerOpen, !state.sheetPickerOpen, !state.shareComposerOpen, !state.sourceChooserVisible {
            return .swallow(.openScopeSwitcher)
        }
        // A prompt's pill takes Tab and Escape as a card would; anything else is typed on into the prompt.
        // fn+Tab stays the sheet picker's, and an open picker keeps its keys.
        if state.writerPromptReady, !state.passagePickerOpen, !state.sheetPickerOpen, !state.shareComposerOpen,
           !state.sourceChooserVisible,
           flags.intersection([.maskShift, .maskCommand, .maskControl, .maskAlternate, .maskSecondaryFn]).isEmpty {
            if keyCode == tab { return .swallow(.writePrompt) }
            if keyCode == escape { return .swallow(.dismissWriterPrompt) }
        }
        if state.passagePickerOpen, !state.shareComposerOpen { return pickerDecision(keyCode, flags: flags) }
        if state.sheetPickerOpen, !state.shareComposerOpen { return sheetPickerDecision(keyCode, flags: flags) }
        let commandLike = !flags.intersection([.maskCommand, .maskControl, .maskAlternate]).isEmpty
        let choosingWords = state.choosingWords && state.popup == .suggestions
            && !state.sourceChooserVisible && !state.shareComposerOpen
        // Escape among a line's words goes back to the list; a second closes the card.
        if choosingWords, keyCode == escape, !commandLike { return .swallow(.closeWords) }
        if keyCode == escape, !commandLike, state.tableBrowsing,
           !state.sourceChooserVisible, !state.shareComposerOpen, state.popup == .suggestions {
            return .swallow(.returnFromTable)
        }
        if keyCode == escape, !commandLike, state.transientOpen { return .swallow(.dismissTransient) }
        // Native search controls own their keystrokes while the picker is open.
        if state.sourceChooserVisible { return .pass(nil) }
        // The share options take their keys from whichever app has focus.
        if state.shareComposerOpen { return shareDecision(keyCode, flags: flags, commandLike: commandLike) }
        // ⌘Z right after a Tab or an inserted link takes it back, whether or
        // not the host's own undo would. Lasso hands it on if it cannot.
        if state.canUndoInsertion, keyCode == z, flags.contains(.maskCommand),
           flags.intersection([.maskShift, .maskControl, .maskAlternate]).isEmpty {
            return .swallow(.undoInsertion)
        }
        // Escape with nothing open belongs to the host, and must not schedule
        // a new prediction that would reopen the just-dismissed menu.
        if keyCode == escape { return .pass(.escapePassed) }

        // Shift+Tab leaves the field, Control+Tab switches tabs, and modified
        // arrows move or select text. Only the bare keys belong to the box.
        let chord = !flags.intersection([.maskShift, .maskCommand, .maskControl, .maskAlternate]).isEmpty
        // Inside a sheet the bare arrows (and fn+Up and fn+Down, which macOS
        // sends as Page Up and Page Down) move a cell at a time, and fn+Right
        // or fn+Left goes back out to the suggestions.
        if state.popup == .suggestions, state.tableNavigable, state.tableBrowsing, !chord, !choosingWords {
            switch keyCode {
            case left: return .swallow(.navigateTable("left"))
            case right: return .swallow(.navigateTable("right"))
            case up, pageUp: return .swallow(.navigateTable("up"))
            case down, pageDown: return .swallow(.navigateTable("down"))
            case home, end: return .swallow(.returnFromTable)
            default: break
            }
        }
        // fn+Right on a sheet's suggestion dives in at the cell it names, or
        // at the top-left cell when it names the whole file.
        if state.popup == .suggestions, state.tableNavigable, !state.tableBrowsing, !chord, !choosingWords,
           keyCode == end {
            return .swallow(.navigateTable(KeyRouter.diveDirection))
        }
        if choosingWords, let decision = wordsDecision(keyCode, flags: flags) { return decision }
        // ⇧fn+Left and ⇧fn+Right open a highlighted line's words. On any other
        // row they still select to the start or end in the host.
        if state.popup == .suggestions, state.offersChoices, state.highlightsLine, !choosingWords,
           keyCode == home || keyCode == end, flags.contains(.maskShift),
           flags.intersection([.maskCommand, .maskControl, .maskAlternate]).isEmpty {
            return .swallow(.openWords(movingStart: keyCode == home))
        }
        // fn+Right narrows the card's focus a level and fn+Left steps back
        // one. While the card is up they never reach the host, so at the top
        // or the bottom they do nothing rather than move the caret.
        if state.popup == .suggestions, !chord {
            if keyCode == home { return .swallow(.focusOut) }
            if keyCode == end { return .swallow(.focusIn) }
        }
        if (state.popup == .suggestions && state.offersChoices) || state.popup == .confirmShare {
            switch keyCode {
            case tab where chord, down where chord, up where chord:
                return .pass(.hide)
            case tab:
                // fn+Tab opens a sheet's cells to highlight; on anything else it is Tab.
                if state.sheetPickable, flags.contains(.maskSecondaryFn), state.popup == .suggestions {
                    return .swallow(.openSheetPicker)
                }
                return .swallow(.activate)
            case returnKey, enter:
                if flags.contains(.maskCommand) {
                    return .swallow(flags.contains(.maskShift) ? .acceptShared : .acceptPlain)
                }
                if state.popup == .confirmShare { return .swallow(.resolveConfirmation) }
            case up:
                return .swallow(.move(-1))
            case down:
                return .swallow(.move(1))
            default:
                break
            }
        }
        // Tab is the inspector's Share Link, wherever the person was typing.
        if state.inspectorCanShare, keyCode == tab, !chord { return .swallow(.inspectorShare) }
        // Other modifier chords are shortcuts, not typing.
        if flags.contains(.maskCommand) || flags.contains(.maskControl) { return .pass(.hide) }
        // The debounce only fires once typing pauses, so an open box is moved
        // on every key instead; otherwise it lags behind continuous typing.
        return .pass(.followTyping(trackCaret: state.popup != .hidden))
    }

    /// Among a line's words the arrows are a text field's, a word at a time,
    /// with or without Option: ⇧ selects, and ⌘ (or ⇧fn) goes to the start or
    /// end. fn+Left and fn+Right keep their meaning on the card, and Control
    /// arrows belong to macOS.
    private static func wordsDecision(_ keyCode: Int64, flags: CGEventFlags) -> KeyDecision? {
        guard !flags.contains(.maskControl) else { return nil }
        let selecting = flags.contains(.maskShift)
        switch keyCode {
        case left, right:
            return .swallow(.moveInWords(forward: keyCode == right, selecting: selecting,
                                         toEnd: flags.contains(.maskCommand)))
        case home where selecting, end where selecting:
            return .swallow(.moveInWords(forward: keyCode == end, selecting: true, toEnd: true))
        default:
            return nil
        }
    }

    /// The passage picker keeps the writer's app focused, so its keys come
    /// through here: Tab inserts, Escape goes back, the arrows change the
    /// highlight. Shortcuts stay the app's; anything typed closes the picker.
    private static func pickerDecision(_ keyCode: Int64, flags: CGEventFlags) -> KeyDecision {
        let command = flags.contains(.maskCommand)
        let shift = flags.contains(.maskShift)
        let otherChord = !flags.intersection([.maskControl, .maskAlternate]).isEmpty
        switch keyCode {
        case escape where !command && !otherChord:
            return .swallow(.pickerCancel)
        case tab where !command && !otherChord && !shift:
            return .swallow(.pickerInsert)
        case returnKey, enter:
            if command && shift { return .swallow(.pickerLink) }
            if !otherChord { return .swallow(.pickerInsert) }
            return .pass(nil)
        case left, right, up, down:
            guard !command, !flags.contains(.maskControl) else { return .pass(nil) }
            return .swallow(.pickerMove(forward: keyCode == right || keyCode == down,
                                        byLine: keyCode == up || keyCode == down, extending: shift))
        default:
            if command || flags.contains(.maskControl) { return .pass(nil) }
            return .pass(.pickerTypedOn)
        }
    }

    /// The sheet picker keeps the writer's app focused too: Tab inserts, Escape
    /// goes back, ⌘Z and ⇧⌘Z step through the highlights, and the arrows move
    /// or widen the latest. Other shortcuts stay the app's; typing closes it.
    private static func sheetPickerDecision(_ keyCode: Int64, flags: CGEventFlags) -> KeyDecision {
        let command = flags.contains(.maskCommand)
        let shift = flags.contains(.maskShift)
        let otherChord = !flags.intersection([.maskControl, .maskAlternate]).isEmpty
        switch keyCode {
        case escape where !command && !otherChord:
            return .swallow(.sheetCancel)
        case tab where !command && !otherChord && !shift, returnKey where !otherChord, enter where !otherChord:
            return .swallow(.sheetInsert)
        case z where command && !otherChord:
            return .swallow(shift ? .sheetRedo : .sheetUndo)
        case left, right, up, down:
            guard !command, !otherChord else { return .pass(nil) }
            let columns = keyCode == left ? -1 : keyCode == right ? 1 : 0
            let rows = keyCode == up ? -1 : keyCode == down ? 1 : 0
            return .swallow(.sheetMove(columns: columns, rows: rows, extending: shift))
        default:
            if command || flags.contains(.maskControl) { return .pass(nil) }
            return .pass(.pickerTypedOn)
        }
    }

    /// The switcher keeps the writer's app focused, so its keys come through
    /// here: Tab rolls its row on and ⇧Tab back, ↓ shows the row that chooses
    /// who writes a prompt and ↑ the row of folders again, Return keeps what
    /// both rows show and Escape what was chosen before. Tab held down shows
    /// the folders as a list, where ↑ and ↓ move instead. Shortcuts stay the
    /// app's; anything typed closes the switcher and goes on to the app.
    private static func scopeDecision(_ keyCode: Int64, flags: CGEventFlags, repeated: Bool, listing: Bool,
                                      characters: String?) -> KeyDecision {
        if flags.contains(.maskCommand) || flags.contains(.maskControl) { return .pass(.scopeCancel) }
        switch keyCode {
        // Tab goes between the folders and the writers, and the arrows choose along either.
        // A Tab held repeats nothing, so the rows never flicker; on the folders it grows the list.
        case tab where repeated: return .swallow(.scopeHold)
        case tab: return .swallow(.scopeRow(flags.contains(.maskShift) ? -1 : 1))
        case right, down: return .swallow(.scopeMove(1))
        case left, up: return .swallow(.scopeMove(-1))
        case returnKey, enter: return .swallow(.scopeChoose)
        case escape: return .swallow(.scopeCancel)
        case deleteKey where listing && !flags.contains(.maskAlternate):
            return .swallow(.scopeFilterBackspace)
        default:
            if listing, !flags.contains(.maskAlternate), let text = characters, !text.isEmpty,
               text.unicodeScalars.allSatisfy({ !CharacterSet.controlCharacters.contains($0) }) {
                return .swallow(.scopeFilterAppend(text))
            }
            return .pass(.scopeTypedOn)
        }
    }

    private static func shareDecision(_ keyCode: Int64, flags: CGEventFlags, commandLike: Bool) -> KeyDecision {
        // ⌘Z and ⇧⌘Z step through the masks, marks or chosen excerpt, never
        // the document behind them.
        if keyCode == z, flags.contains(.maskCommand), flags.intersection([.maskControl, .maskAlternate]).isEmpty {
            return .swallow(flags.contains(.maskShift) ? .shareRedo : .shareUndo)
        }
        guard !commandLike else { return .pass(nil) }
        switch keyCode {
        case tab where flags.contains(.maskShift): return .pass(nil)
        case tab, returnKey, enter: return .swallow(.shareConfirm)
        case left, up: return .swallow(.shareScope(-1))
        case right, down: return .swallow(.shareScope(1))
        default: return .pass(nil)
        }
    }
}

/// The routing snapshot, written on the main thread and read on the tap's.
final class KeyRoutingStateBox {
    private let lock = NSLock()
    private var state = KeyRoutingState()

    var value: KeyRoutingState {
        get { lock.lock(); defer { lock.unlock() }; return state }
        set { lock.lock(); state = newValue; lock.unlock() }
    }
}

/// Owns the CGEvent tap and the thread its run loop runs on. Started once and
/// stopped once; enabling suggestions again creates a new tap.
final class KeyEventTap {
    let state = KeyRoutingStateBox()
    /// Runs on the main thread for every key that asks something of Lasso.
    private let perform: (KeyAction) -> Void
    /// Runs on the main thread once, when the first key arrives.
    private let onFirstKey: () -> Void
    /// Runs on the main thread when a key that starts Dictation is pressed.
    private let onDictationShortcut: () -> Void
    /// Runs on the main thread for every non-synthetic key passed to the host,
    /// so highlights stay in sync even without Input Monitoring permission.
    /// The characters are what the key types (ShadowText.swift).
    private let onHostKey: (Int64, CGEventFlags, String?) -> Void
    /// Set before the tap thread starts and never replaced, so the callback
    /// can read it without a lock.
    private var port: CFMachPort?
    private var source: CFRunLoopSource?
    private var runLoop: CFRunLoop?
    /// Touched only on the tap thread.
    private var sawKey = false

    init(perform: @escaping (KeyAction) -> Void, onFirstKey: @escaping () -> Void,
         onDictationShortcut: @escaping () -> Void = {},
         onHostKey: @escaping (Int64, CGEventFlags, String?) -> Void = { _, _, _ in }) {
        self.perform = perform
        self.onFirstKey = onFirstKey
        self.onDictationShortcut = onDictationShortcut
        self.onHostKey = onHostKey
    }

    /// False when macOS refused the tap, which means Input Monitoring is missing.
    func start() -> Bool {
        guard port == nil else { return false }
        let mask = CGEventMask(1 << CGEventType.keyDown.rawValue)
        guard let created = CGEvent.tapCreate(
            tap: .cgSessionEventTap, place: .headInsertEventTap, options: .defaultTap,
            eventsOfInterest: mask,
            callback: { _, type, event, refcon in
                guard let refcon else { return Unmanaged.passUnretained(event) }
                return Unmanaged<KeyEventTap>.fromOpaque(refcon).takeUnretainedValue().handle(type, event)
            },
            userInfo: Unmanaged.passUnretained(self).toOpaque()) else { return false }
        port = created
        let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, created, 0)
        self.source = source
        let ready = DispatchSemaphore(value: 0)
        // The thread keeps the tap alive until its run loop returns, so a key
        // still being routed while the tap stops never outlives its owner.
        let thread = Thread { [self] in
            let loop = CFRunLoopGetCurrent()
            runLoop = loop
            CFRunLoopAddSource(loop, source, .defaultMode)
            CGEvent.tapEnable(tap: created, enable: true)
            ready.signal()
            // Returns once the source is removed or the loop is stopped.
            CFRunLoopRun()
        }
        thread.name = "Lasso keyboard tap"
        thread.qualityOfService = .userInteractive
        thread.start()
        ready.wait()
        return true
    }

    func stop() {
        if let port { CGEvent.tapEnable(tap: port, enable: false) }
        if let runLoop, let source {
            CFRunLoopRemoveSource(runLoop, source, .defaultMode)
            CFRunLoopStop(runLoop)
        }
        if let port { CFMachPortInvalidate(port) }
    }

    /// Runs on the tap thread. Reads the snapshot and returns at once.
    private func handle(_ type: CGEventType, _ event: CGEvent) -> Unmanaged<CGEvent>? {
        if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
            if let port { CGEvent.tapEnable(tap: port, enable: true) }
            return Unmanaged.passUnretained(event)
        }
        let synthetic = event.getIntegerValueField(.eventSourceUserData) == SyntheticKeyboard.marker
        guard type == .keyDown else { return Unmanaged.passUnretained(event) }
        if !sawKey {
            sawKey = true
            DispatchQueue.main.async(execute: onFirstKey)
        }
        let keyCode = event.getIntegerValueField(.keyboardEventKeycode)
        if !synthetic, DictationShortcut.isShortcut(keyCode, flags: event.flags) {
            DispatchQueue.main.async(execute: onDictationShortcut)
        }
        let repeated = event.getIntegerValueField(.keyboardEventAutorepeat) != 0
        let snapshot = state.value
        // The switcher's list filters on the characters typed; the host's keys are typed with them.
        let listing = snapshot.scopeSwitcherOpen && snapshot.scopeListOpen
        var characters: String?
        if !synthetic || listing {
            var length = 0
            var buffer = [UniChar](repeating: 0, count: 4)
            event.keyboardGetUnicodeString(maxStringLength: 4, actualStringLength: &length, unicodeString: &buffer)
            characters = String(utf16CodeUnits: buffer, count: length)
        }
        let decision = KeyRouter.decide(
            keyCode: keyCode, flags: event.flags, synthetic: synthetic, repeated: repeated,
            state: snapshot, characters: listing && characters?.isEmpty == false ? characters : nil)
        switch decision {
        case .pass(let action):
            if !synthetic {
                let flags = event.flags
                DispatchQueue.main.async { [onHostKey] in onHostKey(keyCode, flags, characters) }
            }
            if let action { DispatchQueue.main.async { [perform] in perform(action) } }
            return Unmanaged.passUnretained(event)
        case .swallow(let action):
            DispatchQueue.main.async { [perform] in perform(action) }
            return nil
        }
    }
}
