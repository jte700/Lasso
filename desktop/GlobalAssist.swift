//  System-wide predictive provenance.
//
//  Watches typing in any application, reads the text around the caret through
//  the Accessibility API, asks the local Lasso server for source-backed
//  suggestions, and draws a native source suggestion panel next to the caret.
//  Tab inserts the suggestion into whatever app is focused.
//
//  Requires Accessibility and Input Monitoring permission. Nothing is captured
//  or stored: the focused text window is sent only to 127.0.0.1 and discarded.
//  Accepted source identities and deliberate opens are recorded locally for ranking.
//
//  GlobalAssistant is split by concern. This file holds its state, lifecycle
//  and key handling; the extensions beside it ask the server and read its
//  answer (+Prediction), load the selected row's preview and open its source
//  (+Preview), position and show the panel and its messages (+Panel), insert
//  or share what Tab accepted (+Insertion), and check it all (+Regressions).

import Cocoa
import ApplicationServices

final class GlobalAssistant {
    static let shared = GlobalAssistant()

    private init() {
        LassoTransientUI.shared.register(self, priority: 70,
            // Only a box on screen counts. A pending prediction, or a host being
            // tracked for one, is not open: claiming it would swallow Escape in
            // vim, dialogs and search fields. Among a line's words the keyboard
            // tap takes Escape back to the list, and the card stays open.
            isOpen: { [weak self] in self?.panel?.isVisible == true && self?.view.wordChoice == nil },
            dismiss: { [weak self] in self?.dismissForEscape() })
        LassoTransientUI.shared.start()
    }

    var serverURL: URL?
    var projectIds: [String] = []
    /// The folder suggestions come from alone, chosen with ⌥Tab, or All.
    var sourceScope = SourceScope()
    /// The AI writer chosen on ⌥Tab's second row, and a backslash prompt it is offered or answering.
    var writer = WriterState()
    /// Waiting for a pause in the typing, for the tip about writing with AI (GlobalAssistant+FeatureTips.swift).
    var tipPause: DispatchWorkItem?
    var workspaceRevision = ""
    var isEnabled = false

    /// The menu and retrieval share the server's persisted active directory set.
    func updateWorkspace(projectIds: [String], revision: String) {
        let updated = Array(Set(projectIds)).sorted()
        guard updated != self.projectIds || revision != workspaceRevision else { return }
        dismiss()
        self.projectIds = updated
        workspaceRevision = revision
        linkedSources.keep(projectIds: updated)
        if isEnabled, !updated.isEmpty { scheduleRefresh() }
    }

    /// Pause retrieval immediately while the directory selection is changing.
    func suspendWorkspace() {
        dismiss()
        projectIds = []
    }

