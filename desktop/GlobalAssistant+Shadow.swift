// The card asks about the field as a key should have left it, before the field
// is read (ShadowText.swift). Measured on 2026-12-08, the wait between a key
// and the field's read, and the read itself, were half of each key's time to
// the card, and keys closer together than a whole cycle froze the card until
// typing paused. Asking at the key keeps each cycle under the gap between
// keys. The field's own read still follows each key, and the answer shows only
// once the field is found to hold the text it answers.

import Cocoa

extension GlobalAssistant {
    /// How long the field as last known may be typed on before only a read is trusted.
    static let knownFieldLife: TimeInterval = 2

    /// A key passed to the app: what it typed, when the key alone says. Any
    /// other key may have moved the caret or changed the text in other ways.
    func noteHostKeyTyped(keyCode: Int64, flags: CGEventFlags, characters: String?) {
        hostKeys += 1
        lastHostKeyAt = Date()
        typedEdit = ShadowText.edit(keyCode: keyCode, flags: flags, characters: characters)
        if typedEdit == nil { knownField = nil }
    }

    /// The edit of the key being followed, taken once.
    func takeTypedEdit() -> ShadowText.Edit? {
        defer { typedEdit = nil }
        return typedEdit
    }

    /// A read begun after every key so far, long enough after the last for the
    /// app to have taken it, is the field as it is.
    func noteFieldRead(_ field: CaretContext?, keysBefore: Int, begunAt: Date) {
        guard keysBefore == hostKeys,
              begunAt.timeIntervalSince(lastHostKeyAt) >= Self.typingSettleTime else { return }
        knownField = field.map { ($0, Date()) }
    }

    /// Asks about the field as the key just typed should have left it.
    func askAheadOfRead(typed edit: ShadowText.Edit?) {
        guard let edit, let known = knownField, Date().timeIntervalSince(known.at) < Self.knownFieldLife,
              let next = Self.typing(edit, into: known.field) else {
            knownField = nil
            return
        }
        knownField = (next, Date())
        guard let serverURL, mayAskAhead(about: next) else { return }
        requestPrediction(for: next, serverURL: serverURL, ahead: true)
    }

    /// Ordinary typing in the field the card follows, with nothing else
    /// deciding what the field's read should lead to.
    private func mayAskAhead(about field: CaretContext) -> Bool {
        guard isEnabled, !projectIds.isEmpty, view.mode == .suggestions, debounce?.isValid == true,
              writer.session == nil, writer.offered == nil, !isDictating, !escapeQuiet.isHolding,
              let host = popupHost, CFEqual(host.element, field.element),
              WriterPrompt.find(in: field.text) == nil,
              field.text.trimmingCharacters(in: .whitespacesAndNewlines).count >= Self.minimumTypedCharacters
        else { return false }
        if let app = Self.frontmostBundleID, !SuggestionApps.shared.allows(app) { return false }
        return true
    }

    /// `field` once `edit` is made at its caret. A selection is replaced by
    /// typing, which is left to the field's read.
    static func typing(_ edit: ShadowText.Edit, into field: CaretContext) -> CaretContext? {
        guard field.selectionLength == 0,
              let typed = ShadowText.apply(edit, to: field.text, cursor: field.cursor) else { return nil }
        let moved = typed.cursor - field.cursor
        return CaretContext(text: typed.text, cursor: typed.cursor, windowStart: field.windowStart,
                            absoluteCaret: field.absoluteCaret < 0 ? field.absoluteCaret : field.absoluteCaret + moved,
                            selectionLength: 0, caretRect: field.caretRect, element: field.element,
                            diagnosis: field.diagnosis)
    }

    /// An answer asked ahead did not show: the app had not taken the key yet,
    /// or the field holds something else (autocorrect, an input method, a click).
    func noteShadowMiss(fieldBehind: Bool) {
        let app = Self.frontmostBundleID ?? "unknown"
        latencyLog.debug("\(app, privacy: .public) shadow miss: \(fieldBehind ? "field behind" : "field differs", privacy: .public)")
    }

    /// Whether a read found the field as it was asked about ahead of the read.
    static func sameField(_ asked: CaretContext, _ read: CaretContext) -> Bool {
        CFEqual(asked.element, read.element) && asked.text == read.text && asked.cursor == read.cursor
            && asked.windowStart == read.windowStart && asked.absoluteCaret == read.absoluteCaret
    }
}
