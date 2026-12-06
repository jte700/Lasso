// What a sources page counts and measures before it draws: the top row's
// figures for the whole library or one directory, how a clicked column ranks
// the files, which of the table's columns fit, and which files a choice keeps.
// Plain values throughout, so all of it is checked without a window.

import Cocoa

/// What the sources page's top row counts for the whole library or one
/// directory: its kinds of file for the Filter menu, the files changed this
/// week, and the shared links.
struct LoopLibrarySummary {
    var total = 0
    /// Kinds of file, most numerous first.
    var kinds: [(kind: String, count: Int)] = []
    var changedThisWeek = 0
    var activeLinks = 0
    var allLinks = 0
    var driftedLinks = 0
    var expiringLinks = 0

    init(sources: [LoopSource], history: [LoopHistoryEntry], links: [LoopOutgoingLink], directoryId: String?,
         now: Date = Date()) {
        var counts: [String: Int] = [:]
        for source in sources where directoryId == nil || source.directoryId == directoryId {
            total += 1
            counts[source.kind, default: 0] += 1
        }
        kinds = counts.map { (kind: $0.key, count: $0.value) }.sorted { ($0.count, $1.kind) > ($1.count, $0.kind) }

        let week = now.addingTimeInterval(-7 * 24 * 3600)
        var changedSeen = Set<String>()
        for entry in history where directoryId == nil || entry.directoryId == directoryId {
            // A directory being added is not a change to its files.
            guard let at = entry.at, at >= week, entry.change != "directory-added" else { continue }
            if let id = entry.fileId {
                if changedSeen.insert(id).inserted { changedThisWeek += 1 }
            } else {
                changedThisWeek += entry.fileCount ?? 0
            }
        }

        let soon = now.addingTimeInterval(7 * 24 * 3600)
        for link in links where directoryId == nil || link.directoryId == directoryId {
            allLinks += 1
            guard link.status == "active" else { continue }
            activeLinks += 1
            if link.drifted { driftedLinks += 1 }
            if let expires = link.expiresAt, expires <= soon { expiringLinks += 1 }
        }
    }

    /// How many files the Filter menu's choice keeps.
    func count(of filter: LoopKindFilter) -> Int {
        filter == .all ? total : kinds.filter { LoopKindFilter.keeping($0.kind) == filter }.reduce(0) { $0 + $1.count }
    }
}

/// A column of the sources table clicked to rank the files by it: the first
/// click lists the top 30, most first, the second the bottom 30, least first,
/// and the third the whole list again.
struct LoopRank: Equatable {
    enum Column: Equatable { case usage, edited }

    let column: Column
    let mostFirst: Bool

    static let limit = 30

    /// What a click on a column's header makes of the ranking shown.
    static func after(_ current: LoopRank?, clicking column: Column) -> LoopRank? {
        guard let current, current.column == column else { return LoopRank(column: column, mostFirst: true) }
        return current.mostFirst ? LoopRank(column: column, mostFirst: false) : nil
    }

    /// The files this ranking keeps, in its order. Ties go by the newest edit,
    /// then by name; a file with no date sits last either way.
    func ranked(_ sources: [LoopSource]) -> [LoopSource] {
        let sorted = sources.sorted { left, right in
            switch column {
            case .usage:
                let l = left.counts.total, r = right.counts.total
                if l != r { return mostFirst ? l > r : l < r }
                return Self.newerFirst(left, right)
            case .edited:
                switch (left.modifiedAt, right.modifiedAt) {
                case let (l?, r?) where l != r: return mostFirst ? l > r : l < r
                case (_?, nil): return true
                case (nil, _?): return false
                default: return left.path.localizedStandardCompare(right.path) == .orderedAscending
                }
            }
        }
        return Array(sorted.prefix(Self.limit))
    }

    private static func newerFirst(_ left: LoopSource, _ right: LoopSource) -> Bool {
        let l = left.modifiedAt ?? .distantPast, r = right.modifiedAt ?? .distantPast
        return l != r ? l > r : left.path.localizedStandardCompare(right.path) == .orderedAscending
    }

    /// "most used first".
    var order: String {
        switch (column, mostFirst) {
        case (.usage, true): return "most used first"
        case (.usage, false): return "least used first"
        case (.edited, true): return "last edited first"
        case (.edited, false): return "edited longest ago first"
        }
    }

