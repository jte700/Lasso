// What The Loop's Network says about a chosen file: which documents quote
// values from it, which files it quotes from, and whether each quoted value
// still holds. Read from every edge the server sent, not only the lines
// drawn, so a file left off the picture still counts. Kept free of AppKit
// so `desktop:test` can check it.

import Foundation

/// A link's state, from fine to worst; a line or a row takes its worst link's.
enum LoopLinkHealth: Int, Comparable {
    case current, unverified, changed, missing

    init(status: String?) {
        switch status {
        case "NEEDS_REVIEW": self = .unverified
        case "STALE": self = .changed
        case "BROKEN": self = .missing
        default: self = .current
        }
    }

    static func < (left: Self, right: Self) -> Bool { left.rawValue < right.rawValue }

    var isProblem: Bool { self != .current }

    /// A word or two for a badge.
    var word: String {
        switch self {
        case .current: return "Current"
        case .unverified: return "Can\u{2019}t verify"
        case .changed: return "Value changed"
        case .missing: return "Source missing"
        }
    }
}

/// One file on the other end of a chosen file's links, with the links themselves.
struct LoopImpactRow: Equatable {
    let otherId: String
    let health: LoopLinkHealth
    /// The most serious first, as many as the server kept.
    let links: [LoopEdgeLink]
    /// Every link, kept or not.
    let linkCount: Int

    var problemCount: Int { links.filter { LoopLinkHealth(status: $0.status).isProblem }.count }
}

/// A file that connects to the chosen one in a way other than a quoted value.
struct LoopRelatedFile: Equatable {
    let otherId: String
    /// The kinds of connection: used-in, mention, same-name.
    let kinds: [String]
}

struct LoopImpact: Equatable {
    let fileId: String
    /// Documents that quote values from this file: what a change here reaches.
    let quotedIn: [LoopImpactRow]
    /// Files this one quotes values from: what it relies on.
    let quotes: [LoopImpactRow]
    let related: [LoopRelatedFile]

    var isEmpty: Bool { quotedIn.isEmpty && quotes.isEmpty && related.isEmpty }

    /// The worst state of any value this file quotes or is quoted for.
    var health: LoopLinkHealth { (quotedIn + quotes).map(\.health).max() ?? .current }

    static func make(fileId: String, edges: [LoopEdge]) -> LoopImpact {
        var quotedIn: [LoopImpactRow] = [], quotes: [LoopImpactRow] = []
        var related: [String: [String]] = [:]
        for edge in edges where edge.from == fileId || edge.to == fileId {
            let other = edge.from == fileId ? edge.to : edge.from
            guard edge.kind == "link" else {
                related[other, default: []].append(edge.kind)
                continue
            }
            let links = edge.links ?? []
            let row = LoopImpactRow(otherId: other, health: LoopLinkHealth(status: edge.status), links: links,
                                    linkCount: edge.linkCount ?? max(links.count, 1))
            if isDocument(fileId, of: edge) { quotes.append(row) } else { quotedIn.append(row) }
        }
        return LoopImpact(fileId: fileId, quotedIn: ordered(quotedIn), quotes: ordered(quotes),
                          related: related.keys.sorted().map { LoopRelatedFile(otherId: $0, kinds: related[$0]!) })
    }

    /// Whether `fileId` is the document on a link edge: the file its links
    /// are written in, or, from a server that sent no links, where its reasons start.
    private static func isDocument(_ fileId: String, of edge: LoopEdge) -> Bool {
        if let written = edge.links?.first?.documentFileId { return written == fileId }
        return edge.reasons?.first?.from == fileId
    }

    /// Problems first, then the files quoting or quoted the most.
    private static func ordered(_ rows: [LoopImpactRow]) -> [LoopImpactRow] {
        rows.sorted { left, right in
            left.health != right.health ? left.health > right.health
                : left.linkCount != right.linkCount ? left.linkCount > right.linkCount : left.otherId < right.otherId
        }
    }

    /// Under its heading: "3 documents · 7 values · 2 changed", or nil when nothing quotes it.
    var quotedSummary: String? { Self.summary(quotedIn, noun: "document") }
    /// "2 files · 4 values", or nil when it quotes nothing.
    var quotesSummary: String? { Self.summary(quotes, noun: "file") }

    private static func summary(_ rows: [LoopImpactRow], noun: String) -> String? {
        guard !rows.isEmpty else { return nil }
        let values = rows.reduce(0) { $0 + $1.linkCount }
        var parts = ["\(rows.count) \(noun)\(rows.count == 1 ? "" : "s")", "\(values) value\(values == 1 ? "" : "s")"]
        for health in [LoopLinkHealth.missing, .changed, .unverified] {
            let count = rows.flatMap(\.links).filter { LoopLinkHealth(status: $0.status) == health }.count
            if count > 0 { parts.append("\(count) \(problemWord(health))") }
        }
        return parts.joined(separator: " \u{00B7} ")
    }

    private static func problemWord(_ health: LoopLinkHealth) -> String {
        switch health {
        case .changed: return "changed"
        case .missing: return "missing"
        case .unverified: return "unverified"
        case .current: return "current"
        }
    }
}

extension LoopEdgeLink {
    var health: LoopLinkHealth { LoopLinkHealth(status: status) }

    /// "18,400 → 19,250" for a changed value, the quoted words otherwise.
    var valueWords: String {
        let quoted = text.flatMap { $0.isEmpty ? nil : $0 } ?? linkedValue ?? ""
        guard health == .changed else { return "\u{201C}\(quoted)\u{201D}" }
        let before = linkedDisplay ?? linkedValue ?? quoted
        let after = currentDisplay ?? currentValue ?? "?"
        return "\(before) \u{2192} \(after)"
    }
}

extension LoopNetworkLayout {
    /// Each file's worst link state among the lines drawn, for the rings round them.
    func linkHealth() -> [Int: LoopLinkHealth] {
        var worst: [Int: LoopLinkHealth] = [:]
        for line in lines where line.kind == "link" && line.health.isProblem {
            for end in [line.from, line.to] { worst[end] = max(worst[end] ?? .current, line.health) }
        }
        return worst
    }
}
