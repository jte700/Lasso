// The Activity tab of a Check a Document report, as the Mac app holds it:
// what happened to the document, newest first, each with when it happened,
// who did it, what they asked for, and, behind its details, how Lasso knows
// and what came of it. Read from the server's `activity`; only what a
// record or the file itself says is shown.

import Cocoa

/// Who did something in a document's activity.
struct DocumentCheckActor: Equatable {
    enum Kind: Equatable {
        case person
        case ai(AIAgentStyle)
        /// Lasso itself, or a Lasso that signed a record.
        case lasso
        /// Nothing names who it was.
        case unknown
    }

    let name: String
    let kind: Kind
    /// The person at this Mac, drawn with their picture when they set one.
    var isYou = false

    var isAI: Bool {
        if case .ai = kind { return true }
        return false
    }

    /// The letter on a person's round avatar.
    var initial: String { name.first.map { String($0).uppercased() } ?? "?" }

    /// A person named by history: a person, an AI, or Lasso.
    init(name: String, type: String?) {
        self.name = name
        switch type {
        case "AI_AGENT": kind = .ai(AIAgentStyle.of(agentId: nil, name: name))
        case "SYSTEM": kind = .lasso
        default: kind = .person
        }
        isYou = type == "HUMAN_SELF"
    }

    init(name: String, kind: Kind) {
        self.name = name
        self.kind = kind
    }

    static func person(_ name: String?) -> DocumentCheckActor {
        name.map { DocumentCheckActor(name: $0, kind: .person) } ?? DocumentCheckActor(name: "Not named", kind: .unknown)
    }

    /// Soft fills for people's avatars, each with the darker colour of its letter; a name always takes the same one.
    static let avatarTints: [(fill: NSColor, letter: NSColor)] = [
        (AIAgentStyle.rgb(0xA7D7FD), AIAgentStyle.rgb(0x0B5C99)),
        (AIAgentStyle.rgb(0xFDDE98), AIAgentStyle.rgb(0x8A5A00)),
        (AIAgentStyle.rgb(0xF8C9FB), AIAgentStyle.rgb(0x8E2A91)),
        (AIAgentStyle.rgb(0xB9ECC8), AIAgentStyle.rgb(0x1D6B37)),
        (AIAgentStyle.rgb(0xFFCFAE), AIAgentStyle.rgb(0x9A4A12)),
        (AIAgentStyle.rgb(0xD5CCFF), AIAgentStyle.rgb(0x4B3AA8)),
    ]

    var avatarTint: (fill: NSColor, letter: NSColor) {
        let sum = name.lowercased().unicodeScalars.reduce(0) { $0 &+ Int($1.value) }
        return Self.avatarTints[abs(sum) % Self.avatarTints.count]
    }
}

/// One line of an event's details: what it is, and what the record says.
struct DocumentCheckDetail: Equatable, Identifiable {
    let label: String
    let value: String
    /// A person's or an AI's name, drawn underlined as names are.
    var name = false

    var id: String { label }
}

/// What came of an event, with the mark drawn beside its words.
struct DocumentCheckOutcome: Equatable {
    enum State: Equatable {
        /// Still there as it was written, or a valid signature.
        case intact
        /// Some of it changed since.
        case partial
        /// None of it is left.
        case gone
        /// Words nothing recorded the writing of.
        case unknown
        /// Something to look at: words pasted at once, a record changed after signing.
        case warning
    }

    let state: State
    let text: String
}

/// One event of a document's activity, worded as the tab shows it.
struct DocumentCheckEvent: Equatable, Identifiable {
    enum Kind: String { case ai, save, firstRead, unrecorded, signed, created, wordSave }

    let id: String
    let kind: Kind
    let at: Date?
    let title: String
    let actor: DocumentCheckActor
    /// What was asked for: the prompt an AI was given, or a review's request.
    let note: String?
    let details: [DocumentCheckDetail]
    let outcome: DocumentCheckOutcome?
    /// The save's recorded change, which opens to what it changed in the file; nil where Lasso holds none.
    var changeId: String?

    var hasDetails: Bool { !details.isEmpty || outcome != nil }

    /// The disclosure's words: an AI's run has execution details, as the reference's agent rows do.
    var detailsTitle: String { kind == .ai ? "See execution details" : "See details" }

    /// The line above the title.
    var when: String { at.map(Self.when) ?? "Time not recorded" }

