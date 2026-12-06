// Check a Document, as the Mac app holds it: the server's provenance report
// for each file dropped on Lasso (how much of its text each owner holds,
// whose Lasso signed the record it carries, and the marked passages, read as
// the brackets' cards read them), sorted for the table of several files, and
// the words the window shows. Only what a record or the file says is shown.

import Cocoa

/// How much of a file's visible text one owner holds.
struct DocumentCheckShare: Equatable, Identifiable {
    enum Owner: String { case author, ai, unverified, pastedAtOnce, noRecord }

    let owner: Owner
    let agentId: String?
    let name: String
    let characters: Int
    let share: Double

    var id: String { "\(owner.rawValue):\(agentId ?? "")" }

    init(owner: Owner, agentId: String? = nil, name: String, characters: Int, share: Double) {
        self.owner = owner
        self.agentId = agentId
        self.name = name
        self.characters = characters
        self.share = share
    }

    init?(json: [String: Any]) {
        guard let raw = json["owner"] as? String, let owner = Owner(rawValue: raw) else { return nil }
        self.init(owner: owner, agentId: json["agentId"] as? String, name: json["name"] as? String ?? "",
                  characters: json["characters"] as? Int ?? 0, share: (json["share"] as? NSNumber)?.doubleValue ?? 0)
    }

    /// The legend's words for it.
    var label: String {
        switch owner {
        case .author: "\(name.isEmpty ? "Author" : name), the author"
        case .ai: name.isEmpty ? "AI" : name
        case .unverified: "Unverified"
        case .pastedAtOnce: "Pasted at once"
        case .noRecord: "No record"
        }
    }

    /// The colour the brackets draw it in: each AI's own, Lasso's blue for the author, grey and amber for text no AI record explains.
    var color: NSColor {
        switch owner {
        case .author: AIAgentStyle.person
        case .ai: AIAgentStyle.of(agentId: agentId, name: name).color
        case .unverified: AIAgentStyle.known[AIUnrecorded.unverifiedId] ?? AIAgentStyle.other
        case .pastedAtOnce: AIAgentStyle.known[AIUnrecorded.pastedId] ?? AIAgentStyle.other
        case .noRecord: Self.noRecordColor
        }
    }

    /// Darker than unverified grey, so the two read apart in one bar.
    static let noRecordColor = AIAgentStyle.rgb(0x55554F)
}

/// Whose record a file is answered from.
struct DocumentCheckSigner: Equatable {
    enum State: String { case signed, invalid, library, none }

    let state: State
    let by: String?
    let you: Bool
    let writtenAt: Date?
    /// Whether the document's words are still the ones the record was signed over; nil when not known.
    let unchanged: Bool?

    init(state: State, by: String? = nil, you: Bool = false, writtenAt: Date? = nil, unchanged: Bool? = nil) {
        self.state = state
        self.by = by
        self.you = you
        self.writtenAt = writtenAt
        self.unchanged = unchanged
    }

    init(json: [String: Any]?) {
        let json = json ?? [:]
        self.init(state: (json["state"] as? String).flatMap(State.init(rawValue:)) ?? .none,
                  by: DocumentCheckReport.text(json["by"]), you: json["you"] as? Bool ?? false,
                  writtenAt: (json["writtenAt"] as? String).flatMap(AIDates.parse), unchanged: json["unchanged"] as? Bool)
    }

    /// The name for a table cell: whose Lasso signed it, or a dash.
    var column: String {
        switch state {
        case .signed: you ? "You" : (by ?? "Unknown")
        case .invalid: "Not valid"
        case .library: "Your Lasso"
        case .none: "\u{2013}"
        }
    }

    /// The report's line about the record.
    func line(now: Date = Date()) -> String {
        let whose = you ? "your Lasso" : by.map { "\($0)\u{2019}s Lasso" } ?? "a Lasso"
        let when = writtenAt.map { " on \(DocumentCheckReport.day($0))" } ?? ""
        switch state {
        case .signed:
            let since = unchanged == false ? " Words have changed since it was signed." : ""
            return "Signed by \(whose)\(when). The signature is valid.\(since)"
        case .invalid:
            return "Carries a record from \(whose), but the record was changed after it was signed, so nothing in it is counted."
        case .library:
            return "Answered from your Lasso\u{2019}s own record of this folder."
        case .none:
            return "Carries no AI record. Nothing recorded how it was written."
        }
    }
}

/// One marked passage of a file: its words, and what the brackets' card says of it.
struct DocumentCheckPassage: Equatable, Identifiable {
    let id: String
    let text: String
    let offset: Int
    /// The mark its card describes; nil for words the author wrote.
    let info: AIMarkInfo?
    /// Who wrote it, for the author's own words in a file a record covers.
    var author: String? = nil
}