    private var keyTap: KeyEventTap?
    /// Publishes the routing snapshot whenever the main thread goes idle.
    private var routingObserver: CFRunLoopObserver?
    private var terminationObserver: NSObjectProtocol?
    var panel: NSPanel?
    var view = AssistBoxView()
    var debounce: Timer?
    /// When the field is read after keys: a short wait after each, never more than a burst's cap.
    var readAfterKeys = CaretFollowTiming(settle: GlobalAssistant.typingSettleTime, cap: GlobalAssistant.longestTypingWait)
    /// Each key's wait for the card, step by step (KeystrokeTiming.swift), and the newest read it follows.
    var keystrokeTiming = KeystrokeTiming()
    var timedRead: Int?
    var latencyByApp: [String: LatencySummary] = [:]
    /// The field as every key so far should have left it, and when that was
    /// last known (GlobalAssistant+Shadow.swift); what the latest key typed;
    /// the keys passed to the app, and when the last was; and the field
    /// asked about ahead of its read, whose read need not ask again.
    var knownField: (field: CaretContext, at: Date)?
    var typedEdit: ShadowText.Edit?
    var hostKeys = 0
    var lastHostKeyAt = Date.distantPast
    var askedAhead: CaretContext?
    var request: URLSessionDataTask?
    /// The request in flight, and when it began. Keys typed meanwhile leave it
    /// running for a moment, since its answer can still fit the words typed on.
    var requestSerial = 0
    var requestStartedAt = Date.distantPast
    /// A newer read waits for the answer in flight, then asks about the field as it is by then.
    var askAfterAnswer = false
    /// The field as most recently read, even by a read that keys typed since made stale.
    var newestRead: CaretContext?
    /// When the editor was last checked to be the focused one in the window in front.
    var hostCheckedAt = Date.distantPast
    var previewRequest: URLSessionDataTask?
    var previewGeneration = 0
    var previewKey: String?
    var previewCache: [String: AssistDocumentPreview] = [:]
    var previewCacheOrder: [String] = []
    /// Bytes of whole PDFs the cache keeps, newest first, so a PDF seen again
    /// still scrolls. Older ones keep only their page image and load again.
    static let cachedPDFBudget = 64 * 1024 * 1024
    var context: CaretContext?
    /// The query the visible rows answer; `context` may already hold newer typing.
    var displayedPrediction: (context: CaretContext, source: LinkedSourceMemory.Source?, hasRowMates: Bool)?
    var generation = 0
    var feedbackDismissed = false
    /// Escape's hold on the card for the sentence it was pressed in, and the field that sentence is in.
    var escapeQuiet = EscapeQuiet()
    var escapedElement: AXUIElement?
    private var sawEvent = false
    /// The tap exists but no key has arrived for a while. With Input
    /// Monitoring also missing, that means macOS is withholding keystrokes.
    private(set) var isAwaitingInput = false
    var isInserting = false {
        didSet {
            // The field reports the link or undo just written a moment later.
            if !isInserting { markOwnWrite() }
            publishKeyRouting()
        }
    }
    var pendingShare: AssistSuggestion?
    /// The suggestions on the card when one was accepted, kept with the link
    /// it becomes so Change Source can offer them again.
    var offeredAtAcceptance: [AssistSuggestion] = []
    /// Lasso's last verified insertion, while ⌘Z can still take it back.
    var undoableInsertion: AcceptedInsertion? {
        didSet { publishKeyRouting() }
    }
    /// Sources linked in the current surface. Reported to the server so it
    /// can offer their values instead of matching the same phrase.
    var linkedSources = LinkedSourceMemory()
    /// The source the card on screen is focused on, as the server reported it.
    var tableNavigationRequest: URLSessionDataTask?
    var tableNavigationQueue: [String] = []
    var tableNavigationToken = 0
    var tableNavigationOrigin: (suggestions: [AssistSuggestion], selected: Int)?
    var focusedSource: LinkedSourceMemory.Source?
    /// The row the list a focus move asked for opens on.
    var focusLanding: FocusLanding?
    /// The field text the card last answered, so an answer can tell whether typing has moved on since.
    var answeredText: String?
    var linkedContext: String?
    var linkedElement: AXUIElement?
    var flashTimer: Timer?
    static let minimumTypedCharacters = 2
    static let minimumMessageTime: TimeInterval = 0.8
    /// The tap sees a key before the editor does. This is long enough for
    /// most editors to take it before the text is read; a read that is still
    /// early is caught when the answer arrives, and read again.
    static let typingSettleTime: TimeInterval = 0.04
    /// The most a burst of keys may hold the field's read back: without it,
    /// keys closer together than the wait put every read off until a pause.
    static let longestTypingWait: TimeInterval = 0.1
    /// How long an answer may go on being worked out while keys are typed
    /// over it. Answers come back in tens of milliseconds; one slower than
    /// this, as for very large folders, is cancelled by the next key.
    static let answerOutlivesTyping: TimeInterval = 0.3
    /// How long a check that the editor is focused in the window in front
    /// stands for the caret read after a key. The host timer checks in full
    /// every tenth of a second.
    static let hostCheckLife: TimeInterval = 0.3
    /// How many times one keystroke's suggestions are asked for again because
    /// the editor's text moved on while they were found.
    static let maximumRereads = 2
    /// Waits between reads while a just-primed Chromium app builds its tree:
    /// 0.2, 0.5 and 1 s after priming.
    static let primedRereadGaps: [TimeInterval] = [0.2, 0.3, 0.5]
    /// The waits still to come after the latest priming.
    var primedRereads: [TimeInterval] = []
    /// Docs' and Slides' caret is found on screen once it blinks, which it
    /// does not while keys arrive: reads that missed it are tried again.
    static let screenCaretRereads = 3
    static let screenCaretRereadGap: TimeInterval = 0.35
    var screenCaretRereads = (text: "", left: 0)
    private static let restoreWait: TimeInterval = 1
    var messageShownAt = Date.distantPast
    /// The caret read waiting for the app to draw the latest key.
    var caretFollowRead: DispatchWorkItem?
    var caretFollow = CaretFollowTiming()
    var popupHost: AssistPopupHost?
    var popupCaret: CGRect?
    /// Changes whenever the tracked editor changes or tracking stops, so a
    /// caret read for an earlier editor is never applied.
    var hostGeneration = 0
    var hostTimer: Timer?
    var hostObservers: [NSObjectProtocol] = []
    var contextReads = CoalescingGate()
    /// Answers normally come back within a key or two; a list that waits
    /// longer than this while the writer types on is for words behind them.
    static let unansweredListTime: TimeInterval = 0.5
    var typedOverList = UnansweredTyping(limit: unansweredListTime)
    var unansweredListTimer: Timer?
    var rereadsLeft = 0
    var hostReads = CoalescingGate()
    /// The generation a box or message is being measured for, until it shows.
    var measuringFor: Int?
    #if BROWSER_GEOMETRY_TEST
    var regressionPrediction = false
    var regressionAccepted: [String: Any]?
    #endif

