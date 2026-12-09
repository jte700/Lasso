// The field as the keys typed into it since it was read should have left it.
// Apple's text system answers from text it already holds; Lasso has to read
// the field through Accessibility, which means waiting for the app to take the
// key first. For a plain character or Backspace the new text is known without
// that wait, so the card asks about it at once. The answer is checked against
// the field before it shows, and anything else a key may do (an accent, an
// input method, a shortcut) is left to the field's read.

import CoreGraphics

enum ShadowText {
    enum Edit: Equatable {
        case insert(String)
        case deleteBackward
    }

    private static let deleteKey: Int64 = 51

    /// What a key does to the text at the caret, when that can be known from the key alone.
    static func edit(keyCode: Int64, flags: CGEventFlags, characters: String?) -> Edit? {
        // Command and Control are shortcuts; Option may begin an accent or take a whole word.
        guard flags.intersection([.maskCommand, .maskControl, .maskAlternate]).isEmpty else { return nil }
        if keyCode == deleteKey { return .deleteBackward }
        guard let characters, characters.count == 1, characters.unicodeScalars.allSatisfy(isTyped) else { return nil }
        return .insert(characters)
    }

    /// `text` once `edit` is made at `cursor` (UTF-16 units), and the caret after it.
    static func apply(_ edit: Edit, to text: String, cursor: Int) -> (text: String, cursor: Int)? {
        let units = text.utf16
        guard cursor >= 0, cursor <= units.count,
              let caret = units.index(units.startIndex, offsetBy: cursor).samePosition(in: text) else { return nil }
        switch edit {
        case .insert(let typed):
            return (String(text[..<caret]) + typed + String(text[caret...]), cursor + typed.utf16.count)
        case .deleteBackward:
            guard caret > text.startIndex else { return nil }
            let start = text.index(before: caret)
            let removed = text[start..<caret].utf16.count
            return (String(text[..<start]) + String(text[caret...]), cursor - removed)
        }
    }

    /// A character that is written as itself: not a control character, nor
    /// the private-use codes macOS gives arrows and function keys.
    private static func isTyped(_ scalar: Unicode.Scalar) -> Bool {
        let value = scalar.value
        return value >= 0x20 && value != 0x7F && !(0xF700...0xF8FF).contains(value)
    }
}
