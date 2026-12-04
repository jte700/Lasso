// Linked words carried through the clipboard. Copying or cutting text that
// holds words accepted with Tab remembers which sources those words came from
// and where they sit in the copied text; pasting that clipboard into any app
// links the pasted words to the same sources. Only the rules live here, so they
// can be checked without a host app; the watching is in ReferencePasteWatch.swift.

import Foundation

/// A linked phrase inside copied text.
struct CarriedReference: Equatable {
    /// The link the words had where they were copied from.
    let reference: DependencyReference
    /// Where its words sit in the copied text, in UTF-16 units.
    let range: Range<Int>

    static func == (left: CarriedReference, right: CarriedReference) -> Bool {
        left.reference.id == right.reference.id && left.range == right.range
    }

    /// The same source at the same place, whichever link it was read from.
    func sameSource(as other: CarriedReference) -> Bool {
        range == other.range && reference.objectId == other.reference.objectId
            && reference.versionId == other.reference.versionId && reference.snapshotId == other.reference.snapshotId
    }
}

enum ReferenceClipboard {
    /// A copy longer than this is a document, not a passage, and is not read.
    static let longestCopy = 200_000

    /// Line breaks and non-breaking spaces read alike whichever app wrote them.
    /// One unit stays one unit, so offsets hold.
    static func comparable(_ units: [UInt16]) -> [UInt16] {
        units.map { unit in
            switch unit {
            case 13, 0x2028, 0x2029: return 10
            case 0xA0, 0x202F: return 32
            default: return unit
            }
        }
    }

    static func comparable(_ anchor: TextAnchor) -> TextAnchor {
        func clean(_ text: String) -> String { String(decoding: comparable(Array(text.utf16)), as: UTF16.self) }
        return TextAnchor(text: clean(anchor.text), prefixContext: clean(anchor.prefixContext),
                          suffixContext: clean(anchor.suffixContext), approximateOffset: anchor.approximateOffset)
    }

    static func isSpace(_ unit: UInt16) -> Bool {
        [9, 10, 11, 12, 13, 32, 0xA0, 0x202F, 0x2028, 0x2029].contains(unit)
    }

    /// The copied text without the whitespace either side, which apps add or
    /// drop as they copy and paste.
    static func core(of units: [UInt16]) -> Range<Int> {
        var start = 0
        var end = units.count
        while start < end, isSpace(units[start]) { start += 1 }
        while end > start, isSpace(units[end - 1]) { end -= 1 }
        return start..<end
    }

    // MARK: Copying

    /// The linked phrases a copy holds. `document` is the text it was copied
    /// from, read just after the copy; `selection` is the host's selection then,
    /// trusted only where the document's own words there are the copy's.
    /// `references` are that document's links, with any whose words just left it.
    ///
    /// A copy leaves its words in the document, so they are found there and a
    /// link is carried only when its phrase lies inside them. A cut takes them
    /// out, so a link is carried only when its phrase has just gone from the
    /// document and is found in the copy.
    static func carried(copied: String, document: String?, selection: Range<Int>?,
                        references: [DependencyReference]) -> [CarriedReference] {
        let copiedUnits = comparable(Array(copied.utf16))
        let core = Self.core(of: copiedUnits)
        // A document that could not be read says nothing about where the words were.
        guard let document, !core.isEmpty, copiedUnits.count <= longestCopy, !references.isEmpty else { return [] }
        let wanted = Array(copiedUnits[core])
        let page = comparable(Array(document.utf16))

        var placed: [String: Range<Int>] = [:]
        // How well each link's surroundings still match where it resolves; nil when its words are gone.
        var standing: [(reference: DependencyReference, evidence: Int?)] = []
        for reference in references {
            let anchor = comparable(reference.anchor)
            switch TextAnchorResolver.resolve(anchor, in: page) {
            case .resolved(let range):
                placed[reference.id] = range
                standing.append((reference, evidence(anchor, at: range.lowerBound, in: page)))
            case .unresolved(.textMissing): standing.append((reference, nil))
            case .unresolved(.ambiguous): break
            }
        }

        // Apps differ over the spaces and line breaks they copy, so the copy
        // is looked for with each run of whitespace read as one space.
        let copy = Collapsed(wanted)
        let text = Collapsed(page)
        let occurrences = TextAnchorResolver.indices(of: copy.units, in: text.units)
        guard occurrences.isEmpty else {
            func held(at start: Int) -> [CarriedReference] {
                references.compactMap { reference -> CarriedReference? in
                    guard let range = placed[reference.id], let first = text.position(of: range.lowerBound),
                          let last = text.position(of: range.upperBound - 1),
                          first >= start, last < start + copy.units.count else { return nil }
                    let lower = core.lowerBound + copy.origin[first - start]
                    let upper = core.lowerBound + copy.origin[last - start] + 1
                    return CarriedReference(reference: reference, range: lower..<upper)
                }.sorted { $0.range.lowerBound < $1.range.lowerBound }
            }
            if let selection, selection.lowerBound >= 0, selection.upperBound <= page.count {
                let selected = Array(page[selection])
                let trimmed = Self.core(of: selected)
                if !trimmed.isEmpty, Collapsed(Array(selected[trimmed])).units == copy.units,
                   let start = text.position(of: selection.lowerBound + trimmed.lowerBound) {
                    return held(at: start)
                }
            }
            // With no selection to say which copy of the words it was, each
            // place must hold the same sources at the same places, or none is carried.
            let readings = occurrences.map(held(at:))
            let first = readings[0]
            let agree = readings.allSatisfy { reading in
                reading.count == first.count && zip(reading, first).allSatisfy { $0.sameSource(as: $1) }
            }
            return agree ? first : []
        }

        // The same words left elsewhere in the document can still hold a cut
        // link's phrase; it goes with the cut when the copy matches what was
        // written around it better than the place it now resolves to.
        var found: [(carried: CarriedReference, evidence: Int)] = []
        for (reference, left) in standing {
            guard let located = locate(comparable(reference.anchor), in: copiedUnits, within: core) else { continue }
            if let left, located.evidence <= left { continue }
            found.append((CarriedReference(reference: reference, range: located.range), located.evidence))
        }
        // Two links can claim the same words; the one whose surroundings match better keeps them.
        var kept: [CarriedReference] = []
        for candidate in found.sorted(by: { $0.evidence > $1.evidence }) where !kept.contains(where: {
            $0.range.overlaps(candidate.carried.range)
        }) {
            kept.append(candidate.carried)
        }
        return kept.sorted { $0.range.lowerBound < $1.range.lowerBound }
    }