    // Dictation writes without keys, so its words are followed through the
    // field's own change reports instead of the keyboard tap.
    let dictation = DictationWatch()
    /// Whether the dictation pill shows (GlobalAssistant+DictationPill.swift).
    var dictationPill = DictationPillSession()
    /// The voice's loudness for the pill's waves, read only while it would show.
    let voiceMeter = VoiceLevelMeter()
    var dictationPillTimer: Timer?
    var dictationPillReading = false
    /// Counts the card's closes and showings, so a close the card is shown
    /// again straight after does not shrink it into the pill.
    var dictationCardClosings = 0
    /// When a key the editor turns into text was last typed. The field's
    /// report of that change is the keyboard's, already followed.
    private var lastTypedAt = Date.distantPast
    /// When the mouse was last pressed in another app. A click moves the caret
    /// or selects without a word being said, so the field after it is where
    /// dictation would start from, never dictation itself.
    private var lastClickAt = Date.distantPast
    private var clickMonitor: Any?
    /// Lasso's own edits change the field too; changes until then are its own.
    private var ownWriteUntil = Date.distantPast
    private var dictationDebounce: Timer?
    /// Reads the focused field while a microphone is live, for hosts such as
    /// Chrome's web editors that do not always report their changes.
    private var dictationPoll: Timer?
    private var dictationReads = CoalescingGate()
    private static let dictationPollTime: TimeInterval = 0.2
    /// The focused field as last read, so a change report that left its text
    /// as it was asks for nothing.
    var lastRead: (element: AXUIElement, text: String, caret: Int)? {
        didSet { lastReadAt = Date() }
    }
    private var lastReadAt = Date.distantPast
    /// Elements whose changes were not the focused field's, until focus moves.
    private var unrelatedElements: [AXUIElement] = []
    /// The card last on screen, kept a moment after it closes: dictation can
    /// briefly write a different word ("tap") before settling on "tab".
    var spokenCard: SpokenCard?
    private var spokenTimer: Timer?
    /// When a spoken "tab" was taken as the key, to log how long writing took.
    var spokenHeardAt: Date?
    private static let keyEchoTime: TimeInterval = 0.6
    private static let ownWriteTime: TimeInterval = 0.6
    /// Web editors report one edit several times in a row; their reports are read once.
    private static let dictationSettleTime: TimeInterval = 0.05
    /// Dictation may still revise the word it just wrote ("tab" → "Tab.").
    /// The field is read again before writing, so this only needs to be long
    /// enough for the revision that comes straight after the word.
    private static let spokenSettleTime: TimeInterval = 0.1
    private static let spokenCardLifetime: TimeInterval = 6

    /// A card as the writer saw it: the text it answered and what Tab would insert.
    struct SpokenCard {
        let context: CaretContext
        let suggestion: AssistSuggestion
        let seen: Date
    }

    var onStateChange: (() -> Void)?
    var onWorkspaceChange: (() -> Void)?
    /// The source inspector, whose Share Link takes Tab while it is open.
    weak var inspector: SourceInspectorPanel?

    // MARK: Lifecycle

    /// Which permission is missing, and whether macOS is holding a stale grant
    /// from an earlier build of the app.
    struct PermissionProblem {
        let service: String          // "Accessibility" or "Input Monitoring"
        let settingsAnchor: String
        let stale: Bool
    }

    private(set) var lastProblem: PermissionProblem?