/// The report for one file.
struct DocumentCheckReport: Equatable, Identifiable {
    let path: String
    let name: String
    /// checked, or missing when the file was not on disk.
    let status: String
    /// Whether Lasso could read the file's text.
    let supported: Bool
    let characters: Int?
    let shares: [DocumentCheckShare]
    let aiShare: Double
    let noRecordShare: Double
    let pastedBlocks: Int
    let traceCount: Int
    /// More parts than one answer lists: the shares count only those listed.
    let partial: Bool
    let signer: DocumentCheckSigner
    let lastSavedBy: String?
    /// A followed file's words Lasso read whole the first time it saw the file, and never saw written.
    let firstRead: DocumentCheckFirstRead?
    let passages: [DocumentCheckPassage]
    /// What happened to the document, newest first, for the Activity tab.
    let activity: [DocumentCheckEvent]
    /// Saves too early to list.
    let activityEarlier: Int

    var id: String { path }
    var isMissing: Bool { status == "missing" }
    /// The signer column's words, for sorting the table.
    var signerName: String { signer.column }

    init?(json: [String: Any]) {
        guard let path = json["path"] as? String else { return nil }
        self.path = path
        name = json["name"] as? String ?? (path as NSString).lastPathComponent
        status = json["status"] as? String ?? "checked"
        supported = json["supported"] as? Bool ?? false
        characters = json["characters"] as? Int
        shares = (json["shares"] as? [[String: Any]] ?? []).compactMap(DocumentCheckShare.init(json:))
        aiShare = (json["aiShare"] as? NSNumber)?.doubleValue ?? 0
        noRecordShare = (json["noRecordShare"] as? NSNumber)?.doubleValue ?? 0
        pastedBlocks = json["pastedBlocks"] as? Int ?? 0
        traceCount = json["traceCount"] as? Int ?? 0
        partial = json["partial"] as? Bool ?? false
        signer = DocumentCheckSigner(json: json["record"] as? [String: Any])
        lastSavedBy = Self.text((json["properties"] as? [String: Any])?["lastSavedBy"])
        firstRead = (json["firstRead"] as? [String: Any]).flatMap(DocumentCheckFirstRead.init(json:))
        passages = Self.passages(json)
        activity = DocumentCheckEvent.list(json)
        activityEarlier = json["activityEarlier"] as? Int ?? 0
    }

    /// The marked passages in reading order, each with the mark its card describes.
    static func passages(_ json: [String: Any]) -> [DocumentCheckPassage] {
        var found = json
        found["found"] = true
        guard let data = try? JSONSerialization.data(withJSONObject: found),
              let answer = AIAuthorshipAnswer.parse(data, path: json["path"] as? String ?? "") else { return authored(json) }
        let marked = answer.spans.enumerated().compactMap { index, span -> DocumentCheckPassage? in
            guard let info = answer.marks[span.markId] else { return nil }
            return DocumentCheckPassage(id: "\(span.markId):\(index)", text: span.anchor.text,
                                        offset: span.anchor.approximateOffset, info: info)
        }
        return (marked + authored(json)).sorted { $0.offset < $1.offset }
    }

    /// The passages the author wrote, as the server lists them.
    static func authored(_ json: [String: Any]) -> [DocumentCheckPassage] {
        (json["authored"] as? [[String: Any]] ?? []).compactMap { part in
            guard let text = part["text"] as? String, let start = part["start"] as? Int else { return nil }
            return DocumentCheckPassage(id: "author:\(start)", text: text, offset: start, info: nil,
                                        author: part["by"] as? String ?? "The author")
        }
    }

    // MARK: Words

    /// A share as a whole percent; a sliver above nothing reads as under one.
    static func percent(_ share: Double) -> String {
        if share > 0 && share < 0.005 { return "<1%" }
        return "\(max(0, min(100, Int((share * 100).rounded()))))%"
    }

    /// The line under the file's name.
    var summary: String {
        if isMissing { return "This file is no longer on disk." }
        guard supported, let characters else { return "Lasso cannot read text in this kind of file." }
        guard characters > 0 else { return "This file holds no text." }
        let count = NumberFormatter.localizedString(from: NSNumber(value: characters), number: .decimal)
        let cut = partial ? " Only the first parts are counted." : ""
        return "\(count) characters, not counting spaces.\(cut)"
    }

    /// The Activity tab's line under its last event: saves too early to list, or that nothing was recorded.
    var activityNote: String? {
        if activityEarlier > 0 {
            return "\(DocumentCheckEvent.number(activityEarlier)) earlier save\(activityEarlier == 1 ? "" : "s") not listed."
        }
        return activity.isEmpty ? "Nothing recorded what happened to this file, and it says nothing of itself." : nil
    }

    /// The marked passages' heading.
    var passagesTitle: String {
        passages.isEmpty ? "No marked passages" : "\(passages.count) marked passage\(passages.count == 1 ? "" : "s")"
    }

    static func day(_ date: Date) -> String {
        let formatter = DateFormatter()
        formatter.dateStyle = .medium
        formatter.timeStyle = .none
        return formatter.string(from: date)
    }

    static func text(_ value: Any?) -> String? {
        guard let value = value as? String else { return nil }
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }
}