    /// The list's caption, from the count before ranking: "Top 30 of 82 files · most used first".
    func caption(of count: Int) -> String {
        let files = count == 1 ? "1 file" : "\(count.formatted()) files"
        let part = count > Self.limit ? "\(mostFirst ? "Top" : "Bottom") \(Self.limit) of \(files)" : files
        return "\(part) \u{00B7} \(order)"
    }

    /// What clicking a column's header will do, said on hover.
    static func help(_ current: LoopRank?, clicking column: Column) -> String {
        guard let next = after(current, clicking: column) else { return "Show every file again" }
        return "Show the \(next.mostFirst ? "top" : "bottom") \(limit), \(next.order)"
    }
}

/// Which of the table's columns fit the page. The file, its status and its date always show.
struct LoopTableColumns: Equatable {
    static let kindWidth: CGFloat = 108
    static let directoryWidth: CGFloat = 156
    static let statusWidth: CGFloat = 126
    static let usageWidth: CGFloat = 150
    static let whenWidth: CGFloat = 108

    let kind: Bool
    let directory: Bool
    let usage: Bool

    init(width: CGFloat, showsDirectory: Bool) {
        usage = width >= 640
        kind = width >= 540
        directory = showsDirectory && width >= 880
    }
}

/// Which of the listed files a sources page keeps.
enum LoopUseFilter: String, CaseIterable, Identifiable {
    case all, used, shared

    var id: String { rawValue }

    func keeps(_ source: LoopSource) -> Bool {
        switch self {
        case .all: return true
        case .used: return source.counts.total > 0
        case .shared: return source.activeShares > 0
        }
    }
}

/// Pausing or resuming one directory, as the opening's ticks ask.
struct LoopDirectoryChange: Equatable {
    let id: String
    let active: Bool
}

/// Which directories are ticked in the opening's directories step. Each
/// starts ticked if Lasso reads it now; untouched, nothing changes. Connected
/// apps stay ticked: they are switched on and off where they were connected.
struct LoopDirectoryTicks: Equatable {
    private(set) var ticked: Set<String> = []
    private(set) var seen: Set<String> = []

    /// Takes in directories not met before, such as one just added, ticked as they are now.
    mutating func meet(_ directories: [LoopDirectory]) {
        for directory in directories where !seen.contains(directory.id) {
            seen.insert(directory.id)
            if directory.active || directory.isApp { ticked.insert(directory.id) }
        }
    }

    func isTicked(_ directory: LoopDirectory) -> Bool { directory.isApp || ticked.contains(directory.id) }

    mutating func toggle(_ directory: LoopDirectory) {
        guard !directory.isApp else { return }
        if ticked.contains(directory.id) { ticked.remove(directory.id) } else { ticked.insert(directory.id) }
    }

    mutating func setAll(_ directories: [LoopDirectory], ticked on: Bool) {
        for directory in directories where !directory.isApp {
            seen.insert(directory.id)
            if on { ticked.insert(directory.id) } else { ticked.remove(directory.id) }
        }
    }

    /// The directories to pause or resume so Lasso reads just the ticked ones.
    func changes(_ directories: [LoopDirectory]) -> [LoopDirectoryChange] {
        directories.filter { !$0.isApp && seen.contains($0.id) && ticked.contains($0.id) != $0.active }
            .map { LoopDirectoryChange(id: $0.id, active: ticked.contains($0.id)) }
    }

    func count(_ directories: [LoopDirectory]) -> Int { directories.filter(isTicked).count }
}

/// A moment in one of the tour's demos, which loop: everything a demo draws
/// is worked out from this, so a demo is the same at the same moment.
struct LoopDemoTime {
    enum Curve { case linear, smooth, out, back }

    /// Seconds into the loop.
    let t: Double
    let loop: Double

    /// How far through the span from `start` to `end` the moment is, 0 to 1, eased.
    func ramp(_ start: Double, _ end: Double, curve: Curve = .smooth) -> Double {
        guard end > start else { return t >= end ? 1 : 0 }
        let x = min(1, max(0, (t - start) / (end - start)))
        // Exactly 0 before and 1 after, whatever the curve's arithmetic leaves.
        if x == 0 || x == 1 { return x }
        switch curve {
        case .linear: return x
        case .smooth: return x * x * (3 - 2 * x)
        case .out: return 1 - pow(1 - x, 3)
        case .back:
            // Overshoots a little before settling, as a thing popping into place does.
            let lift = 1.70158
            return 1 + (lift + 1) * pow(x - 1, 3) + lift * pow(x - 1, 2)
        }
    }

