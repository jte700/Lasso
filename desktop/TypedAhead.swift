// Letters typed on after a list was found. The card keeps the suggestions that
// still spell everything typed, with their typed span carried to the caret, so
// the list follows fast typing at once instead of waiting for the server, and
// an answer for words typed past can still be shown for the words there now.

import Foundation

enum TypedAhead {
    /// What was typed at the end of `answered` to make `current`, when nothing
    /// before it changed. A new line ends the list's words.
    static func typedOn(from answered: String, to current: String) -> String? {
        let before = Array(answered.utf16), after = Array(current.utf16)
        guard after.count > before.count, after.starts(with: before) else { return nil }
        let typed = String(decoding: after[before.count...], as: UTF16.self)
        guard !typed.contains(where: \.isNewline) else { return nil }
        return typed
    }

    /// `replacement` once `typed` follows it at the caret, when what Tab writes
    /// still begins with every letter of the span, in any case. A space typed
    /// after the span is kept after it, as one typed before the answer is.
    static func carry(_ replacement: CompletionReplacement?, inserting insert: String,
                      typed: String) -> CompletionReplacement? {
        guard let replacement else { return nil }
        let span = replacement.expectedText + typed
        let spelled = String(span.reversed().drop(while: { $0 == " " || $0 == "\t" }).reversed())
        guard spelled.contains(where: { !$0.isWhitespace }),
              insert.range(of: spelled, options: [.anchored, .caseInsensitive]) != nil else { return nil }
        let kept = String(decoding: span.utf16.dropFirst(spelled.utf16.count), as: UTF16.self)
        return CompletionReplacement(start: replacement.start, expectedText: span, preservedSuffix: kept)
    }
}