/// When Lasso first read a followed file, already written, and how much of it is still those words.
struct DocumentCheckFirstRead: Equatable {
    let at: Date?
    /// Read when its folder was added, rather than seen appearing in a save.
    let whenFolderAdded: Bool
    let characters: Int

    init?(json: [String: Any]) {
        characters = json["characters"] as? Int ?? 0
        guard characters > 0 else { return nil }
        at = (json["at"] as? String).flatMap(AIDates.parse)
        whenFolderAdded = json["whenFolderAdded"] as? Bool ?? false
    }

    /// The report's line about it: what Lasso saw, and that nothing says who wrote those words.
    var line: String {
        let on = at.map { " on \(DocumentCheckReport.day($0))" } ?? ""
        return whenFolderAdded
            ? "Lasso first read this file\(on), when its folder was added. Nothing recorded who wrote the words already in it."
            : "This file first appeared\(on) already holding words. Nothing recorded who wrote them."
    }
}

/// The server's answer to one check.
struct DocumentCheckResult: Equatable {
    let files: [DocumentCheckReport]
    let truncated: Bool
    let limit: Int

    static func parse(_ data: Data) -> DocumentCheckResult? {
        guard let root = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let files = root["files"] as? [[String: Any]] else { return nil }
        return DocumentCheckResult(files: files.compactMap(DocumentCheckReport.init(json:)),
                                   truncated: root["truncated"] as? Bool ?? false, limit: root["limit"] as? Int ?? files.count)
    }

    /// The window's line above the table.
    var tableNote: String {
        let count = "\(files.count) document\(files.count == 1 ? "" : "s")"
        return truncated ? "\(count), the first \(limit) found. Drop fewer at once to check the rest." : count
    }
}

// MARK: Talking to the server

enum DocumentCheckClient {
    /// The report for each of `paths`, or the server's words for why there is none.
    static func check(serverURL: URL, paths: [String], completion: @escaping (Result<DocumentCheckResult, DocumentCheckError>) -> Void) {
        var request = URLRequest(url: serverURL.appendingPathComponent("api/provenance/check"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "content-type")
        request.httpBody = try? JSONSerialization.data(withJSONObject: ["paths": paths])
        // A folder of documents is read on the spot.
        request.timeoutInterval = 120
        LocalAPIAuth.dataTask(with: request) { data, response, error in
            let result = outcome(data: data, status: (response as? HTTPURLResponse)?.statusCode, failed: error != nil)
            DispatchQueue.main.async { completion(result) }
        }.resume()
    }

    static func outcome(data: Data?, status: Int?, failed: Bool) -> Result<DocumentCheckResult, DocumentCheckError> {
        if failed || status == nil { return .failure(DocumentCheckError(message: "Lasso\u{2019}s server could not be reached.")) }
        if status == 200, let data, let result = DocumentCheckResult.parse(data) { return .success(result) }
        let root = data.flatMap { (try? JSONSerialization.jsonObject(with: $0)) as? [String: Any] }
        return .failure(DocumentCheckError(message: DocumentCheckReport.text(root?["error"]) ?? "Lasso could not check that file."))
    }
}

struct DocumentCheckError: Error, Equatable {
    let message: String
}

// MARK: Sorting the table

enum DocumentCheckSort {
    enum Column: String, CaseIterable { case name, signer, aiShare, noRecordShare, pastedBlocks }

    static func sorted(_ files: [DocumentCheckReport], by column: Column, ascending: Bool) -> [DocumentCheckReport] {
        let ordered = files.sorted { first, second in
            let order = compare(first, second, column)
            // Ties keep the files in name order.
            if order == .orderedSame { return first.name.localizedStandardCompare(second.name) == .orderedAscending }
            return ascending ? order == .orderedAscending : order == .orderedDescending
        }
        return ordered
    }

    private static func compare(_ first: DocumentCheckReport, _ second: DocumentCheckReport, _ column: Column) -> ComparisonResult {
        switch column {
        case .name: first.name.localizedStandardCompare(second.name)
        case .signer: first.signerName.localizedStandardCompare(second.signerName)
        case .aiShare: number(first.aiShare, second.aiShare)
        case .noRecordShare: number(first.noRecordShare, second.noRecordShare)
        case .pastedBlocks: number(Double(first.pastedBlocks), Double(second.pastedBlocks))
        }
    }

    private static func number(_ first: Double, _ second: Double) -> ComparisonResult {
        first == second ? .orderedSame : (first < second ? .orderedAscending : .orderedDescending)
    }
}

// MARK: What was dropped

enum DocumentCheckDrop {
    /// The file and folder paths among dropped URLs, each once, in the order dropped.
    static func paths(_ urls: [URL]) -> [String] {
        var seen = Set<String>()
        return urls.filter(\.isFileURL).map { $0.standardizedFileURL.path }.filter { seen.insert($0).inserted }
    }

    /// The name a saved report is offered under.
    static func pdfName(for report: DocumentCheckReport) -> String {
        let base = (report.name as NSString).deletingPathExtension
        return "\(base.isEmpty ? "Document" : base) provenance report.pdf"
    }
}