    init(id: String, kind: Kind, at: Date?, title: String, actor: DocumentCheckActor, note: String? = nil,
         details: [DocumentCheckDetail] = [], outcome: DocumentCheckOutcome? = nil, changeId: String? = nil) {
        self.id = id
        self.kind = kind
        self.at = at
        self.title = title
        self.actor = actor
        self.note = note
        self.details = details
        self.outcome = outcome
        self.changeId = changeId
    }

    init?(json: [String: Any]) {
        guard let raw = json["kind"] as? String, let kind = Kind(rawValue: raw) else { return nil }
        let id = json["id"] as? String ?? UUID().uuidString
        let at = (json["at"] as? String).flatMap(AIDates.parse)
        let brought = Brought(json: json)
        switch kind {
        case .ai:
            guard let mark = (json["mark"] as? [String: Any]).flatMap(AIMarkInfo.init(json:)) else { return nil }
            self.init(id: id, kind: kind, at: at ?? mark.at, title: "\(Self.action(mark)) \u{00B7} \(Self.characters(mark.written))",
                      actor: DocumentCheckActor(name: mark.agentName, kind: .ai(mark.style)), note: mark.prompt,
                      details: Self.details(mark), outcome: Self.outcome(mark))
        case .save, .firstRead, .unrecorded:
            let actor = (json["actor"] as? [String: Any]).flatMap { actor in
                DocumentCheckReport.text(actor["name"]).map { DocumentCheckActor(name: $0, type: actor["type"] as? String) }
            }
            let initiator = (json["initiator"] as? [String: Any]).flatMap { DocumentCheckReport.text($0["name"]) }
            let source = json["source"] as? String
            let lines = (json["lines"] as? [String: Any]).flatMap { lines -> (added: Int, removed: Int)? in
                guard let added = lines["added"] as? Int, let removed = lines["removed"] as? Int else { return nil }
                return (added, removed)
            }
            let still = json["stillUnrecorded"] as? Int ?? 0
            var details: [DocumentCheckDetail] = []
            if let source, let how = Self.recorded(source) { details.append(DocumentCheckDetail(label: "Recorded:", value: how)) }
            if let initiator { details.append(DocumentCheckDetail(label: "Asked by:", value: initiator, name: true)) }
            if let from = DocumentCheckReport.text(json["renamedFrom"]) { details.append(DocumentCheckDetail(label: "Renamed from:", value: from)) }
            details += brought.details
            let firstRead = kind == .firstRead
            // A save from somewhere else is told by whom Word names, not by this Mac's person.
            let who = brought.unverified.map { DocumentCheckActor.person($0.savedBy) }
                ?? (firstRead ? DocumentCheckActor(name: "Lasso", kind: .lasso) : nil)
                ?? actor ?? DocumentCheckActor.person(nil)
            let title = firstRead ? "Lasso first read this file"
                : kind == .unrecorded ? (brought.headline ?? "Words added with no record")
                : Self.saved(json["change"] as? String, suffix: brought.headline ?? lines.flatMap(Self.lines))
            let outcome = brought.outcome
                ?? (still > 0 ? DocumentCheckOutcome(state: .unknown, text: "\(Self.characters(still)) from then are still in it, with no record of who wrote them") : nil)
            // A plain save as it was heard needs no details; anything more says how Lasso knows.
            let plain = details.count == 1 && source == "WATCHER" && outcome == nil
            self.init(id: id, kind: kind, at: at, title: title, actor: who, note: DocumentCheckReport.text(json["request"]),
                      details: plain ? [] : details, outcome: outcome)
        case .signed:
            let valid = json["valid"] as? Bool ?? true
            let by = DocumentCheckReport.text(json["by"])
            let whose = json["you"] as? Bool == true ? "Your Lasso" : by.map { "\($0)\u{2019}s Lasso" } ?? "A Lasso"
            var details = [DocumentCheckDetail(label: "Signed by:", value: whose, name: true)]
            if let unchanged = json["unchanged"] as? Bool {
                details.append(DocumentCheckDetail(label: "Words since:", value: unchanged ? "As they were when it was signed" : "Changed since it was signed"))
            }
            self.init(id: id, kind: kind, at: at, title: valid ? "AI record signed" : "AI record signed, then changed",
                      actor: DocumentCheckActor(name: whose, kind: .lasso), details: details,
                      outcome: valid ? DocumentCheckOutcome(state: .intact, text: "Signature valid")
                          : DocumentCheckOutcome(state: .warning, text: "Changed after it was signed, so nothing in it is counted"))
        case .created, .wordSave:
            var details: [DocumentCheckDetail] = []
            if let app = DocumentCheckReport.text(json["app"]) { details.append(DocumentCheckDetail(label: "App:", value: app)) }
            details.append(DocumentCheckDetail(label: "Named by:", value: "The file\u{2019}s own properties"))
            details += brought.details
            let base = kind == .created ? "Created" : "Last saved"
            self.init(id: id, kind: kind, at: at, title: brought.headline.map { "\(base) \u{00B7} \($0)" } ?? base,
                      actor: DocumentCheckActor.person(DocumentCheckReport.text(json["by"])), details: details, outcome: brought.outcome)
        }
        changeId = DocumentCheckReport.text(json["changeId"])
    }

