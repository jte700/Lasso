// Asking the server for suggestions as the person types, and reading its answer.

import Cocoa
import ApplicationServices

extension GlobalAssistant {
    // MARK: Suggestion flow

    /// Browse without editing the host document or removing existing links.
    func chooseSource(allDocuments: Bool) {
        guard let serverURL, let savedContext = context else { return }
        let previous = view.suggestions
        let previousSelection = view.selected
        let previousScope = view.sourceScoped
        let replacement = currentSuggestion?.replacement
            ?? CompletionReplacement(start: savedContext.text.utf16.count, expectedText: "")
        let path = allDocuments ? nil : currentSuggestion?.path
        let sourceProjectId = allDocuments ? nil : currentSuggestion?.projectId
        hide()
        SourceChooserController.shared.show(serverURL: serverURL, sourceProjectId: sourceProjectId, sourcePath: path) { [weak self] object in
            guard let self else { return }
            self.context = savedContext
            guard let object, let id = object["id"] as? String, let projectId = object["projectId"] as? String,
                  self.projectIds.contains(projectId) else {
                self.view.selected = previousSelection
                self.view.sourceScoped = previousScope
                self.showMeasuringHost(previous)
                return
            }
            let label = object["label"] as? String ?? "Source"
            let value = object["valueText"] as? String
            let type = object["objectType"] as? String ?? ""
            let suggestion = AssistSuggestion(
                insertText: type == "DATASET_VALUE" ? (value ?? label) : label,
                label: label, detail: value ?? "", path: object["path"] as? String ?? "",
                location: Self.sourceLocation(object), replacement: replacement,
                objectId: id, versionId: object["versionId"] as? String,
                snapshotId: object["snapshotId"] as? String, usageObjectId: id,
                projectId: projectId, rankingReason: nil,
                tableNavigable: Self.isTableSource(object) || Self.isSheetFile(object),
                sheetPickable: Self.isSheetSource(object) || Self.isSheetFile(object))
            self.view.selected = 0
            self.view.sourceScoped = true
            self.showMeasuringHost([suggestion])
        }
    }

    func scheduleRefresh() {
        guard !ShareComposerController.shared.isVisible, !PassagePickerController.shared.isVisible,
              !SheetPickerController.shared.isVisible,
              !ScopeSwitcherController.shared.isOpen, !ReferenceMenuController.shared.isShown else { return }
        // A brief message must not swallow the next words the writer types,
        // such as the first word of the following sentence. It stays long
        // enough to be read, then gives way to suggestions for that text.
        if view.mode == .message {
            let remaining = Self.minimumMessageTime - Date().timeIntervalSince(messageShownAt)
            guard remaining <= 0 else {
                debounce?.invalidate()
                debounce = Timer.scheduledTimer(withTimeInterval: remaining, repeats: false) { [weak self] _ in
                    self?.hide()
                    self?.scheduleRefresh()
                }
                return
            }
            hide()
        }
        guard view.mode == .suggestions else { return }
        resetTableNavigation()
        feedbackDismissed = false
        // Invalidate the previous response now, not after the debounce. A late
        // response must not dismiss the next refresh while the user is typing.
        generation += 1
        // An answer begun a moment ago goes on: it may still fit the words
        // typed on (GlobalAssistant+TypedAhead.swift). A slow one gives way.
        if request != nil, Date().timeIntervalSince(requestStartedAt) >= Self.answerOutlivesTyping {
            request?.cancel()
            request = nil
        }
        rereadsLeft = Self.maximumRereads
        // Each key puts the read off a little, so it falls between keys, but a
        // burst of keys never holds it back past `longestTypingWait`.
        debounce?.invalidate()
        debounce = Timer.scheduledTimer(withTimeInterval: readAfterKeys.keyArrived(at: Date()), repeats: false) { [weak self] _ in
            self?.readAfterKeys.read()
            self?.refresh()
        }
    }

    /// The focused editor, read off the main thread. `host` and `caret` are
    /// only measured once enough has been typed to ask for suggestions.
    private struct HostReading {
        let context: CaretContext?
        let host: AssistPopupHost?
        let caret: CGRect?
        let primedAccessibility: Bool
    }

    private static func trimmedLength(_ context: CaretContext) -> Int {
        context.text.trimmingCharacters(in: .whitespacesAndNewlines).count
    }

    /// Accessibility queue only.
    private static func readHost(reusing previous: AssistPopupHost?) -> HostReading {
        let (context, primed) = AccessibilityReader.focusedContextWithPrimeStatus()
        guard let context else {
            return HostReading(context: nil, host: nil, caret: nil, primedAccessibility: primed)
        }
        guard trimmedLength(context) >= minimumTypedCharacters else {
            return HostReading(context: context, host: nil, caret: nil, primedAccessibility: primed)
        }
        let host = popupHost(for: context.element, reusing: previous)
        // The caret was measured with the context a moment ago.
        let caret = host?.visibleCaret(using: { _ in context.caretRect })
        return HostReading(context: context, host: host, caret: caret, primedAccessibility: primed)
    }

