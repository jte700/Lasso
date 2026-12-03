// Text no AI record explains, as the server describes it: words added where
// no Lasso was recording (unverified, grey), words that appeared between two
// saves faster than anyone types (pasted at once, amber), and links ChatGPT
// cited, known by the mark it adds to their addresses (in ChatGPT's colour).
// Each says only what is so; none says an AI wrote the words.

import Foundation

/// One part of a file no AI record explains, and what is known of it.
struct AIUnrecorded: Equatable {
    enum Kind: String { case unverified, pastedAtOnce, link }

    /// The agent ids these parts are drawn under; a cited link takes the AI's own.
    static let unverifiedId = "unverified"
    static let pastedId = "pasted-at-once"

    let kind: Kind
    /// Unverified: the name Word saved the document under, and whose Lasso saw it before.
    var savedBy: String?
    var after: String?
    var afterYou = false
    /// When this Lasso heard the save that brought the words.
    var at: Date?
    /// Pasted at once: how many words, and how many seconds after the save before.
    var words = 0
    var seconds: Int?
    /// A cited link: the AI, the mark in its address, and the site it points to.
    var agent: String?
    var evidence: String?
    var host: String?
    /// Links an AI cited inside an unverified or pasted part.
    var links: [AIUnrecorded] = []

    /// The server's parts of each kind, each as a span and the mark it is drawn under.
    static func parts(_ root: [String: Any]) -> [(span: AISpan, info: AIMarkInfo)] {
        let lists: [(Kind, String)] = [(.unverified, "unverified"), (.pastedAtOnce, "pastedAtOnce"), (.link, "traces")]
        return lists.flatMap { kind, key in
            (root[key] as? [Any] ?? []).enumerated().compactMap { index, item -> (span: AISpan, info: AIMarkInfo)? in
                guard let part = item as? [String: Any], let found = AIAuthorshipAnswer.anchors(part) else { return nil }
                let described = AIUnrecorded(kind: kind, json: part)
                let id = "\(kind.rawValue):\(index)"
                return (AISpan(markId: id, anchor: found.anchor, pieces: found.pieces), described.info(id: id))
            }
        }
    }

    init(kind: Kind, json: [String: Any]) {
        self.kind = kind
        switch kind {
        case .unverified:
            let arrival = json["arrival"] as? [String: Any] ?? [:]
            savedBy = Self.text(arrival["savedBy"])
            after = Self.text(arrival["after"])
            afterYou = arrival["afterYou"] as? Bool ?? false
            at = (arrival["at"] as? String).flatMap(AIDates.parse)
        case .pastedAtOnce:
            let burst = json["burst"] as? [String: Any] ?? [:]
            words = burst["words"] as? Int ?? 0
            seconds = burst["seconds"] as? Int
            at = (burst["at"] as? String).flatMap(AIDates.parse)
        case .link:
            agent = Self.text(json["agent"])
            evidence = Self.text(json["evidence"])
            host = Self.text(json["host"])
        }
        links = (json["traces"] as? [[String: Any]] ?? []).map { AIUnrecorded(kind: .link, json: $0) }
    }

    /// The mark the part is drawn under: grey, amber, or the cited AI's colour.
    func info(id: String) -> AIMarkInfo {
        let agentId = switch kind {
        case .unverified: Self.unverifiedId
        case .pastedAtOnce: Self.pastedId
        case .link: "agent:\((agent ?? "ai").lowercased())"
        }
        var info = AIMarkInfo(id: id, kind: kind.rawValue, agentId: agentId, agentName: agent ?? "No record", model: nil, tool: nil,
                              prompt: nil, hostApp: nil, command: nil, askedBy: nil, at: at, written: 0, kept: 0, editedInside: 0)
        info.unrecorded = self
        return info
    }

    private static func text(_ value: Any?) -> String? {
        guard let value = value as? String else { return nil }
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }

    // MARK: Words

    var headline: String {
        switch kind {
        case .unverified: "No record of how this was written"
        case .pastedAtOnce: "Pasted all at once"
        case .link: "Link cited by \(agent ?? "an AI")"
        }
    }

    /// What is known, a sentence a row.
    var facts: [String] {
        switch kind {
        case .unverified:
            return [whence, savedBy.map { "Word says \($0) saved it last." }].compactMap { $0 } + linkFacts
                + ["Whoever added it had no Lasso running, so nothing recorded whether a person or an AI wrote it."]
        case .pastedAtOnce:
            return [speed] + linkFacts
                + ["Lasso did not see where the words came from, so it cannot say whether a person or an AI wrote them."]
        case .link:
            return [evidence.map { "Its address carries \($0), which \(agent ?? "the AI") adds to the pages it cites." },
                    host.map { "It points to \($0)." },
                    "The words around it may have come with it. Nothing recorded who wrote them."].compactMap { $0 }
        }
    }

    /// Where unverified words came in, in relation to the last Lasso that saw the document.
    var whence: String {
        if afterYou { return "Added after you last had this document." }
        if let after { return "Added after \(after)\u{2019}s Lasso last saw this document." }
        return "Added in a save from another computer."
    }

    /// How fast pasted words came: faster than anyone types.
    var speed: String {
        let count = "\(words) word\(words == 1 ? "" : "s")"
        guard let seconds else { return "\(count) appeared in one save, faster than anyone types." }
        let gap = seconds < 90 ? "\(max(1, seconds)) second\(seconds == 1 ? "" : "s")"
            : "\(Int((Double(seconds) / 60).rounded())) minutes"
        return "\(count) appeared in a save \(gap) after the one before, faster than anyone types."
    }

    private var linkFacts: [String] {
        links.compactMap { link in
            link.evidence.map { "It holds a link \(link.agent ?? "an AI") cited: its address carries \($0)." }
        }
    }
}