    /// A phrase's place in copied text: its only occurrence, or the one whose
    /// surroundings match the link's own clearly better than any other.
    private static func locate(_ anchor: TextAnchor, in units: [UInt16],
                               within core: Range<Int>) -> (range: Range<Int>, evidence: Int)? {
        let needle = Array(anchor.text.utf16)
        let starts = TextAnchorResolver.indices(of: needle, in: units)
            .filter { $0 >= core.lowerBound && $0 + needle.count <= core.upperBound }
        let scored = starts.map { (start: $0, score: evidence(anchor, at: $0, in: units)) }
        guard let best = scored.max(by: { $0.score < $1.score }) else { return nil }
        if scored.count > 1 {
            guard scored.filter({ $0.score == best.score }).count == 1,
                  best.score >= TextAnchorResolver.minimumEvidence else { return nil }
        }
        return (best.start..<(best.start + needle.count), best.score)
    }

    /// How many characters either side of the phrase at `start` are the ones
    /// written around it when it was linked.
    private static func evidence(_ anchor: TextAnchor, at start: Int, in units: [UInt16]) -> Int {
        TextAnchorResolver.commonSuffixLength(Array(anchor.prefixContext.utf16), units, endingAt: start)
            + TextAnchorResolver.commonPrefixLength(Array(anchor.suffixContext.utf16), units,
                                                    startingAt: start + anchor.text.utf16.count)
    }

    /// Text with each run of whitespace read as one space, and where each of
    /// its units came from.
    struct Collapsed {
        private(set) var units: [UInt16] = []
        private(set) var origin: [Int] = []

        init(_ text: [UInt16]) {
            var inSpace = false
            for (index, unit) in text.enumerated() {
                let space = ReferenceClipboard.isSpace(unit)
                if space && inSpace { continue }
                inSpace = space
                units.append(space ? 32 : unit)
                origin.append(index)
            }
        }

        /// Where an original unit sits here; nil for whitespace folded into the run before it.
        func position(of original: Int) -> Int? {
            var low = 0
            var high = origin.count
            while low < high {
                let middle = (low + high) / 2
                if origin[middle] < original { low = middle + 1 } else { high = middle }
            }
            return low < origin.count && origin[low] == original ? low : nil
        }
    }

    // MARK: Pasting