    /// Accessibility queue only.
    static func popupHost(for element: AXUIElement, reusing previous: AssistPopupHost?) -> AssistPopupHost? {
        if let previous, CFEqual(previous.element, element) { return previous }
        return AssistPopupHost(element: element)
    }

    func refresh() {
        guard isEnabled, serverURL != nil, !projectIds.isEmpty else { hide(); return }
        // While an AI writer answers, the words in the field are its own: no card follows them.
        guard writer.session == nil else { return }
        // A linked phrase's menu is open: its words were accepted already.
        guard !ReferenceMenuController.shared.isShown else { hide(); return }
        // An app switched off in Settings gets no card, and its text is not read.
        if let app = Self.frontmostBundleID, !SuggestionApps.shared.allows(app) { hide(); return }
        // Nor does Lasso itself, such as The Loop's search bar: its own windows are never read.
        if let front = NSWorkspace.shared.frontmostApplication,
           !AccessibilityWork.mayRead(pid: front.processIdentifier) { hide(); return }
        // A lasso shell draws Lasso's suggestions in its own terminal: the card stays out of it.
        if let front = NSWorkspace.shared.frontmostApplication,
           TerminalShellFocus.holdsKeyboard(in: front.processIdentifier) { hide(); return }
        // One read at a time: a slow host must not pile up reads behind it.
        guard contextReads.begin() else { return }
        let token = generation
        let previous = popupHost
        let timed = keystrokeTiming.readBegan(at: KeystrokeTiming.now)
        let keysBefore = hostKeys, begunAt = Date()
        AccessibilityWork.queue.async { [weak self] in
            let reading = Self.readHost(reusing: previous)
            let readAt = KeystrokeTiming.now
            DispatchQueue.main.async {
                guard let self else { return }
                let again = self.contextReads.end()
                self.keystrokeTiming.readFinished(timed, at: readAt)
                self.timedRead = timed
                self.noteFieldRead(reading.context, keysBefore: keysBefore, begunAt: begunAt)
                // Typing, Escape or a hide since the read began make it stale.
                // A read keys overtook is still the field as it was a moment
                // ago: the list on screen follows the letters it shows.
                if token == self.generation {
                    self.didReadHost(reading)
                } else if let seen = reading.context {
                    self.newestRead = seen
                    self.followTypingAhead(seen)
                }
                if again { self.refresh() }
            }
        }
    }

    static var frontmostBundleID: String? { NSWorkspace.shared.frontmostApplication?.bundleIdentifier }

    static func bundleID(owning element: AXUIElement) -> String? {
        var pid: pid_t = 0
        guard AXUIElementGetPid(element, &pid) == .success else { return nil }
        return NSRunningApplication(processIdentifier: pid)?.bundleIdentifier
    }

    private func didReadHost(_ reading: HostReading) {
        guard isEnabled, let serverURL, !projectIds.isEmpty else { hide(); return }
        guard let captured = reading.context else {
            hide()
            // Chromium builds its AX tree asynchronously right after priming,
            // which took Chrome up to 0.7 s, so each empty read after it waits
            // a little longer and reads again. Typing in between reads anyway.
            if reading.primedAccessibility { primedRereads = Self.primedRereadGaps }
            if let gap = primedRereads.first {
                primedRereads.removeFirst()
                let token = generation
                DispatchQueue.main.asyncAfter(deadline: .now() + gap) { [weak self] in
                    guard let self, token == self.generation, self.isEnabled else { return }
                    self.refresh()
                }
            }
            return
        }
        primedRereads = []
        lastRead = (captured.element, captured.text, captured.absoluteCaret)
        // Update Escape's hold before the minimum-length gate so clearing or
        // emptying a field always releases it immediately.
        if escapeQuiet.isHolding {
            if escapedElement.map({ CFEqual($0, captured.element) }) != true {
                escapeQuiet.clear()
                escapedElement = nil
            } else if !escapeQuiet.holds(for: captured.text) {
                escapedElement = nil
            }
        }
        // Two characters are enough to ask, so the first word of an empty
        // field ("Re" → Revenue) is not skipped. The server decides whether
        // the typed fragment is long enough to match.
        guard Self.trimmedLength(captured) >= Self.minimumTypedCharacters else { hide(); return }
        // The field read may belong to another app than the frontmost one, such
        // as a floating search panel, so its owner decides. Settings lists the
        // apps people write in, each with its own switch.
        if let app = Self.bundleID(owning: captured.element) {
            guard SuggestionApps.shared.allows(app) else { hide(); return }
            SuggestionApps.shared.noteTyping(in: app)
        }
        if let host = popupHost, !CFEqual(host.element, captured.element) { hide() }
        // Linked sources belong to one surface only.
        if linkedContext != captured.diagnosis || linkedElement.map({ !CFEqual($0, captured.element) }) != false {
            linkedElement = captured.element
            linkedContext = captured.diagnosis
            linkedSources.forget()
        }
        context = captured
        if escapeQuiet.isHolding { hide(); return }
        // A backslash prompt is offered to the chosen AI writer, in place of the card.
        if offersWriterPrompt(in: captured, caret: reading.caret) { return }
        guard let host = reading.host, let caret = reading.caret else {
            if isDictating { dictationLog.debug("read: no caret to show the card at") }
            hide()
            if reading.host?.isGoogleEditor == true { rereadForScreenCaret(captured.text) }
            return
        }
        adoptHost(host, caret: caret)
        newestRead = captured
        noteWritingForTips(in: captured)
        // Track the caret straight away. Waiting for the response would leave
        // the box behind whenever fast typing cancels requests.
        if panel?.isVisible == true, view.mode == .suggestions { reposition(near: popupCaret) }
        if acceptsSpokenTab(in: captured) { return }
        // The list on screen keeps what still spells the words typed on, until the answer for them.
        followTypingAhead(captured)
        requestPrediction(for: captured, serverURL: serverURL)
    }