    /// The activity of a report, from the server's list.
    static func list(_ json: [String: Any]) -> [DocumentCheckEvent] {
        (json["activity"] as? [[String: Any]] ?? []).compactMap(DocumentCheckEvent.init(json:))
    }

    // MARK: Words

    /// "Oct 8, 2026 · 10:42 AM"
    static func when(_ date: Date) -> String {
        let day = DateFormatter()
        day.dateStyle = .medium
        day.timeStyle = .none
        let time = DateFormatter()
        time.dateStyle = .none
        time.timeStyle = .short
        return "\(day.string(from: date)) \u{00B7} \(time.string(from: date))"
    }

    static func number(_ count: Int) -> String { NumberFormatter.localizedString(from: NSNumber(value: count), number: .decimal) }

    static func characters(_ count: Int) -> String { "\(number(count)) character\(count == 1 ? "" : "s")" }

    /// What an AI did, as the event's title says it.
    static func action(_ mark: AIMarkInfo) -> String {
        switch mark.kind {
        case "edit": "Edited the file"
        case "command": "Ran a command that wrote to the file"
        case "writer": mark.hostApp.map { "Answered a prompt in \($0)" } ?? "Answered a prompt"
        case "paste": mark.hostApp.map { "Pasted into \($0)" } ?? "Pasted in"
        case "agent": "Made a change asked for in a review"
        default: "Wrote in the file"
        }
    }

    /// What wrote it: the tool, or the part of Lasso it went through.
    static func tool(_ mark: AIMarkInfo) -> String? {
        switch mark.kind {
        case "edit", "command": mark.tool ?? "Claude Code"
        case "writer": "Lasso\u{2019}s writer"
        case "agent": "Review Changes"
        default: mark.tool
        }
    }

    /// Who recorded it as it was written.
    static func recorder(_ mark: AIMarkInfo) -> String {
        if let by = mark.recordedElsewhereBy { return "\(by)\u{2019}s Lasso, carried in the document" }
        switch mark.kind {
        case "edit", "command": return "\(mark.tool ?? "Claude Code")\u{2019}s hook, as it wrote"
        case "writer": return "Lasso\u{2019}s writer, as it typed"
        case "paste": return "Lasso, from the copy and the paste"
        case "agent": return "Review Changes"
        default: return "Lasso, when it was written"
        }
    }

    static func details(_ mark: AIMarkInfo) -> [DocumentCheckDetail] {
        var details: [DocumentCheckDetail] = []
        if let asked = mark.askedBy { details.append(DocumentCheckDetail(label: "Asked by:", value: asked, name: true)) }
        if let tool = tool(mark) { details.append(DocumentCheckDetail(label: "Tool:", value: tool)) }
        if let model = mark.model { details.append(DocumentCheckDetail(label: "Model:", value: model)) }
        if let command = mark.command, mark.kind == "command" {
            details.append(DocumentCheckDetail(label: "Command:", value: String(command.prefix(120))))
        }
        details.append(DocumentCheckDetail(label: "Recorded by:", value: recorder(mark)))
        let editors = mark.editors.map { $0.you ? "You" : $0.name }
        if !editors.isEmpty { details.append(DocumentCheckDetail(label: "Edited since by:", value: listed(editors), name: true)) }
        return details
    }

    /// How much of what the AI wrote the document still holds as it wrote it.
    static func outcome(_ mark: AIMarkInfo) -> DocumentCheckOutcome {
        if mark.kept == 0 { return DocumentCheckOutcome(state: .gone, text: "None of it is still in the document") }
        // What was written can count a line break the words kept since do not.
        let whole = mark.editedInside == 0 && mark.kept >= mark.written - max(2, mark.written / 100)
        if whole { return DocumentCheckOutcome(state: .intact, text: "Still in the document as \(mark.agentName) wrote it") }
        let share = max(1, min(99, Int((mark.keptShare * 100).rounded())))
        return DocumentCheckOutcome(state: .partial, text: "\(share)% still as \(mark.agentName) wrote it, the rest edited since")
    }

