// Where an AI writer's cited phrases sit in a field once Lasso has written them.
//
// A field does not always read back exactly what was written, ending at the
// caret, the moment the write is made: Word reports line breaks as carriage
// returns, Outlook and web editors can show a long write a moment late, a
// list may be restyled, a quote curled or a blank line merged. So a cited
// phrase is not found by counting back from the caret. What was written is
// lined up with the end of the field, letter by letter with spaces and line
// breaks left out, and each phrase is linked where all of its own letters lie
// together in that alignment. A phrase the field does not hold whole is left
// unlinked, never linked to other words.

import Foundation

/// A phrase the writer cited, where it sits in the answer as Lasso wrote it.
struct WrittenCitation {
    /// UTF-16 offsets in the answer as written.
    let range: Range<Int>
    let source: WriterSource
    var linked = false

    /// The cited phrases of a write that begins `start` units into the answer.
    /// A phrase's link hugs its words, not the spaces it was given with.
    static func of(_ pieces: [WriterPiece], from start: Int) -> [WrittenCitation] {
        var offset = start
        var found: [WrittenCitation] = []
        for piece in pieces {
            let units = Array(piece.text.utf16)
            defer { offset += units.count }
            guard let source = piece.source else { continue }
            let leading = units.prefix(while: CitationPlacement.isSpace).count
            let trailing = units.reversed().prefix(while: CitationPlacement.isSpace).count
            guard leading + trailing < units.count else { continue }
            found.append(WrittenCitation(range: (offset + leading)..<(offset + units.count - trailing), source: source))
        }
        return found
    }
}

enum CitationPlacement {
    /// For each of `spans` (UTF-16 ranges in `written`), its range in `field`,
    /// the text before the caret as read back; nil where the field does not
    /// hold that phrase whole where the write landed. `typedAfter` is how many
    /// letters may follow the write, typed since it was made.
    static func ranges(of spans: [Range<Int>], written: [UInt16], in field: [UInt16],
                       typedAfter: Int = 0) -> [Range<Int>?] {
        let none = [Range<Int>?](repeating: nil, count: spans.count)
        let words = Letters(written)
        guard !words.keys.isEmpty else { return none }
        // Only the end of the field can hold the write, with room for a host's restyling.
        let reach = min(field.count, written.count + written.count / 2 + 64 + 2 * max(0, typedAfter))
        let regionStart = field.count - reach
        let letters = Letters(Array(field[regionStart...]))
        guard !letters.keys.isEmpty else { return none }
        let pairs = alignment(of: words.keys, with: letters.keys, slack: 24 + max(0, typedAfter))

        // The write must end where the field ends, apart from words the caller
        // says may have been typed since: otherwise a write the field has not
        // shown yet would be lined up with whatever came before it. Most of it
        // must be there, all of it when it is short, so a short figure is not
        // lined up with the same figure written earlier; a third may differ,
        // since a host that rewrites one date or figure in a short sentence
        // changes that much of it, and that phrase alone is then left unlinked.
        let matched = pairs.compactMap { $0 }
        let needed = words.keys.count <= 8 ? words.keys.count : Int((Double(words.keys.count) * 2 / 3).rounded(.up))
        guard matched.count >= needed, let lastMatch = matched.last,
              lastMatch >= letters.keys.count - 1 - 2 - max(0, typedAfter) else { return none }

        return spans.map { span in
            let inSpan = words.at.indices.filter { span.contains(words.at[$0]) }
            guard let first = inSpan.first, let last = inSpan.last else { return nil }
            var mapped: [Int] = []
            for index in first...last {
                guard let found = pairs[index] else { return nil }
                if let previous = mapped.last, found != previous + 1 { return nil }
                mapped.append(found)
            }
            guard let start = mapped.first, let end = mapped.last else { return nil }
            return (regionStart + letters.at[start])..<(regionStart + letters.at[end] + 1)
        }
    }

    /// For each letter of `written`, the letter of `field` it lines up with,
    /// walking back from the end, where the write is. Where they differ (a
    /// letter the host dropped or added, words typed after), the walk passes
    /// over the fewest letters, at most `slack` on either side, after which
    /// four letters agree again; where none do, the rest stays unmatched. Its
    /// work and memory grow with the text, never with its square.
    static func alignment(of written: [UInt16], with field: [UInt16], slack: Int = 24) -> [Int?] {
        var pairs = [Int?](repeating: nil, count: written.count)
        func agree(_ left: Int, _ right: Int) -> Bool {
            let length = min(4, left + 1, right + 1)
            return (0..<length).allSatisfy { written[left - $0] == field[right - $0] }
        }
        var left = written.count - 1
        var right = field.count - 1
        walk: while left >= 0, right >= 0 {
            if written[left] == field[right] {
                pairs[left] = right
                left -= 1
                right -= 1
                continue
            }
            for skipped in 1...(2 * slack) {
                for fromWritten in max(0, skipped - slack)...min(skipped, slack) {
                    let fromField = skipped - fromWritten
                    guard left - fromWritten >= 0, right - fromField >= 0,
                          agree(left - fromWritten, right - fromField) else { continue }
                    left -= fromWritten
                    right -= fromField
                    continue walk
                }
            }
            break
        }
        return pairs
    }

    /// Spaces, line and paragraph breaks of any kind, and what a host puts in
    /// a line for a picture: none of them decide where words are.
    static func isSpace(_ unit: UInt16) -> Bool {
        switch unit {
        case 0x09...0x0D, 0x20, 0x85, 0xA0, 0x1680, 0x2000...0x200B, 0x2028, 0x2029, 0x202F, 0x205F, 0x2060,
             0x3000, 0xFEFF, 0xFFFC: return true
        default: return false
        }
    }

    /// A letter as hosts may restyle it: capitals, curled quotes and the dashes AutoCorrect writes.
    static func key(_ unit: UInt16) -> UInt16 {
        switch unit {
        case 0x41...0x5A: return unit + 0x20
        case 0x2018, 0x2019, 0x201A, 0x201B, 0x2032: return 0x27
        case 0x201C, 0x201D, 0x201E, 0x201F, 0x2033: return 0x22
        case 0x2010...0x2015, 0x2212: return 0x2D
        default: return unit
        }
    }

    /// The letters of some text, and where each one is in it.
    private struct Letters {
        var keys: [UInt16] = []
        var at: [Int] = []

        init(_ units: [UInt16]) {
            for (index, unit) in units.enumerated() where !CitationPlacement.isSpace(unit) {
                keys.append(CitationPlacement.key(unit))
                at.append(index)
            }
        }
    }
}