    /// Something shown from `start` until `end`, faded in and out over `edge` seconds.
    func span(_ start: Double, _ end: Double, edge: Double = 0.2) -> Double {
        min(ramp(start, start + edge), 1 - ramp(end - edge, end))
    }

    /// A key or button held down for a moment at `at`: 1 while down, 0 otherwise.
    func press(_ at: Double, length: Double = 0.16) -> Double { span(at, at + length, edge: 0.05) }

    /// The whole demo fades in as its loop starts and out before it starts again.
    var fade: Double { min(ramp(0, 0.3), 1 - ramp(loop - 0.5, loop)) }
}

/// Where something moved by a demo is: still at each key, gliding between them.
struct LoopDemoPath {
    let keys: [(at: Double, point: CGPoint)]

    func point(_ time: LoopDemoTime) -> CGPoint {
        guard let first = keys.first, let last = keys.last else { return .zero }
        if time.t <= first.at { return first.point }
        if time.t >= last.at { return last.point }
        for (from, to) in zip(keys, keys.dropFirst()) where time.t <= to.at {
            let x = CGFloat(time.ramp(from.at, to.at))
            return CGPoint(x: from.point.x + (to.point.x - from.point.x) * x, y: from.point.y + (to.point.y - from.point.y) * x)
        }
        return last.point
    }
}

/// A spring as the motion studies write them, stiffness and damping, stepped
/// by hand each frame (their shared motion.js).
struct LoopSpring {
    var x: Double
    var v: Double = 0
    var t: Double
    var k: Double
    var c: Double

    init(_ x: Double, _ k: Double, _ c: Double) {
        self.x = x
        t = x
        self.k = k
        self.c = c
    }

    /// With Reduce Motion the spring is critically damped, so it never overshoots.
    mutating func tune(_ spring: (k: Double, c: Double), reduce: Bool = false) {
        k = spring.k
        c = reduce ? 2 * spring.k.squareRoot() : spring.c
    }

    mutating func step(_ dt: Double) {
        let a = -k * (x - t) - c * v
        v += a * dt
        x += v * dt
    }

    var settled: Bool { abs(x - t) < 0.02 && abs(v) < 0.02 }
}

/// Pull to refresh's numbers, from the motion studies' tokens.css.
enum LoopPullPhysics {
    /// --pull-threshold: points of pull that start a refresh.
    static let threshold = 88.0
    /// Where the page waits while the spinner runs.
    static let hold = 64.0
    /// --pull-hold-ms: how long the spinner runs.
    static let holdSeconds = 1.3
    /// The drop at rest: its centre just under the handle, a quarter of its size.
    static let restY = 5.0
    static let restScale = 0.25
    /// --spring-follow: held by the pointer, no overshoot, no lag.
    static let follow = (k: 900.0, c: 50.0)
    /// --pull-return: the page springing back.
    static let back = (k: 260.0, c: 18.0)
    static let drop = (k: 380.0, c: 20.0)
    static let dropScale = (k: 420.0, c: 18.0)
    static let spinner = (k: 400.0, c: 26.0)

    /// Half speed at first so the threshold is easy to reach, then real resistance.
    static func rubber(_ pulled: Double) -> Double {
        let d = max(0, pulled)
        return d <= 180 ? d * 0.55 : 99 + 60 * (1 - 1 / ((d - 180) * 0.55 / 60 + 1))
    }
}

/// The ways a whole file is shared from The Loop.
enum LoopShareWay: CaseIterable, Identifiable {
    case whole, redacted, marked

    var id: Self { self }

    var scope: ShareAccessScope {
        switch self {
        case .whole: return .document
        case .redacted: return .redacted
        case .marked: return .marked
        }
    }

    var title: String {
        switch self {
        case .whole: return "Whole file"
        case .redacted: return "Redacted"
        case .marked: return "Marked up"
        }
    }

    var detail: String {
        switch self {
        case .whole: return "They see all of it, as it is now."
        case .redacted: return "Cover what they shouldn\u{2019}t see first."
        case .marked: return "Draw and highlight on its pages first."
        }
    }

