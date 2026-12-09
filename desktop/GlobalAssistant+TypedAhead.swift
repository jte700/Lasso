// The card keeps up with fast typing. Letters typed on narrow the list on
// screen at once to what still spells them (TypedAhead.swift), and an answer
// for words typed past shows what fits the words there now, instead of being
// dropped because a key arrived while it was found.

import Cocoa

extension GlobalAssistant {
    /// Suggestions found for `answered` that still fit `current`, their typed
    /// spans carried to its caret. Nil when the field changed in any other way
    /// or nothing still fits.
    static func typedAhead(_ suggestions: [AssistSuggestion], answered: CaretContext,
                           current: CaretContext) -> [AssistSuggestion]? {
        guard CFEqual(answered.element, current.element), answered.windowStart == current.windowStart,
              answered.diagnosis == current.diagnosis else { return nil }
        if answered.text == current.text, answered.absoluteCaret == current.absoluteCaret {
            return suggestions.isEmpty ? nil : suggestions
        }
        guard let typed = TypedAhead.typedOn(from: answered.text, to: current.text),
              answered.absoluteCaret < 0 || current.absoluteCaret == answered.absoluteCaret + typed.utf16.count
        else { return nil }
        let kept = suggestions.compactMap { suggestion -> AssistSuggestion? in
            guard let carried = TypedAhead.carry(suggestion.replacement, inserting: suggestion.insertText,
                                                 typed: typed) else { return nil }
            var following = suggestion
            following.replacement = carried
            return following
        }
        return kept.isEmpty ? nil : kept
    }

    /// The list on screen follows letters typed on since it was found.
    func followTypingAhead(_ current: CaretContext) {
        guard panel?.isVisible == true, mayCarryList, let shown = displayedPrediction,
              shown.source == nil, !shown.hasRowMates, shown.context.text != current.text,
              let kept = Self.typedAhead(view.suggestions, answered: shown.context, current: current)
        else { return }
        presentCarried(kept, answering: current, heading: nil, path: .typedAhead)
    }

    /// An answer for `answered`, which keys have typed past, shown for the
    /// field as last read where it still fits. An empty answer changes nothing:
    /// the answer for the words there now decides.
    func adoptLateAnswer(_ suggestions: [AssistSuggestion], heading: String?,
                         focus: LinkedSourceMemory.Source?, hasRowMates: Bool, answered: CaretContext) {
        guard focus == nil, !hasRowMates, mayCarryList, let current = newestRead,
              let kept = Self.typedAhead(suggestions, answered: answered, current: current) else { return }
        presentCarried(kept, answering: current, heading: heading ?? "dependency", path: .lateAnswer)
    }

    /// Ordinary typing, with no focus, held list, word choice, writer or dictation in play.
    private var mayCarryList: Bool {
        guard isEnabled, view.mode == .suggestions, view.wordChoice == nil, !isDictating,
              focusedSource == nil, focusLanding == nil, writer.session == nil,
              !escapeQuiet.isHolding, popupHost != nil, popupCaret != nil else { return false }
        if let panel, PassagePickerController.shared.isPresented(in: panel)
            || SheetPickerController.shared.isPresented(in: panel)
            || ShareComposerController.shared.isPresented(in: panel) { return false }
        return true
    }

    private func presentCarried(_ suggestions: [AssistSuggestion], answering current: CaretContext, heading: String?,
                                path: KeystrokeTiming.Path) {
        guard let host = popupHost, CFEqual(host.element, current.element) else { return }
        context = current
        view.sourceScoped = false
        view.stepBackName = nil
        view.returnFocusName = linkedSources.canMoveIn(focusedOn: nil, selected: nil) ? linkedSources.recent?.text : nil
        if let heading { view.title = heading }
        // As for any answer, new words put the highlight back on the first row.
        if answeredText != current.text { view.selected = 0 }
        answeredText = current.text
        displayedPrediction = (current, nil, false)
        show(suggestions)
        timeCardShown(path: path, read: timedRead)
    }

    /// The answer for request `serial` came back or was cancelled. True when a
    /// newer read waited for it, and the field should now be asked about again.
    func answerArrived(_ serial: Int) -> Bool {
        guard serial == requestSerial else { return false }
        request = nil
        defer { askAfterAnswer = false }
        return askAfterAnswer
    }

    /// Stops the answer in flight; nothing waits for it.
    func cancelPrediction() {
        request?.cancel()
        request = nil
        askAfterAnswer = false
    }
}