    /// Where pasted words sit, ending at or just before the caret: found whole,
    /// or with their spacing changed, or (an app that restyled them) from
    /// their opening words to the caret
    /// when that stretch is about as long as what was copied. In the copy's
    /// trimmed form, so its `core` maps onto it.
    static func pastedRange(of copied: [UInt16], in window: [UInt16], caret: Int) -> Range<Int>? {
        let copiedUnits = comparable(copied)
        let wanted = Array(copiedUnits[core(of: copiedUnits)])
        guard !wanted.isEmpty else { return nil }
        let page = comparable(window)
        let caret = min(max(0, caret), page.count)
        let slack = 4
        if let start = TextAnchorResolver.indices(of: wanted, in: page)
            .filter({ $0 + wanted.count <= caret + slack }).max() {
            return start..<(start + wanted.count)
        }
        let text = Collapsed(page)
        let copy = Collapsed(wanted)
        if let start = TextAnchorResolver.indices(of: copy.units, in: text.units)
            .filter({ text.origin[$0 + copy.units.count - 1] < caret + slack }).max() {
            return text.origin[start]..<(text.origin[start + copy.units.count - 1] + 1)
        }
        let opening = Array(wanted.prefix(60))
        guard let start = TextAnchorResolver.indices(of: opening, in: page).filter({ $0 < caret }).max() else { return nil }
        var end = caret
        while end > start, isSpace(page[end - 1]) { end -= 1 }
        let length = Double(end - start)
        guard length >= Double(wanted.count) * 0.8, length <= Double(wanted.count) * 1.25 else { return nil }
        return start..<end
    }

    /// Where each carried phrase sits once the copy is pasted at `pasted` in
    /// `window`: at its own offset in the copy when its words are there, or
    /// else the nearest place inside the pasted words that has them. A phrase
    /// that cannot be told apart is left unlinked rather than guessed.
    static func placed(_ carried: [CarriedReference], copied: [UInt16], pasted: Range<Int>,
                       in window: [UInt16]) -> [(carried: CarriedReference, range: Range<Int>)] {
        let page = comparable(window)
        guard pasted.lowerBound >= 0, pasted.upperBound <= page.count else { return [] }
        let start = core(of: comparable(copied)).lowerBound
        var result: [(carried: CarriedReference, range: Range<Int>)] = []
        for item in carried {
            let phrase = comparable(Array(item.reference.anchor.text.utf16))
            guard !phrase.isEmpty else { continue }
            let expected = pasted.lowerBound + item.range.lowerBound - start
            var range: Range<Int>?
            if expected >= pasted.lowerBound, expected + phrase.count <= pasted.upperBound,
               Array(page[expected..<(expected + phrase.count)]) == phrase {
                range = expected..<(expected + phrase.count)
            } else {
                let inside = TextAnchorResolver.indices(of: phrase, in: Array(page[pasted]))
                    .map { $0 + pasted.lowerBound }
                    .sorted { abs($0 - expected) < abs($1 - expected) }
                if let nearest = inside.first,
                   inside.count == 1 || abs(inside[1] - expected) > abs(nearest - expected) {
                    range = nearest..<(nearest + phrase.count)
                }
            }
            guard let range, !result.contains(where: { $0.range.overlaps(range) }) else { continue }
            result.append((item, range))
        }
        return result
    }

    /// Whether one of `existing` already links these words to the same source,
    /// as a cut put back where it came from is. `window` begins at `windowStart`
    /// in its document.
    static func alreadyLinked(_ range: Range<Int>, to objectId: String, among existing: [DependencyReference],
                              in window: [UInt16], windowStart: Int) -> Bool {
        let page = comparable(window)
        return existing.contains { reference in
            guard reference.objectId == objectId else { return false }
            var anchor = comparable(reference.anchor)
            anchor = TextAnchor(text: anchor.text, prefixContext: anchor.prefixContext, suffixContext: anchor.suffixContext,
                                approximateOffset: anchor.approximateOffset - windowStart)
            return TextAnchorResolver.resolve(anchor, in: page) == .resolved(range)
        }
    }
}

/// Clipboard contents Lasso wrote itself: what it borrowed the clipboard for
/// while inserting, and the person's own clipboard put back after. Neither is
/// a copy the person made. Written on the Accessibility queue, read on main.
enum ClipboardWrites {
    enum Kind { case borrowed, restored }

    private static let lock = NSLock()
    private static var writing = 0
    private static var written: [(change: Int, kind: Kind)] = []

    /// Wraps a write, so a change seen while it runs is known to be Lasso's.
    static func write(_ kind: Kind, changeCount: () -> Int, _ body: () -> Void) {
        lock.lock(); writing += 1; lock.unlock()
        body()
        let change = changeCount()
        lock.lock()
        writing -= 1
        written.append((change, kind))
        if written.count > 32 { written.removeFirst(written.count - 32) }
        lock.unlock()
    }

    /// Whether Lasso is writing the clipboard right now.
    static var isWriting: Bool {
        lock.lock(); defer { lock.unlock() }
        return writing > 0
    }

    /// Which write of Lasso's made this change, if one did.
    static func kind(of change: Int) -> Kind? {
        lock.lock(); defer { lock.unlock() }
        return written.last(where: { $0.change == change })?.kind
    }
}