    /// What the recipient gets, in the send step.
    var promise: String {
        switch self {
        case .whole: return "They get a link to the whole file, with where it came from. Nothing else in your folders is shared."
        case .redacted: return "They get a link to the file with the parts you covered hidden, and nothing else from your folders."
        case .marked: return "They get a link to a copy of its pages with your markings drawn on, and nothing else from your folders."
        }
    }

    /// Why a file cannot be shared this way, or nil when it can.
    func unavailable(for filename: String) -> String? {
        let offered = ShareAccessScope.offered(for: ShareSourceKind(filename: filename), hasCitedPart: false,
                                               markable: ShareSourceKind.isMarkable(filename))
        guard !offered.contains(scope) else { return nil }
        switch self {
        case .whole: return "This file can\u{2019}t be shared as a link."
        case .redacted: return "There is nothing in this file to cover."
        case .marked: return "Only PDFs, Word files and slides."
        }
    }
}

/// Email addresses typed into the share dialog.
enum LoopShareAddress {
    /// Whether what was typed looks enough like an address to become a token.
    static func valid(_ text: String) -> Bool {
        pattern.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) != nil
    }

    /// Compiled once: the field checks what was typed on every key.
    private static let pattern = try! NSRegularExpression(pattern: #"^[^@\s]+@[^@\s]+\.[^@\s]+$"#)
}

/// What the share card works out once for a file, rather than on every
/// redraw: which ways it can be shared, why the others cannot, the way it
/// opens on, and the way ↑ or ↓ reaches from another.
struct LoopShareOptions {
    private let reasons: [LoopShareWay: String]

    init(filename: String) {
        reasons = Dictionary(uniqueKeysWithValues: LoopShareWay.allCases.compactMap { way in
            way.unavailable(for: filename).map { (way, $0) }
        })
    }

    /// Why this file cannot be shared that way, or nil when it can.
    func reason(_ way: LoopShareWay) -> String? { reasons[way] }

    func allows(_ way: LoopShareWay) -> Bool { reasons[way] == nil }

    /// The first way this file can be shared.
    var first: LoopShareWay { LoopShareWay.allCases.first(where: allows) ?? .whole }

    /// The way above (-1) or below (1), passing over ones this file cannot use; nil at either end.
    func step(from way: LoopShareWay, by direction: Int) -> LoopShareWay? {
        let ways = LoopShareWay.allCases
        guard var index = ways.firstIndex(of: way) else { return nil }
        index += direction
        while ways.indices.contains(index) {
            if allows(ways[index]) { return ways[index] }
            index += direction
        }
        return nil
    }
}

/// The Sources page's search, after BeUI's Chip Search: what its panel lists,
/// and how the filters in its bar (chips) are added, marked and kept.
enum LoopChipSearch {
    struct Row: Identifiable, Equatable {
        enum Kind: Equatable { case query, recent, suggestion }
        let id: String
        let label: String
        let kind: Kind
    }

    static let maxChips = 4
    static let maxRecents = 5
    static let maxSuggestions = 6

    static func same(_ a: String, _ b: String) -> Bool {
        a.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == b.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    }

    static func contains(_ term: String, _ query: String) -> Bool { term.lowercased().contains(query.lowercased()) }

    /// The terms offered while typing, each kept with its lower-case bytes, made
    /// once per library read: a library of tens of thousands of files is then
    /// searched in under a millisecond a keystroke, not tens of milliseconds.
    struct Terms {
        let labels: [String]
        fileprivate let keys: [[UInt8]]

        init(_ labels: [String]) {
            self.labels = labels
            keys = labels.map { Array($0.lowercased().utf8) }
        }

        static let none = Terms([])
    }

    /// Whether `needle`'s bytes sit somewhere in `haystack`'s.
    static func holds(_ haystack: [UInt8], _ needle: [UInt8]) -> Bool {
        guard let first = needle.first else { return true }
        guard haystack.count >= needle.count else { return false }
        let last = haystack.count - needle.count
        return haystack.withUnsafeBufferPointer { bytes in
            needle.withUnsafeBufferPointer { wanted in
                var at = 0
                while at <= last {
                    if bytes[at] == first {
                        var matched = 1
                        while matched < wanted.count && bytes[at + matched] == wanted[matched] { matched += 1 }
                        if matched == wanted.count { return true }
                    }
                    at += 1
                }
                return false
            }
        }
    }

    static func rows(query: String, chips: [String], recents: [String], suggestions: [String],
                     limit: Int = maxSuggestions) -> [Row] {
        rows(query: query, chips: chips, recents: recents, terms: Terms(suggestions), limit: limit)
    }