    /// A few more reads, a blink apart, for the same text.
    private func rereadForScreenCaret(_ text: String) {
        if screenCaretRereads.text != text { screenCaretRereads = (text, Self.screenCaretRereads) }
        guard screenCaretRereads.left > 0 else { return }
        screenCaretRereads.left -= 1
        let token = generation
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.screenCaretRereadGap) { [weak self] in
            guard let self, token == self.generation, self.isEnabled else { return }
            self.refresh()
        }
    }

    /// `ahead`: asked about the field as the keys should have left it, before
    /// its read (GlobalAssistant+Shadow.swift). It goes at once, in place of
    /// any answer in flight, which is for older text.
    func requestPrediction(for captured: CaretContext, serverURL: URL, ahead: Bool = false) {
        // A read that finds the field as it was asked about ahead has that answer coming, or shown.
        if !ahead, let asked = askedAhead, Self.sameField(asked, captured) { return }
        // One answer at a time: a newer read waits for the one in flight, which
        // shows what still fits, then asks about the field as it is by then.
        if !ahead, request != nil, Date().timeIntervalSince(requestStartedAt) < Self.answerOutlivesTyping {
            askAfterAnswer = true
            return
        }
        askAfterAnswer = false
        generation += 1
        let token = generation
        askedAhead = ahead ? captured : nil
        // Asked ahead, the keys are timed from the ask: there was no read to wait for.
        let timed = ahead ? keystrokeTiming.readBegan(at: KeystrokeTiming.now) : timedRead
        if ahead { keystrokeTiming.readFinished(timed, at: KeystrokeTiming.now) }
        keystrokeTiming.asked(timed, at: KeystrokeTiming.now)
        request?.cancel()
        requestSerial += 1
        let serial = requestSerial
        requestStartedAt = Date()

        var request = URLRequest(url: serverURL
            .appendingPathComponent("api/workspace/dependencies/predict"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "content-type")
        request.timeoutInterval = 2.5
        // Dictated words are asked about without the mark dictation put at a
        // pause, and the server may read a name said in full as accepted.
        let dictated = isDictating
        let pause = dictated ? SpokenAccept.pauseMarkLength(Array(captured.text.utf16)) : 0
        let query = Self.trimmed(captured, by: pause)
        var body: [String: Any] = [
            "text": query.text,
            "cursor": query.cursor,
            "blockIndex": 0,
        ]
        // A folder chosen with ⌥Tab answers alone.
        if let only = sourceScope.chosenProjectId { body["onlyProjectId"] = only }
        if dictated {
            body["dictated"] = true
            dictationLog.debug("asking about dictated words\(pause > 0 ? ", without a pause mark" : "", privacy: .public)")
        }
        // Accepted phrases are located inside the window actually being sent,
        // so the offsets the server receives match the text it is given. One
        // deleted since it was accepted takes the card's focus back a step.
        linkedSources.observe(query.text, reachesStart: query.windowStart == 0)
        body.merge(linkedSources.requestFields) { _, focus in focus }
        let activeProjectIds = Set(projectIds)
        let expectedRevision = workspaceRevision
        request.httpBody = try? JSONSerialization.data(withJSONObject: body)

        let task = LocalAPIAuth.dataTask(with: request) { [weak self] data, _, _ in
            guard let self else { return }
            guard let data else {
                DispatchQueue.main.async {
                    let askAgain = self.answerArrived(serial)
                    guard token == self.generation else {
                        if askAgain { self.refresh() }
                        return
                    }
                    self.hide()
                }
                return
            }
            let answeredAt = KeystrokeTiming.now
            let root = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
            let serverMs = root.flatMap { Self.serverMs(from: $0) }
            let parsed = root.map { Self.parse(root: $0, requestedText: query.text, activeProjectIds: activeProjectIds) } ?? []
            let heading = root.flatMap { Self.heading(from: $0) }
            let focus = root.flatMap { Self.focusedSource(from: $0) }
            let hasRowMates = root.map { Self.hasRowMates(from: $0) } ?? false
            let returnedRevision = root.flatMap { Self.predictionRevision(from: $0) }
            DispatchQueue.main.async {
                let askAgain = self.answerArrived(serial)
                defer { if askAgain { self.refresh() } }
                self.keystrokeTiming.answered(timed, at: answeredAt, serverMs: serverMs)
                guard self.isEnabled, expectedRevision == self.workspaceRevision,
                      activeProjectIds == Set(self.projectIds) else { return }
                // Keys typed since: what still spells the words there now shows at once.
                guard token == self.generation else {
                    if returnedRevision == nil || returnedRevision == expectedRevision {
                        self.adoptLateAnswer(parsed, heading: heading, focus: focus, hasRowMates: hasRowMates,
                                             answered: query)
                    }
                    return
                }
                if let returnedRevision, returnedRevision != expectedRevision {
                    // Browser selections and watch captures may change the server
                    // between menu refreshes. Adopt its state before showing results.
                    self.suspendWorkspace()
                    self.onWorkspaceChange?()
                    return
                }
                self.deliverPrediction(parsed, heading: heading, sourceScoped: focus != nil, focus: focus,
                                       hasRowMates: hasRowMates, captured: captured, pause: pause, token: token,
                                       timed: timed, ahead: ahead)
            }
        }
        self.request = task
        task.resume()
    }

    /// The source the server focused the card on, which fn+Left leaves and
    /// fn+Right returns to. A list scoped to project data names no source.
    private static func focusedSource(from root: [String: Any]) -> LinkedSourceMemory.Source? {
        guard let prediction = root["prediction"] as? [String: Any],
              let context = prediction["sourceContext"] as? [String: Any],
              let source = context["source"] as? [String: Any],
              let objectId = source["id"] as? String,
              let snapshotId = source["snapshotId"] as? String,
              let projectId = source["projectId"] as? String else { return nil }
        return .init(projectId: projectId, objectId: objectId, snapshotId: snapshotId,
                     text: source["label"] as? String ?? "")
    }

    /// Whether the server added row mates of a tabbed sheet cell beside the focused source's list.
    private static func hasRowMates(from root: [String: Any]) -> Bool {
        guard let prediction = root["prediction"] as? [String: Any],
              let context = prediction["sourceContext"] as? [String: Any] else { return false }
        return context["hasRowMates"] as? Bool == true
    }

    /// The highlighted row as a source, whether or not it has values below it.
    var highlightedSource: LinkedSourceMemory.Source? {
        guard let suggestion = currentSuggestion, let objectId = suggestion.objectId,
              let snapshotId = suggestion.snapshotId else { return nil }
        return .init(projectId: suggestion.projectId, objectId: objectId, snapshotId: snapshotId,
                     text: suggestion.label)
    }

    /// The highlighted row as a focus fn+Right can narrow the card to, when it
    /// has values below it, with the words typed to find it ("brac" for
    /// Bracket). Those values replace the words.
    var narrowingChoice: (source: LinkedSourceMemory.Source, typed: TextAnchor?)? {
        guard let suggestion = currentSuggestion, suggestion.narrowable, let source = highlightedSource else { return nil }
        // The words are found in the text the card answered, which a newer read may have replaced.
        guard let replacement = suggestion.replacement, let text = context?.text else { return (source, nil) }
        let document = Array(text.utf16), words = Array(replacement.typedText.utf16)
        let range = replacement.start..<(replacement.start + words.count)
        guard range.upperBound <= document.count, Array(document[range]) == words else { return (source, nil) }
        return (source, TextAnchor.make(in: document, range: range))
    }

    private static func predictionRevision(from root: [String: Any]) -> String? {
        guard let prediction = root["prediction"] as? [String: Any] else { return nil }
        if let revision = prediction["workspaceRevision"] as? String { return revision }
        return (prediction["workspaceRevision"] as? NSNumber)?.stringValue
    }

    /// A response may arrive after Escape, an edit, or a window closing. Only
    /// deliver to the same still-current editor, using its current caret bounds.
    /// The editor is checked off the main thread; typing meanwhile drops it.
    /// `pause` is the length of the mark dictation put at a pause, which the
    /// card was asked about without: the card answers the words before it.
    func deliverPrediction(_ suggestions: [AssistSuggestion], heading: String?, sourceScoped: Bool,
                           focus: LinkedSourceMemory.Source? = nil, hasRowMates: Bool = false,
                           captured: CaretContext, pause: Int = 0, token: Int, timed: Int? = nil,
                           ahead: Bool = false) {
        guard token == generation, isEnabled else { return }
        request = nil
        if isDictating {
            dictationLog.debug("answer: \(suggestions.count, privacy: .public) rows")
            if suggestions.isEmpty, panel?.isVisible == true, let shown = displayedPrediction {
                let change = SpokenAccept.change(from: shown.context.text, to: captured.text)
                dictationLog.debug("card closing: \(change, privacy: .public) since it showed")
            }
        }
        // Right after fn+Left or fn+Right an empty card stays, so the move can be undone.
        // Nothing found for words asked about ahead closes the card only once the field holds them.
        let keepsEmpty = linkedSources.keepsEmptyCard(focusedOn: focus)
        guard !suggestions.isEmpty || keepsEmpty || ahead, let host = popupHost else { hide(); return }
        AccessibilityWork.queue.async { [weak self] in
            var current: (context: CaretContext, caret: CGRect)?
            var movedOn: CaretContext?
            if host.isCurrent, let fresh = AccessibilityReader.focusedContext(), CFEqual(fresh.element, captured.element) {
                if CompletionTransaction.equivalentHostText(Array(fresh.text.utf16), Array(captured.text.utf16)),
                   fresh.absoluteCaret == captured.absoluteCaret,
                   fresh.windowStart == captured.windowStart, let caret = host.caretIfVisible(fresh.caretRect) {
                    current = (fresh, caret)
                } else if fresh.text != captured.text && fresh.windowStart == captured.windowStart
                            && (fresh.text.hasPrefix(captured.text) || captured.text.hasPrefix(fresh.text)) {
                    // A key the editor had not yet taken when it was read: the
                    // text before the caret grew or shrank at its end. A click
                    // elsewhere in the field does neither, and closes the box.
                    movedOn = fresh
                }
            }
            let checkedAt = KeystrokeTiming.now
            DispatchQueue.main.async {
                guard let self, token == self.generation, self.isEnabled else { return }
                self.keystrokeTiming.checked(timed, at: checkedAt)
                // Asked ahead of a field that does not hold those words (yet): its own read asks.
                if ahead, current == nil {
                    self.noteShadowMiss(fieldBehind: movedOn.map { captured.text.hasPrefix($0.text) } ?? false)
                    self.askedAhead = nil
                    if self.debounce?.isValid != true { self.refresh() }
                    return
                }
                if suggestions.isEmpty, !keepsEmpty { self.hide(); return }
                // The same editor with newer text is asked about that text.
                // What still spells it shows meanwhile; otherwise whatever is
                // showing stays until the answer replaces it.
                if current == nil, let movedOn, self.rereadsLeft > 0 {
                    self.rereadsLeft -= 1
                    self.newestRead = movedOn
                    self.adoptLateAnswer(suggestions, heading: heading, focus: focus, hasRowMates: hasRowMates,
                                         answered: Self.trimmed(captured, by: pause))
                    self.refresh()
                    return
                }
                guard let current else { self.hide(); return }
                let answered = Self.trimmed(current.context, by: pause)
                let sameQuery = self.displayedPrediction.map { previous in
                    previous.source == focus && previous.hasRowMates == hasRowMates
                        && CFEqual(previous.context.element, answered.element)
                        && previous.context.diagnosis == answered.diagnosis
                        && previous.context.text == answered.text
                        && previous.context.cursor == answered.cursor
                        && previous.context.absoluteCaret == answered.absoluteCaret
                        && previous.context.windowStart == answered.windowStart
                } ?? false
                let selectedIdentity = self.currentSuggestion?.selectionIdentity
                self.context = current.context
                self.adoptHost(host, caret: current.caret)
                self.view.sourceScoped = sourceScoped
                self.focusedSource = focus
                self.linkedSources.noteFocus(focus, hasRowMates: hasRowMates)
                self.view.stepBackName = focus == nil ? nil : self.linkedSources.stepBack?.text
                self.view.returnFocusName = focus == nil && self.linkedSources.canMoveIn(focusedOn: nil, selected: nil)
                    ? self.linkedSources.recent?.text : nil
                let identity = { (suggestion: AssistSuggestion) in "\(suggestion.objectId ?? "")|\(suggestion.insertText)" }
                self.view.selected = CardHighlight.afterAnswer(
                    selected: self.view.selected, previous: self.view.suggestions.map(identity),
                    next: suggestions.map(identity), textChanged: self.answeredText != current.context.text)
                self.answeredText = current.context.text
                if let landing = self.focusLanding {
                    self.focusLanding = nil
                    self.view.selected = landing.index(in: suggestions.map(\.objectId))
                } else {
                    self.view.selected = AssistSuggestionSelection.index(keeping: selectedIdentity,
                        in: suggestions.map(\.selectionIdentity), sameQuery: sameQuery)
                }
                self.displayedPrediction = (answered, focus, hasRowMates)
                self.view.title = heading ?? "dependency"
                self.view.wordChoice = nil
                self.show(suggestions)
                self.timeCardShown(path: ahead ? .shadow : .answer, read: timed)
                self.publishKeyRouting()
            }
        }
    }

    /// What the server is offering: "Values for Office Supplies" once a source
    /// is linked, otherwise the general heading.
    private static func heading(from root: [String: Any]) -> String? {
        guard let prediction = root["prediction"] as? [String: Any] else { return nil }
        if let workspace = prediction["workspaceHeading"] as? String, !workspace.isEmpty {
            return workspace.lowercased()
        }
        if let context = prediction["sourceContext"] as? [String: Any],
           let source = context["source"] as? [String: Any],
           let label = source["label"] as? String {
            return "components from \(label)".lowercased()
        }
        return nil
    }

    static func isTableSource(_ object: [String: Any]) -> Bool {
        guard let anchor = object["anchor"] as? [String: Any],
              let kind = anchor["kind"] as? String else { return false }
        return ["table-row", "table-cell"].contains(kind)
    }

    static let sheetExtensions: Set<String> = ["xlsx", "xlsm", "xls", "csv", "tsv"]

    /// Anything from a spreadsheet or CSV with an object to dive from, its whole file included.
    static func isSheetFile(_ object: [String: Any]) -> Bool {
        guard object["id"] is String, let path = object["path"] as? String else { return false }
        return sheetExtensions.contains((path as NSString).pathExtension.lowercased())
    }

    /// A cell, row or column of a spreadsheet or CSV, which the sheet picker opens on.
    static func isSheetSource(_ object: [String: Any]) -> Bool {
        guard let path = object["path"] as? String, sheetExtensions.contains((path as NSString).pathExtension.lowercased()),
              let kind = (object["anchor"] as? [String: Any])?["kind"] as? String else { return false }
        return ["table-row", "table-cell", "table-column"].contains(kind)
    }

    static func sourceLocation(_ candidate: [String: Any]) -> String {
        let anchor = candidate["anchor"] as? [String: Any] ?? [:]
        let metadata = candidate["metadata"] as? [String: Any] ?? [:]
        // Equal CAD values ("10 mm") are told apart by the feature they measure.
        if anchor["kind"] as? String == "cad-property",
           let label = (anchor["label"] as? String) ?? (candidate["label"] as? String) {
            return AssistSourceLocation.cadFeature(label: label, part: metadata["entityName"] as? String)
        }
        let sheet = (anchor["sheet"] as? String) ?? (metadata["sheet"] as? String) ?? ""
        let row = (anchor["rowIndex"] as? NSNumber)?.intValue
        let column = (anchor["columnIndex"] as? NSNumber)?.intValue
        if let row, let column {
            let cell = spreadsheetColumn(column) + String(row)
            return sheet.isEmpty ? cell : sheet + "!" + cell
        }
        if let page = (anchor["pageNumber"] as? NSNumber)?.intValue
            ?? (metadata["pageNumber"] as? NSNumber)?.intValue {
            return "p. " + String(page)
        }
        if let rowKey = (anchor["rowKey"] as? String) ?? (metadata["rowKey"] as? String),
           !rowKey.isEmpty {
            return sheet.isEmpty ? rowKey : sheet + " · " + rowKey
        }
        if let slide = (anchor["slideNumber"] as? NSNumber)?.intValue { return "Slide " + String(slide) }
        if anchor["kind"] as? String == "video-time",
           let time = AssistVideoPreview.seconds(anchor["time"]) ?? AssistVideoPreview.seconds(anchor["start"]) {
            return AssistVideoTime.label(time)
        }
        if anchor["kind"] as? String == "line-range", let first = (anchor["lineStart"] as? NSNumber)?.intValue {
            let last = (anchor["lineEnd"] as? NSNumber)?.intValue ?? first
            return last > first ? "Lines \(first)–\(last)" : "Line \(first)"
        }
        return sheet
    }

    private static func spreadsheetColumn(_ index: Int) -> String {
        var current = index
        var label = ""
        repeat {
            label = String(UnicodeScalar(65 + current % 26)!) + label
            current = current / 26 - 1
        } while current >= 0
        return label
    }

    static func parse(_ data: Data, requestedText: String, activeProjectIds: Set<String>) -> [AssistSuggestion] {
        guard let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return [] }
        return parse(root: root, requestedText: requestedText, activeProjectIds: activeProjectIds)
    }

    static func parse(root: [String: Any], requestedText: String, activeProjectIds: Set<String>) -> [AssistSuggestion] {
        guard let prediction = root["prediction"] as? [String: Any] else { return [] }

        // Every result retains its owning directory. A single-directory payload
        // can still be decoded during an upgrade from an older local server.
        func owner(_ values: [String: Any]...) -> String? {
            for value in values {
                if let id = value["projectId"] as? String {
                    return activeProjectIds.contains(id) ? id : nil
                }
            }
            return activeProjectIds.count == 1 ? activeProjectIds.first : nil
        }

        var results: [(suggestion: AssistSuggestion, rankOrder: Int)] = []
        var identities = Set<String>()
        func append(_ suggestion: AssistSuggestion, rankedBy entry: [String: Any]) {
            let identity = suggestion.projectId + "|" + (suggestion.objectId ?? suggestion.usageObjectId ?? "")
                + "|" + suggestion.insertText
            if identities.insert(identity).inserted {
                var matched = suggestion
                let candidate = (entry["dependencyCandidate"] as? [String: Any]) ?? entry
                // A spreadsheet's own name dives in too, at its top-left cell, and opens in the sheet picker.
                matched.tableNavigable = Self.isTableSource(candidate) || Self.isSheetFile(candidate)
                matched.sheetPickable = Self.isSheetSource(candidate) || Self.isSheetFile(candidate)
                matched.matchedWords = entry["matchedWords"] as? [String] ?? []
                // A value that changed recently says what it was, in the same dim slot.
                if let change = AssistValueChange(json: entry["change"]) {
                    matched.change = change
                    matched.detail = change.detail(replacing: matched.detail)
                }
                results.append((matched, (entry["rankOrder"] as? Int) ?? Int.max))
            }
        }

        if let completion = prediction["completion"] as? [String: Any],
           let insert = completion["insertText"] as? String, !insert.isEmpty {
            let candidate = completion["dependencyCandidate"] as? [String: Any] ?? [:]
            let source = completion["source"] as? [String: Any] ?? [:]
            if let projectId = owner(completion, candidate, source) {
                var continuation = AssistSuggestion(
                    insertText: insert,
                    label: insert.trimmingCharacters(in: .whitespaces),
                    detail: "sentence", path: source["path"] as? String ?? "", location: "",
                    replacement: CompletionReplacement(start: requestedText.utf16.count, expectedText: ""),
                    objectId: nil, versionId: candidate["versionId"] as? String,
                    snapshotId: candidate["snapshotId"] as? String ?? source["snapshotId"] as? String,
                    usageObjectId: candidate["id"] as? String,
                    projectId: projectId,
                    rankingReason: (candidate["ranking"] as? [String: Any])?["reason"] as? String,
                    previewText: completion["sourceSentence"] as? String ?? insert.trimmingCharacters(in: .whitespacesAndNewlines),
                    sentenceContinuation: true)
                continuation.opensPassagePicker = PassageDocument.opensPicker(candidate: candidate)
                append(continuation, rankedBy: completion)
            }
        }

        for group in ["workspaceCompletions", "sourceCompletions"] {
            for entry in (prediction[group] as? [[String: Any]] ?? []) {
                let candidate = entry["dependencyCandidate"] as? [String: Any] ?? [:]
                let insert = (entry["replacementText"] as? String)
                    ?? (entry["insertText"] as? String) ?? ""
                guard !insert.isEmpty, let projectId = owner(entry, candidate) else { continue }
                // Code's colon replaces spaces typed after the line numbers.
                guard let replacement = CompletionReplacement.capture(start: entry["claimStart"] as? Int,
                    end: entry["claimEnd"] as? Int, in: requestedText,
                    replacingSpaces: entry["verbatim"] as? Bool == true) else { continue }
                var passage = AssistSuggestion(
                    // A code range inserts several lines; the row names its first one.
                    insertText: insert, label: entry["label"] as? String ?? insert,
                    detail: entry["detail"] as? String ?? candidate["valueText"] as? String ?? (entry["category"] as? String ?? ""),
                    path: AssistSourceIdentity.canonicalPath(
                        candidatePath: candidate["path"] as? String,
                        provenanceLabel: entry["provenanceLabel"] as? String),
                    location: sourceLocation(candidate),
                    replacement: replacement,
                    objectId: candidate["id"] as? String,
                    versionId: candidate["versionId"] as? String,
                    snapshotId: candidate["snapshotId"] as? String,
                    usageObjectId: candidate["id"] as? String, projectId: projectId,
                    rankingReason: (candidate["ranking"] as? [String: Any])?["reason"] as? String,
                    previewText: entry["sourceSentence"] as? String ?? insert,
                    shareable: candidate["shareable"] as? Bool ?? true,
                    narrowable: candidate["narrowable"] as? Bool == true,
                    verbatim: entry["verbatim"] as? Bool == true)
                passage.opensPassagePicker = entry["verbatim"] as? Bool != true && PassageDocument.opensPicker(candidate: candidate)
                passage.rowMateOf = entry["rowMateOf"] as? String
                passage.detailDescribesSource = entry["detail"] is String
                append(passage, rankedBy: entry)
            }
        }

        for claim in (prediction["claims"] as? [[String: Any]] ?? []) {
            let claimStart = claim["start"] as? Int
            let claimEnd = claim["end"] as? Int
            let claimType = claim["type"] as? String
            let replacesName = ["ENTITY", "STUDY_VARIABLE", "LITERATURE", "TABLE_REFERENCE", "FIGURE"]
                .contains(claimType ?? "")
            let nameCompletion = replacesName && claim["partial"] as? Bool == true
            let matchedName = nameCompletion
                ? CompletionReplacement.capture(start: claimStart, end: claimEnd, in: requestedText,
                    expectedText: claim["text"] as? String) : nil
            if nameCompletion && matchedName == nil { continue }
            let typedNumber = ["QUANTITATIVE", "SAMPLE_SIZE"].contains(claimType ?? "")
                ? CompletionReplacement.terminalNumber(in: requestedText) : nil
            for candidate in (claim["candidates"] as? [[String: Any]] ?? []) {
                let label = candidate["label"] as? String ?? ""
                let value = candidate["valueText"] as? String ?? candidate["displayValue"] as? String
                let insert = AssistSuggestionSemantics.insertionText(
                    claimType: claimType, label: label, value: value,
                    completionText: candidate["completionText"] as? String)
                guard !insert.isEmpty, let projectId = owner(candidate, claim) else { continue }
                // Words typed as the source spells them, whole or begun, are written over.
                let replacement = matchedName ?? typedNumber
                    ?? CompletionReplacement.typedSpelling(start: claimStart, end: claimEnd, in: requestedText, insert: insert)
                    ?? CompletionReplacement(start: requestedText.utf16.count, expectedText: "")
                // A quote is rewritten from its opening mark, so its link covers the whole quoted sentence and citation.
                let wholeQuote = claimType == "QUOTED_PHRASE"
                    ? CompletionReplacement.capture(start: claimStart, end: requestedText.utf16.count, in: requestedText) : nil
                var suggestion = AssistSuggestion(
                    insertText: wholeQuote.map { $0.expectedText + insert } ?? insert, label: label,
                    // The server says where a table source sits ("Column · 1,250 to 126,400").
                    detail: candidate["detail"] as? String ?? value ?? (candidate["objectType"] as? String ?? ""),
                    path: candidate["path"] as? String ?? "", location: sourceLocation(candidate),
                    replacement: wholeQuote ?? replacement, objectId: candidate["id"] as? String,
                    versionId: candidate["versionId"] as? String,
                    snapshotId: candidate["snapshotId"] as? String,
                    usageObjectId: candidate["id"] as? String, projectId: projectId,
                    rankingReason: (candidate["ranking"] as? [String: Any])?["reason"] as? String,
                    // A claimed sentence is marked on its slide or page even when no typed word is.
                    previewText: AssistSuggestionSemantics.passage(of: candidate),
                    shareable: candidate["shareable"] as? Bool ?? true,
                    narrowable: candidate["narrowable"] as? Bool == true)
                suggestion.videoTime = AssistVideoPreview.seconds((candidate["anchor"] as? [String: Any])?["time"])
                suggestion.joinsTyping = claimType == "QUOTED_PHRASE"
                suggestion.detailDescribesSource = candidate["detail"] is String
                suggestion.opensPassagePicker = PassageDocument.opensPicker(candidate: candidate)
                append(suggestion, rankedBy: candidate)
            }
        }
        // The server ranks every suggestion in one order, which its groups only
        // split up: a file named exactly goes above sentences that share a word.
        return results.enumerated()
            .sorted { ($0.element.rankOrder, $0.offset) < ($1.element.rankOrder, $1.offset) }
            .map(\.element.suggestion)
    }
}