    @discardableResult
    func enable(requestPermissions: Bool = true) -> String? {
        guard !isEnabled else { return nil }
        let accessibility = AssistPermission.hasAccessibility
        let input = AssistPermission.hasInputMonitoring

        if !accessibility {
            lastProblem = PermissionProblem(service: "Accessibility",
                                            settingsAnchor: "Privacy_Accessibility",
                                            stale: AssistPermission.isListedButUntrusted)
            if requestPermissions { AssistPermission.requestAccessibility() }
            return lastProblem!.stale
                ? "macOS is not granting Lasso Accessibility access. Approval for an earlier build may no longer apply.\n\nAfter installing the current app, open Privacy & Security → Accessibility, remove the old Lasso entry with “−”, then add the current app with “+” and authorize it."
                : "Turn on Lasso under Privacy & Security → Accessibility, then enable this again."
        }
        // Input Monitoring is not always required: a keyboard tap usually works
        // with Accessibility alone. Ask for it only if the tap actually fails.
        lastProblem = nil

        let created = KeyEventTap(
            perform: { [weak self] action in self?.perform(action) },
            onFirstKey: { [weak self] in self?.firstKeyArrived() },
            onDictationShortcut: { [weak self] in self?.dictationShortcutPressed() },
            onHostKey: { [weak self] keyCode, flags, characters in
                DependencyHighlighter.shared.noteHostKey(keyCode: keyCode, flags: flags)
                self?.noteHostKeyTyped(keyCode: keyCode, flags: flags, characters: characters)
            })
        guard created.start() else {
            if !input && requestPermissions { AssistPermission.requestInputMonitoring() }
            lastProblem = PermissionProblem(service: "Input Monitoring",
                                            settingsAnchor: "Privacy_ListenEvent",
                                            stale: false)
            return "The keyboard tap could not be created.\n\nTurn on Lasso under Privacy & Security → Input Monitoring. Approval for an earlier ad-hoc build may no longer apply. If needed, remove the old entry with “−” and add the current app with “+”."
        }

        keyTap = created
        observeMainThreadIdle()
        terminationObserver = NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.didTerminateApplicationNotification, object: nil, queue: .main) { note in
                guard let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication else { return }
                HostAccessibilityMode.shared.forget(pid: app.processIdentifier)
            }
        AssistPermission.rememberTrusted()
        isEnabled = true
        sawEvent = false
        dictation.onValueChange = { [weak self] element in self?.fieldValueChanged(element) }
        dictation.onFocusChange = { [weak self] in self?.unrelatedElements.removeAll() }
        dictation.onListeningChange = { [weak self] in self?.listeningChanged() }
        // Dictation stops when another app comes forward, and so does the pill.
        dictation.onAppChange = { [weak self] in
            self?.escapeQuiet.clear()
            self?.escapedElement = nil
            self?.withdrawWriterPrompt()
            guard NSWorkspace.shared.frontmostApplication?.processIdentifier != ProcessInfo.processInfo.processIdentifier else { return }
            self?.stopDictationPill()
        }
        startVoiceMeter()
        clickMonitor = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] _ in
            self?.lastClickAt = Date()
            self?.escapeQuiet.clear()
            self?.escapedElement = nil
            // A click moves the caret off a prompt the pill was offering.
            self?.withdrawWriterPrompt()
        }
        dictation.start()
        publishKeyRouting()
        // If nothing arrives the tap exists but is not receiving; that is the
        // real signal that Input Monitoring is required.
        DispatchQueue.main.asyncAfter(deadline: .now() + 20) { [weak self] in
            guard let self, self.isEnabled, !self.sawEvent else { return }
            self.isAwaitingInput = true
            self.onStateChange?()
        }
        onStateChange?()
        return nil
    }

    func disable() {
        stopWriter()
        dismiss()
        tipPause?.cancel()
        tipPause = nil
        ScopeSwitcherController.shared.hide()
        dictationPill.stop(at: Date())
        dictationPillTimer?.invalidate()
        dictationPillTimer = nil
        voiceMeter.stop()
        DictationPillController.shared.hide()
        dictation.stop()
        if let clickMonitor { NSEvent.removeMonitor(clickMonitor) }
        clickMonitor = nil
        dictationDebounce?.invalidate()
        dictationDebounce = nil
        dictationPoll?.invalidate()
        dictationPoll = nil
        lastRead = nil
        unrelatedElements = []
        keyTap?.stop()
        keyTap = nil
        if let routingObserver { CFRunLoopRemoveObserver(CFRunLoopGetMain(), routingObserver, .commonModes) }
        routingObserver = nil
        if let terminationObserver { NSWorkspace.shared.notificationCenter.removeObserver(terminationObserver) }
        terminationObserver = nil
        // Queued behind any read still running, so that read cannot prime an
        // app again afterwards. Waited for because this also runs as Lasso
        // quits, but never longer than a hung host could make quitting take.
        let restored = DispatchSemaphore(value: 0)
        AccessibilityWork.queue.async {
            HostAccessibilityMode.shared.restoreAll()
            restored.signal()
        }
        _ = restored.wait(timeout: .now() + Self.restoreWait)
        isEnabled = false
        isAwaitingInput = false
        onStateChange?()
    }

    // MARK: Event handling

    /// Keys are routed on the tap's own thread from this snapshot, so it is
    /// republished after every change the main thread makes. A run loop
    /// observer covers the surfaces this class does not own.
    private func observeMainThreadIdle() {
        guard routingObserver == nil else { return }
        let observer = CFRunLoopObserverCreateWithHandler(
            kCFAllocatorDefault, CFRunLoopActivity.beforeWaiting.rawValue, true, 0) { [weak self] _, _ in
                self?.publishKeyRouting()
            }
        CFRunLoopAddObserver(CFRunLoopGetMain(), observer, .commonModes)
        routingObserver = observer
    }

    func currentKeyRouting() -> KeyRoutingState {
        let popup: KeyRoutingState.Popup
        if panel?.isVisible != true {
            popup = .hidden
        } else {
            switch view.mode {
            case .suggestions: popup = .suggestions
            case .confirmShare: popup = .confirmShare
            case .message: popup = .message
            }
        }
        let composer = ShareComposerController.shared
        return KeyRoutingState(
            isInserting: isInserting,
            transientOpen: LassoTransientUI.shared.hasOpenSurface,
            sourceChooserVisible: SourceChooserController.shared.isVisible,
            shareComposerOpen: composer.isVisible,
            passagePickerOpen: PassagePickerController.shared.isVisible,
            inspectorCanShare: inspector?.canShareFromKeyboard == true,
            popup: popup,
            offersChoices: !view.suggestions.isEmpty,
            highlightsLine: view.mode == .suggestions && currentSuggestion?.offersWords == true,
            choosingWords: view.mode == .suggestions && view.wordChoice != nil,
            canUndoInsertion: undoableInsertion != nil,
            tableNavigable: currentSuggestion?.tableNavigable == true,
            tableBrowsing: tableNavigationOrigin != nil,
            sheetPickable: view.mode == .suggestions && view.wordChoice == nil && currentSuggestion?.sheetPickable == true,
            sheetPickerOpen: SheetPickerController.shared.isVisible,
            scopeSwitcherOpen: ScopeSwitcherController.shared.isOpen,
            scopeListOpen: ScopeSwitcherController.shared.isListing,
            scopeSwitchAvailable: scopeSwitchAvailable,
            writerPromptReady: writerPromptReady, writerWorking: writer.session != nil)
    }

    func publishKeyRouting() {
        keyTap?.state.value = currentKeyRouting()
    }

    private func firstKeyArrived() {
        sawEvent = true
        guard isAwaitingInput else { return }
        isAwaitingInput = false
        onStateChange?()
    }

    /// What a key asked of Lasso, run on the main thread after the tap has
    /// already passed or swallowed it.
    func perform(_ action: KeyAction) {
        switch action {
        case .dismissTransient:
            LassoTransientUI.shared.dismissAll()
        case .escapePassed:
            // Escape in the app ends Dictation too, and the pill goes with it
            // rather than coming back out of a card closing now.
            dictation.endSession()
            stopDictationPill()
            // A prediction or presentation already pending is dropped, so it
            // cannot reopen the menu the user just dismissed.
            if debounce != nil || request != nil || popupHost != nil || measuringFor == generation { dismiss() }
            spokenCard = nil
        case .hide:
            dismiss()
        case .followTyping(let trackCaret):
            lastTypedAt = Date()
            followTextChange(trackCaret: trackCaret, typed: takeTypedEdit())
        case .activate:
            if view.mode == .confirmShare { resolveConfirmation() } else { activateSelection() }
        case .acceptPlain:
            acceptPlain()
        case .acceptShared:
            acceptShared()
        case .resolveConfirmation:
            resolveConfirmation()
        case .move(let delta):
            move(delta)
        case .shareConfirm:
            ShareComposerController.shared.confirm()
        case .shareScope(let delta):
            ShareComposerController.shared.moveScope(delta)
        case .inspectorShare:
            inspector?.shareFromKeyboard()
        case .navigateTable(let direction):
            tableNavigationQueue.append(direction)
            navigateNextTableCell()
        case .returnFromTable:
            returnFromTable()
        case .focusOut:
            // fn+Left and fn+Right keep their meaning among a line's words.
            view.wordChoice = nil
            stepBack()
        case .focusIn:
            view.wordChoice = nil
            narrowFocus()
        case .shareUndo:
            ShareComposerController.shared.undoEdit()
        case .shareRedo:
            ShareComposerController.shared.redoEdit()
        case .undoInsertion:
            undoInsertion()
        case .openWords(let movingStart):
            openWords(movingStart: movingStart)
        case .moveInWords(let forward, let selecting, let toEnd):
            view.wordChoice?.move(forward ? .forward : .backward, selecting: selecting, toEnd: toEnd)
        case .closeWords:
            view.wordChoice = nil
        case .pickerInsert:
            PassagePickerController.shared.insert()
        case .pickerLink:
            PassagePickerController.shared.link()
        case .pickerMove(let forward, let byLine, let extending):
            PassagePickerController.shared.moveSelection(forward: forward, byLine: byLine, extending: extending)
        case .pickerCancel:
            PassagePickerController.shared.cancel()
        case .pickerTypedOn:
            // Typing on in the app closes the picker; suggestions follow the new words.
            hide()
            followTextChange(trackCaret: false)
        case .openSheetPicker:
            // A card whose sheet cannot open inserts its suggestion, as Tab would.
            if let suggestion = currentSuggestion, view.mode == .suggestions, openSheetPicker(for: suggestion) { break }
            activateSelection()
        case .sheetInsert:
            SheetPickerController.shared.insert()
        case .sheetCancel:
            SheetPickerController.shared.cancel()
        case .sheetUndo:
            SheetPickerController.shared.undo()
        case .sheetRedo:
            SheetPickerController.shared.redo()
        case .sheetMove(let columns, let rows, let extending):
            SheetPickerController.shared.move(columns: columns, rows: rows, extending: extending)
        case .openScopeSwitcher:
            openScopeSwitcher()
        case .scopeMove(let steps):
            rollScopeSwitcher(by: steps)
        case .scopeChoose:
            chooseShownScope()
        case .scopeCancel:
            ScopeSwitcherController.shared.hide()
        case .scopeTypedOn:
            ScopeSwitcherController.shared.hide()
            followTextChange(trackCaret: false)
        case .scopeRow(let steps):
            switchScopeRow(by: steps)
        case .scopeHold:
            holdScopeSwitcher()
        case .scopeFilterAppend(let text):
            filterScopeList(append: text)
        case .scopeFilterBackspace:
            filterScopeListBackspace()
        case .writePrompt, .dismissWriterPrompt, .stopWriter:
            performWriterKey(action)
        }
        publishKeyRouting()
    }

    /// New text in the field, typed or dictated: suggestions follow it.
    private func followTextChange(trackCaret: Bool, typed: ShadowText.Edit? = nil) {
        view.wordChoice = nil
        // Typing on ends a move, so a card the move left empty closes as usual.
        linkedSources.endMove()
        focusLanding = nil
        // What was typed is now the last change, which the host's own undo takes back.
        undoableInsertion = nil
        if trackCaret { self.trackCaret() }
        awaitAnswerForTyping()
        timeKey()
        scheduleRefresh()
        askAheadOfRead(typed: typed)
    }

    // MARK: Dictation

    /// The frontmost app changed a value while a microphone is live. Typing
    /// is followed by the keyboard tap, and Lasso's own edits by the edit
    /// itself; anything else may be dictation, once the field is read.
    private func fieldValueChanged(_ element: AXUIElement) {
        guard mayFollowDictation, !unrelatedElements.contains(where: { CFEqual($0, element) }) else { return }
        dictationDebounce?.invalidate()
        dictationDebounce = Timer.scheduledTimer(withTimeInterval: Self.dictationSettleTime, repeats: false) { [weak self] _ in
            self?.dictationDebounce = nil
            self?.readDictatedText(reportedBy: element)
        }
    }

    /// Nothing typed for a moment, nothing Lasso is writing, and no Lasso
    /// surface that takes the keys.
    private var mayFollowDictation: Bool {
        let now = Date()
        return isEnabled && serverURL != nil && !projectIds.isEmpty && !isInserting
            && !ShareComposerController.shared.isVisible && !SourceChooserController.shared.isVisible
            && view.mode != .confirmShare
            && now.timeIntervalSince(lastTypedAt) > Self.keyEchoTime && now >= ownWriteUntil
            && now.timeIntervalSince(lastClickAt) > Self.keyEchoTime
    }

    /// While a microphone is live the focused field is also read on a timer:
    /// not every host reports a change dictation makes.
    private func listeningChanged() {
        guard isEnabled, dictation.isListening else {
            dictationPoll?.invalidate()
            dictationPoll = nil
            return
        }
        guard dictationPoll == nil else { return }
        let timer = Timer(timeInterval: Self.dictationPollTime, repeats: true) { [weak self] _ in
            guard let self else { return }
            guard self.dictation.isListening else { self.listeningChanged(); return }
            if self.mayFollowDictation { self.readDictatedText(reportedBy: nil) }
        }
        timer.tolerance = 0.05
        RunLoop.main.add(timer, forMode: .common)
        dictationPoll = timer
    }

    /// Reads the focused field and follows it only if its text moved on.
    /// `element` is what reported a change, or nil for a timed read.
    private func readDictatedText(reportedBy element: AXUIElement?) {
        guard dictationReads.begin() else { return }
        let typedAt = lastTypedAt, clickedAt = lastClickAt
        AccessibilityWork.queue.async { [weak self] in
            let context = AccessibilityReader.focusedContext()
            DispatchQueue.main.async {
                guard let self else { return }
                let again = self.dictationReads.end()
                defer { if again { self.readDictatedText(reportedBy: element) } }
                // A key typed meanwhile is the keyboard tap's to follow, and a
                // click meanwhile is read again once the caret has settled.
                guard self.isEnabled, typedAt == self.lastTypedAt, clickedAt == self.lastClickAt,
                      Date() >= self.ownWriteUntil else { return }
                guard let context else {
                    if element != nil { dictationLog.debug("read: no focused text field") }
                    return
                }
                // The first read after a click is where dictation would start
                // from: the caret moved or text was selected, and nothing was said.
                if self.lastClickAt > self.lastReadAt {
                    dictationLog.debug("read: after a click, noted")
                    self.lastRead = (context.element, context.text, context.absoluteCaret)
                    return
                }
                let sameField = self.lastRead.map { CFEqual($0.element, context.element) } ?? false
                if sameField, let last = self.lastRead, last.text == context.text, last.caret == context.absoluteCaret {
                    // The field is as it was: something else in the app changed.
                    if let element, !CFEqual(context.element, element), self.unrelatedElements.count < 32 {
                        self.unrelatedElements.append(element)
                    }
                    return
                }
                // A timed read of a field not read before is where it starts:
                // its text may be older than the microphone. A change report
                // while dictating is followed even then, since dictation may
                // write a whole phrase in one change.
                guard sameField || element != nil else {
                    dictationLog.debug("read: new field, noted")
                    self.lastRead = (context.element, context.text, context.absoluteCaret)
                    return
                }
                dictationLog.debug("read: dictated text, \(element == nil ? "timed" : "reported", privacy: .public)")
                self.dictation.wordsArrived()
                self.dictatedWordsArrived(caret: context.caretRect)
                // "tab" is taken as the key from this reading, without a second one.
                self.lastRead = (context.element, context.text, context.absoluteCaret)
                if self.acceptsSpokenTab(in: context) { return }
                self.followTextChange(trackCaret: true)
                self.publishKeyRouting()
            }
        }
    }

    /// The words in the field are dictation's: a microphone is live and
    /// nothing has been typed for a moment.
    var isDictating: Bool {
        dictation.isListening && Date().timeIntervalSince(lastTypedAt) > Self.keyEchoTime
    }

    /// The field without its last `length` UTF-16 units, as a card asked
    /// without them saw it.
    static func trimmed(_ context: CaretContext, by length: Int) -> CaretContext {
        let units = Array(context.text.utf16)
        guard length > 0, length <= units.count else { return context }
        return CaretContext(text: String(decoding: units.dropLast(length), as: UTF16.self),
                            cursor: units.count - length, windowStart: context.windowStart,
                            absoluteCaret: context.absoluteCaret >= 0 ? context.absoluteCaret - length : -1,
                            selectionLength: context.selectionLength, caretRect: context.caretRect,
                            element: context.element, diagnosis: context.diagnosis)
    }

    /// The edit that writes `suggestion` into the field as it is now. A card
    /// asked without the mark dictation put at a pause ("Other revenue.") is
    /// written before the mark, which stays after it.
    func fieldPlan(for suggestion: AssistSuggestion, in context: CaretContext) -> CompletionPlan? {
        if case .success(let plan) = planInsertion(for: suggestion, in: context) { return plan }
        let units = Array(context.text.utf16)
        let pause = SpokenAccept.pauseMarkLength(units)
        let answered = Self.trimmed(context, by: pause)
        guard pause > 0, case .success(let planned) = planInsertion(for: suggestion, in: answered) else { return nil }
        return SpokenAccept.plan(planned, card: Self.snapshot(answered), current: Self.snapshot(context),
                                 spokenLength: pause, keeping: String(decoding: units.suffix(pause), as: UTF16.self))
    }

    /// The card on screen, as Tab would accept it now.
    private var shownCard: SpokenCard? {
        guard panel?.isVisible == true, view.mode == .suggestions, let shown = displayedPrediction,
              let suggestion = acceptedSuggestion else { return nil }
        return SpokenCard(context: shown.context, suggestion: suggestion, seen: Date())
    }

    private static func snapshot(_ context: CaretContext) -> CompletionSnapshot {
        CompletionSnapshot(documentStart: max(0, context.windowStart), text: Array(context.text.utf16))
    }

    /// Saying "tab" while dictating: the field holds the text the card answered
    /// followed by the word. Once dictation has settled on it, one edit
    /// replaces the word with what Tab inserts as plain text. True when that
    /// is under way, so the word is not looked up as text.
    func acceptsSpokenTab(in current: CaretContext) -> Bool {
        guard isDictating, view.mode == .suggestions else { return false }
        let units = Array(current.text.utf16)
        guard SpokenAccept.commandLength(units) != nil else {
            if let heard = SpokenAccept.nearMiss(units) { dictationLog.debug("spoken tab: heard \(heard, privacy: .public) instead") }
            return false
        }
        // Why a "tab" said at the end of the field was not taken as the key,
        // without what else was written.
        func declined(_ reason: StaticString) -> Bool {
            dictationLog.debug("spoken tab: \(reason, privacy: .public)")
            return false
        }
        guard let card = shownCard ?? spokenCard else { return declined("no card shown or kept") }
        guard Date().timeIntervalSince(card.seen) < Self.spokenCardLifetime else { return declined("card closed too long ago") }
        guard CFEqual(card.context.element, current.element), card.context.diagnosis == current.diagnosis else {
            return declined("card was for another field")
        }
        let cardSnapshot = Self.snapshot(card.context), currentSnapshot = Self.snapshot(current)
        guard let spoken = SpokenAccept.spokenLength(card: cardSnapshot, current: currentSnapshot) else {
            return declined("the words before it are not the card's")
        }
        guard case .success(let planned) = planInsertion(for: card.suggestion, in: card.context),
              let plan = SpokenAccept.plan(planned, card: cardSnapshot, current: currentSnapshot,
                                           spokenLength: spoken) else { return declined("the card's words changed") }
        dictationLog.debug("spoken tab: accepting")
        spokenHeardAt = Date()
        // Nothing asked about the text before the word may replace the card meanwhile.
        generation += 1
        let token = generation
        cancelPrediction()
        spokenTimer?.invalidate()
        spokenTimer = Timer.scheduledTimer(withTimeInterval: Self.spokenSettleTime, repeats: false) { [weak self] _ in
            guard let self else { return }
            self.spokenTimer = nil
            // Typing, Escape or a newer word since make this out of date.
            guard token == self.generation, self.isEnabled else {
                dictationLog.debug("spoken tab: newer words came first")
                self.spokenHeardAt = nil
                return
            }
            self.spokenCard = nil
            self.context = current
            self.undoableInsertion = nil
            // The write reads the field once more and stops if dictation
            // revised it meanwhile, so no separate read is needed first.
            self.writePlain(card.suggestion, plan: plan, context: current, fresh: current)
        }
        return true
    }

    /// Lasso is writing to the field, whose reports of it are not dictation.
    func markOwnWrite() {
        ownWriteUntil = Date().addingTimeInterval(Self.ownWriteTime)
    }

    /// The card, as the writer last saw it, is no longer theirs to accept by voice.
    func dismiss() {
        hide()
        spokenCard = nil
    }

    /// ⇧fn+Right or ⇧fn+Left on a highlighted line: its words, every one
    /// selected, for Tab to insert only some of them.
    func openWords(movingStart: Bool) {
        guard view.mode == .suggestions, let suggestion = currentSuggestion, suggestion.offersWords,
              let words = AssistWordChoice(text: suggestion.insertText, movingStart: movingStart) else { return }
        // An answer still coming for the words typed before must not replace the line.
        generation += 1
        debounce?.invalidate()
        debounce = nil
        cancelPrediction()
        view.wordChoice = words
    }

    /// fn+Right: the card narrowed to the values below the highlighted row.
    /// A value has nothing below it, so there fn+Right does nothing.
    func narrowFocus() {
        let choice = narrowingChoice, highlighted = highlightedSource
        guard linkedSources.canMoveIn(focusedOn: focusedSource, selected: choice?.source,
                                      highlighted: highlighted) else { return }
        let narrowed = linkedSources.moveIn(focusedOn: focusedSource, selected: choice?.source,
                                            highlighted: highlighted, typed: choice?.typed)
        // Back in a level an earlier fn+Left left, the list opens on the row
        // that fn+Left stepped out of, so fn+Right goes on back into it.
        focusLanding = linkedSources.steppedOutOf.map { .row(objectId: $0.objectId) } ?? .first
        // Until the server answers, a second fn+Right starts from here, not from the old card.
        focusedSource = narrowed
        refresh()
    }

    /// fn+Left: one level back. The list it returns to opens on the row
    /// stepped out of, so fn+Right goes straight back into it.
    func stepBack() {
        guard let focused = focusedSource else { return }
        let beneath = linkedSources.stepBack
        focusLanding = beneath?.objectId == focused.objectId ? .first : .row(objectId: focused.objectId)
        linkedSources.moveOut(from: focused)
        // Until the server answers, a second fn+Left steps back from here, not from the old card.
        focusedSource = beneath
        refresh()
    }

    private func dismissForEscape() {
        feedbackDismissed = true
        // The card stays away for the rest of this sentence, in this field.
        if let escapedContext = context {
            escapeQuiet.escaped(at: escapedContext.text)
            escapedElement = escapedContext.element
        }
        dismiss()
    }

    /// Typing over a shown list starts the wait for an answer to the newer text.
    func awaitAnswerForTyping() {
        guard panel?.isVisible == true, view.mode == .suggestions, !view.suggestions.isEmpty,
              let deadline = typedOverList.typed(at: Date()) else { return }
        unansweredListTimer?.invalidate()
        unansweredListTimer = Timer.scheduledTimer(withTimeInterval: max(0, deadline.timeIntervalSinceNow),
                                                   repeats: false) { [weak self] _ in self?.closeUnansweredList() }
    }

    /// Takes the old list off screen but lets the read and request in flight
    /// go on, so the answer for the text now at the caret still opens the card.
    private func closeUnansweredList() {
        unansweredListTimer = nil
        typedOverList.answered()
        guard view.mode == .suggestions, panel?.isVisible == true else { return }
        let closing = closingCard()
        GhostTextOverlay.shared.cardClosed()
        panel?.orderOut(nil)
        cardClosed(closing)
        publishKeyRouting()
    }

    /// A list was shown for the text as it is, or the card closed.
    func endUnansweredWait() {
        unansweredListTimer?.invalidate()
        unansweredListTimer = nil
        typedOverList.answered()
    }

    func hide() {
        // Read first: closing forgets the caret the pill would shrink back to.
        let closing = closingCard()
        resetTableNavigation()
        // A card that closes on its own, because the next words found nothing
        // or dictation wrote a word it then corrected, can still be accepted by
        // saying "tab" a moment later. Dismissing it forgets it.
        if let shown = shownCard { spokenCard = shown }
        if spokenTimer != nil { spokenHeardAt = nil }
        spokenTimer?.invalidate()
        spokenTimer = nil
        endUnansweredWait()
        generation += 1
        contextReads.dropPending()
        keystrokeTiming.cleared()
        askedAhead = nil
        if ShareComposerController.shared.isPresented(in: panel) { ShareComposerController.shared.hide() }
        if PassagePickerController.shared.isPresented(in: panel) { PassagePickerController.shared.hide() }
        if SheetPickerController.shared.isPresented(in: panel) { SheetPickerController.shared.hide() }
        stopTrackingHost()
        debounce?.invalidate()
        debounce = nil
        readAfterKeys.read()
        newestRead = nil
        flashTimer?.invalidate()
        cancelPrediction()
        previewRequest?.cancel()
        previewGeneration += 1
        previewKey = nil
        displayedPrediction = nil
        view.selected = 0
        view.mode = .suggestions
        view.title = "dependency"
        view.preview = nil
        view.previewError = nil
        view.isPreviewLoading = false
        view.sourceScoped = false
        view.returnFocusName = nil
        view.stepBackName = nil
        view.wordChoice = nil
        focusedSource = nil
        focusLanding = nil
        linkedSources.endMove()
        pendingShare = nil
        withdrawWriterPrompt()
        GhostTextOverlay.shared.cardClosed()
        panel?.orderOut(nil)
        cardClosed(closing)
        publishKeyRouting()
    }
}