    /// With nothing typed, the recent searches. Otherwise what was typed comes
    /// first, then the recents and suggestions holding it, none twice and none
    /// that is already a chip, at most six of them.
    static func rows(query: String, chips: [String], recents: [String], terms: Terms,
                     limit: Int = maxSuggestions) -> [Row] {
        let typed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !typed.isEmpty else { return recents.map { Row(id: "recent:" + $0, label: $0, kind: .recent) } }
        var seen = Set([typed.lowercased()] + chips.map { $0.lowercased() })
        var matches: [Row] = []
        for term in recents {
            guard matches.count < limit else { break }
            let key = term.lowercased()
            guard !seen.contains(key), contains(term, typed) else { continue }
            seen.insert(key)
            matches.append(Row(id: "recent:" + term, label: term, kind: .recent))
        }
        let needle = Array(typed.lowercased().utf8)
        for (index, key) in terms.keys.enumerated() {
            guard matches.count < limit else { break }
            guard holds(key, needle) else { continue }
            let term = terms.labels[index]
            guard seen.insert(term.lowercased()).inserted else { continue }
            matches.append(Row(id: "suggestion:" + term, label: term, kind: .suggestion))
        }
        return [Row(id: "query:" + typed, label: typed, kind: .query)] + matches
    }

    /// Where the typed words sit in a row's label, drawn heavier there.
    static func highlight(_ text: String, query: String) -> Range<String.Index>? {
        let typed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !typed.isEmpty else { return nil }
        return text.range(of: typed, options: .caseInsensitive)
    }

    struct Added: Equatable {
        enum Outcome: Equatable { case added, existing, full, empty }
        var chips: [String]
        var recents: [String]
        let outcome: Outcome
    }

    /// A term chosen from the panel or typed and entered becomes a chip, unless
    /// it is one already or the bar holds four; it also goes to the top of the
    /// recent searches. A full bar changes nothing, so the typing stays.
    static func add(_ term: String, chips: [String], recents: [String]) -> Added {
        let value = term.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty else { return Added(chips: chips, recents: recents, outcome: .empty) }
        let exists = chips.contains { same($0, value) }
        if !exists && chips.count >= maxChips { return Added(chips: chips, recents: recents, outcome: .full) }
        let kept = Array(([value] + recents.filter { !same($0, value) }).prefix(maxRecents))
        return Added(chips: exists ? chips : chips + [value], recents: kept, outcome: exists ? .existing : .added)
    }

    /// The chip marked for removal after ← (-1) or → (1): ← from the field
    /// marks the last chip, and → past the last one leaves the chips.
    static func step(_ marked: String?, by direction: Int, in chips: [String]) -> String? {
        guard !chips.isEmpty else { return nil }
        let at = marked.flatMap { chips.firstIndex(of: $0) } ?? chips.count
        let next = at + direction
        return next >= chips.count ? nil : chips[max(next, 0)]
    }

    /// Whether every chip is found in the file's name or folders, its directory's name or its kind.
    static func keeps(_ source: LoopSource, chips: [String], directoryName: String) -> Bool {
        chips.allSatisfy { chip in
            let needle = chip.trimmingCharacters(in: .whitespacesAndNewlines)
            return needle.isEmpty || source.path.localizedCaseInsensitiveContains(needle)
                || directoryName.localizedCaseInsensitiveContains(needle)
                || LoopKindFilter.label(for: source.kind).localizedCaseInsensitiveContains(needle)
        }
    }

    /// The terms offered while typing: the directories' names, the kinds of
    /// file there are (the most common first), then the files' names, the
    /// latest edited first. None twice, whatever its case.
    static func suggestions(sources: [LoopSource], directories: [LoopDirectory]) -> [String] {
        var kinds: [String: Int] = [:]
        for source in sources { kinds[LoopKindFilter.label(for: source.kind), default: 0] += 1 }
        let kindTerms = kinds.sorted { $0.value != $1.value ? $0.value > $1.value : $0.key < $1.key }.map(\.key)
        let files = sources.sorted { ($0.modifiedAt ?? .distantPast) > ($1.modifiedAt ?? .distantPast) }.map(\.name)
        var seen = Set<String>()
        return (directories.map(\.name) + kindTerms + files).filter { term in
            seen.insert(term.lowercased()).inserted
        }
    }
}