    /// How Lasso came to record a save; nil for a source it has no words for.
    static func recorded(_ source: String) -> String? {
        switch source {
        case "WATCHER": "As it was saved"
        case "OPEN_RECONCILE": "When Lasso next started"
        case "IMPORT": "When its folder was added"
        case "AGENT_EDIT": "Through Review Changes"
        case "DOCUMENT_CHANGE": "Lasso wrote it into the document"
        case "DEPENDENCY_LINKED": "When a source was linked"
        case "EXPLICIT_CHECKPOINT": "At a checkpoint"
        default: nil
        }
    }

    /// A save's title by what it did to the file.
    static func saved(_ change: String?, suffix: String?) -> String {
        let base = switch change {
        case "ADDED": "Created"
        case "RENAMED": "Renamed"
        case "MOVED": "Moved"
        case "DELETED": "Removed"
        default: "Saved"
        }
        return suffix.map { "\(base) \u{00B7} \($0)" } ?? base
    }

    /// "3 lines added, 1 removed"; nil when nothing is counted.
    static func lines(_ counted: (added: Int, removed: Int)) -> String? {
        let plural = { (count: Int) in count == 1 ? "line" : "lines" }
        switch (counted.added, counted.removed) {
        case (0, 0): return nil
        case (let added, 0): return "\(number(added)) \(plural(added)) added"
        case (0, let removed): return "\(number(removed)) \(plural(removed)) removed"
        case (let added, let removed): return "\(number(added)) \(plural(added)) added, \(number(removed)) removed"
        }
    }

    static func listed(_ names: [String]) -> String {
        guard let last = names.last else { return "" }
        return names.count == 1 ? last : "\(names.dropLast().joined(separator: ", ")) and \(last)"
    }

    /// Words a save brought that no record explains: unverified, or pasted at once.
    private struct Brought {
        struct Unverified { let characters: Int; let savedBy: String?; let after: String?; let afterYou: Bool }
        struct Pasted { let characters: Int; let words: Int; let seconds: Int? }

        let unverified: Unverified?
        let pasted: Pasted?

        init(json: [String: Any]) {
            unverified = (json["unverified"] as? [String: Any]).map {
                Unverified(characters: $0["characters"] as? Int ?? 0, savedBy: DocumentCheckReport.text($0["savedBy"]),
                           after: DocumentCheckReport.text($0["after"]), afterYou: $0["afterYou"] as? Bool ?? false)
            }
            pasted = (json["pastedAtOnce"] as? [String: Any]).map {
                Pasted(characters: $0["characters"] as? Int ?? 0, words: $0["words"] as? Int ?? 0, seconds: $0["seconds"] as? Int)
            }
        }

        var headline: String? {
            if let unverified { return "\(DocumentCheckEvent.characters(unverified.characters)) with no record" }
            if let pasted { return "\(DocumentCheckEvent.number(pasted.words)) word\(pasted.words == 1 ? "" : "s") appeared at once" }
            return nil
        }

        var details: [DocumentCheckDetail] {
            var details: [DocumentCheckDetail] = []
            if let unverified {
                if let savedBy = unverified.savedBy { details.append(DocumentCheckDetail(label: "Word names:", value: savedBy, name: true)) }
                if unverified.afterYou {
                    details.append(DocumentCheckDetail(label: "Version before:", value: "Held by your Lasso"))
                } else if let after = unverified.after {
                    details.append(DocumentCheckDetail(label: "Version before:", value: "Signed by \(after)\u{2019}s Lasso"))
                }
            }
            if let pasted, let seconds = pasted.seconds {
                details.append(DocumentCheckDetail(label: "Timing:", value: "\(DocumentCheckEvent.number(seconds)) second\(seconds == 1 ? "" : "s") after the save before"))
            }
            return details
        }

        var outcome: DocumentCheckOutcome? {
            if let unverified {
                return DocumentCheckOutcome(state: .unknown, text: "\(DocumentCheckEvent.characters(unverified.characters)) no Lasso saw being written")
            }
            if let pasted {
                return DocumentCheckOutcome(state: .warning, text: "\(DocumentCheckEvent.characters(pasted.characters)) appeared faster than anyone types")
            }
            return nil
        }
    }
}
