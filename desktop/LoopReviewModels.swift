// What The Loop's review card reads from the server: a folder's changes
// since it was last approved, each changed file drawn for its kind (lines,
// a sheet's grid, or passages and values), and the threads of comments and
// suggested changes pinned beside them. The words the card says are here
// too, so they can be checked without a window.

import Foundation

struct LoopReviewActor: Decodable, Equatable, Hashable {
    let id: String
    let name: String?
    /// HUMAN_SELF, HUMAN_COLLABORATOR, AI_AGENT or SYSTEM.
    let type: String?
    /// For an AI's save: the person who asked it.
    var askedBy: Asker? = nil

    struct Asker: Decodable, Equatable, Hashable {
        let id: String
        let name: String?
    }

    /// The person at this Mac, as the Mac app names them to the server.
    static let meID = "human:desktop"
    var isMe: Bool { id == Self.meID }
    /// Whether this stands for the person at this Mac, whose picture is drawn for them.
    var isYou: Bool { isMe || type == "HUMAN_SELF" }
    var isAI: Bool { type == "AI_AGENT" }
    /// The name the card shows: this Mac's person by their own name.
    var shownName: String { isMe ? LoopReviewWords.myName : (name?.isEmpty == false ? name! : "Someone") }
}

struct LoopReviewFolder: Decodable, Identifiable, Equatable {
    let directoryId: String
    let name: String
    /// open, approved or empty.
    let state: String
    let files: Int
    let openThreads: Int
    let pendingComments: Int
    let people: [LoopReviewActor]
    /// The files edited since the folder was last approved, the first that its review lists.
    var paths: [String]? = nil
    /// When the folder last changed.
    var at: Date? = nil
    /// How many of its files this person marked viewed.
    var viewed: Int? = nil
    /// When its edits were approved, while they stand approved.
    var approvedAt: Date? = nil
    /// Out of sight for a while, while the snooze holds.
    var snooze: LoopReviewSnooze? = nil
    var id: String { directoryId }
    /// Edits wait to be approved and are not snoozed: what the sidebar, the bell and the badge count.
    var isWaiting: Bool { state == "open" && files > 0 && snooze == nil }
}

/// A review snoozed: until when, or with no time until its folder is next saved, and when it was set.
struct LoopReviewSnooze: Decodable, Equatable {
    let until: Date?
    let at: Date?
}

/// A folder's review: what changed since it was last approved, and who changed it.
struct LoopReview: Decodable, Equatable {
    struct Mark: Decodable, Equatable {
        let version: Int
        let at: Date?
        var approvedBy: LoopReviewActor? = nil
    }
    struct Approval: Decodable, Equatable {
        let id: String
        let at: Date?
        let by: LoopReviewActor?
        let comments: Int
    }
    struct File: Decodable, Equatable, Identifiable {
        let path: String
        let previousPath: String?
        let fileId: String?
        let fileType: String?
        /// edited, or unchanged for a file only asked to change.
        let change: String
        /// lines, sheet, values or file.
        let kind: String
        let viewed: Bool
        let comments: Int
        let openThreads: Int
        let editors: [LoopReviewActor]
        var id: String { path }
        var name: String { (path as NSString).lastPathComponent }
    }

    let directoryId: String
    let name: String
    /// open, approved or empty.
    let state: String
    let base: Mark
    let current: Mark
    let saves: Int
    let people: [LoopReviewActor]
    let pendingComments: Int
    /// Files listed because someone asked for a change and no one has edited them.
    var requests: Int? = nil
    let approval: Approval?
    let files: [File]
    let moreFiles: Int

    /// For a review asked for by name: its id, number in its folder, title, note, reviewers and who asked.
    var requestId: String? = nil
    var number: Int? = nil
    var title: String? = nil
    var note: String? = nil
    var reviewers: [LoopReviewer]? = nil
    var requestedBy: LoopReviewActor? = nil
    /// low, medium or high, for a review asked for by name.
    var priority: String? = nil

    /// Files that can be marked viewed: a removed file has nothing left to look at.
    var viewable: [File] { files.filter { $0.change != "removed" } }
    var viewedCount: Int { viewable.filter(\.viewed).count }
    /// Files still to look at, which approving asks about first.
    var unviewed: Int { viewable.count - viewedCount }

    /// The next file after `path` not yet looked at, wrapping round; nil once all are.
    static func nextUnviewed(in files: [File], after path: String?) -> String? {
        let start = files.firstIndex { $0.path == path }.map { $0 + 1 } ?? 0
        let order = files[min(start, files.count)...] + files[..<min(start, files.count)]
        return order.first { !$0.viewed && $0.change != "removed" && $0.path != path }?.path
    }

    /// What is left to do with a file, which groups the review's file list.
    enum FileGroup: CaseIterable {
        case conversations, toReview, viewed, removed

        var title: String {
            switch self {
            case .conversations: return "Open conversations"
            case .toReview: return "To review"
            case .viewed: return "Viewed"
            case .removed: return "Removed"
            }
        }

        static func of(_ file: File) -> FileGroup {
            if file.openThreads > 0 { return .conversations }
            if file.change == "removed" { return .removed }
            return file.viewed ? .viewed : .toReview
        }
    }

    /// The files in their groups, in the order the list shows them; empty groups are left out.
    static func groups(_ files: [File]) -> [(group: FileGroup, files: [File])] {
        FileGroup.allCases.compactMap { group in
            let members = files.filter { FileGroup.of($0) == group }
            return members.isEmpty ? nil : (group, members)
        }
    }

    /// The files as the list shows them, which J and K follow.
    static func ordered(_ files: [File]) -> [File] { groups(files).flatMap(\.files) }

    /// The file `by` places from `path` (J and K), stopping at either end; the first when none is open.
    static func step(in files: [File], from path: String?, by offset: Int) -> String? {
        guard let index = files.firstIndex(where: { $0.path == path }) else { return files.first?.path }
        return files[max(0, min(files.count - 1, index + offset))].path
    }
    /// Files someone edited, as against those only asked to change.
    var editedCount: Int { max(0, files.count + moreFiles - (requests ?? 0)) }

    private struct Envelope: Decodable { let review: LoopReview }
    static func decode(_ data: Data) throws -> LoopReview {
        try LoopOverview.decoder().decode(Envelope.self, from: data).review
    }
}

/// Someone asked to review, by address. Recorded only: nothing is sent to them.
struct LoopReviewer: Decodable, Equatable, Hashable {
    let name: String
    let email: String
}

/// Someone asked to review, by address; named by the address's first part unless a name is given.
struct LoopInvitee: Identifiable, Equatable, Hashable {
    let email: String
    let name: String
    var id: String { email }

    init(email: String, name: String? = nil) {
        self.email = email.trimmingCharacters(in: .whitespaces).lowercased()
        self.name = name?.isEmpty == false ? name! : Self.name(from: self.email)
    }

    /// "dana.kim@studio.co" is Dana Kim.
    static func name(from email: String) -> String {
        String(email.split(separator: "@").first ?? "")
            .split(whereSeparator: { ".-_".contains($0) })
            .map { $0.prefix(1).uppercased() + $0.dropFirst() }
            .joined(separator: " ")
    }

    static func isAddress(_ text: String) -> Bool {
        text.range(of: #"^[^\s@]+@[^\s@]+\.[A-Za-z]{2,}$"#, options: .regularExpression) != nil
    }
}

/// A review asked for by name, as the page's tabs list it.
struct LoopReviewRequest: Decodable, Identifiable, Equatable {
    let id: String
    let directoryId: String
    let number: Int
    let title: String
    /// open or approved.
    let state: String
    let files: Int
    let reviewers: [LoopReviewer]
    /// Its files, in the order they were chosen.
    var paths: [String]? = nil
    /// When it was asked for.
    var at: Date? = nil
    /// low, medium or high.
    var priority: String? = nil
    /// Who asked for it.
    var requestedBy: LoopReviewActor? = nil
    /// What the person who asked wrote with it.
    var note: String? = nil
    /// Conversations still open on its files.
    var openThreads: Int? = nil
    /// When it was approved, while it stands approved.
    var approvedAt: Date? = nil
    /// Out of sight for a while, while the snooze holds.
    var snooze: LoopReviewSnooze? = nil
    /// Open and not snoozed: what the sidebar, the bell and the badge count.
    var isWaiting: Bool { state == "open" && snooze == nil }
}

/// How pressing a review asked for by name is, chosen when it is asked for.
enum LoopReviewPriority: String, CaseIterable, Identifiable {
    case low, medium, high

    var id: String { rawValue }
    var title: String { rawValue.prefix(1).uppercased() + rawValue.dropFirst() }

    /// A review asked for before priorities were kept is medium, as the server stores it.
    init(_ saved: String?) { self = Self(rawValue: saved ?? "") ?? .medium }
}

struct LoopReviewComment: Decodable, Equatable, Identifiable {
    let id: String
    let author: LoopReviewActor
    /// The person who asked, when an AI wrote it.
    let initiatedBy: LoopReviewActor?
    let body: String
    let at: Date?
    /// Not yet sent by an approval.
    let pending: Bool
    var suggestion: LoopReviewThread.Suggestion? = nil
    /// What a backslash prompt asked an AI to do.
    var prompt: String? = nil
    /// The AI's edit, when it made one.
    var executionId: String? = nil
}

struct LoopReviewThread: Decodable, Equatable, Identifiable {
    struct Anchor: Decodable, Equatable {
        /// line, cell, value or file.
        let kind: String
        var line: Int? = nil
        var text: String? = nil
        var sheet: String? = nil
        var row: Int? = nil
        var column: Int? = nil
        var value: String? = nil
        var place: String? = nil
        var label: String? = nil
        /// The part of a PDF, deck or drawing a value note was left on.
        var objectId: String? = nil
        var spot: LoopReviewFileView.Spot? = nil
        var highlighted: String? = nil
    }
    struct Position: Decodable, Equatable {
        var line: Int? = nil
        var sheet: String? = nil
        var row: Int? = nil
        var column: Int? = nil
        var place: String? = nil
        var label: String? = nil
        /// The part of a PDF, deck or drawing the note is on, and where it sits.
        var objectId: String? = nil
        var spot: LoopReviewFileView.Spot? = nil
    }
    struct Mark: Decodable, Equatable {
        let at: Date?
        let by: LoopReviewActor?
        /// Found in a save rather than applied here.
        var saved: Bool? = nil
    }
    struct Suggestion: Decodable, Equatable {
        let before: String?
        let after: String
    }

    let id: String
    let path: String
    /// open, resolved, applied or outdated.
    let state: String
    let anchor: Anchor
    let by: LoopReviewActor?
    let at: Date?
    let resolved: Mark?
    let applied: Mark?
    let position: Position?
    /// "Line 9", "Accounting!B18", "Page 2".
    let place: String?
    var current: String? = nil
    let suggestion: Suggestion?
    let pending: Bool
    let comments: [LoopReviewComment]

    var isClosed: Bool { state == "resolved" || state == "applied" }
    /// The AI made the change this thread asked for.
    var editedByAI: Bool { applied?.by?.isAI == true }
    var people: [LoopReviewActor] {
        var seen = Set<String>()
        return comments.map(\.author).filter { seen.insert($0.id).inserted }
    }
}

/// One file of a review, drawn for its kind, with its threads.
struct LoopReviewFileView: Decodable, Equatable {
    struct Line: Decodable, Equatable {
        /// same, add or remove.
        let kind: String
        let text: String
        let before: Int?
        let after: Int?
    }
    struct Hunk: Decodable, Equatable { let lines: [Line] }
    struct Lines: Decodable, Equatable {
        let added: Int
        let removed: Int
        let hunks: [Hunk]
        let truncated: Bool
    }
    struct Column: Decodable, Equatable {
        let index: Int
        let letter: String
    }
    struct Cell: Decodable, Equatable {
        let value: String
        var before: String? = nil
        var changed: Bool? = nil
        var recalculated: Bool? = nil
    }
    struct Row: Decodable, Equatable {
        let number: Int
        /// same, modified, added or removed.
        let kind: String
        let cells: [Cell]
    }
    struct Heading: Decodable, Equatable {
        let number: Int
        let cells: [String]
    }
    struct SheetHunk: Decodable, Equatable {
        var heading: Heading? = nil
        let columns: [Column]
        let rows: [Row]
    }
    struct Sheet: Decodable, Equatable {
        let name: String
        let hunks: [SheetHunk]
    }
    struct Counts: Decodable, Equatable {
        let cells: Int
        let recalculated: Int
        let rowsAdded: Int
        let rowsRemoved: Int
    }
    struct Grid: Decodable, Equatable {
        let sheets: [Sheet]
        let counts: Counts
        let truncated: Bool
        let csv: Bool
    }
    struct Value: Decodable, Equatable {
        let kind: String
        let label: String?
        let place: String?
        let before: String?
        let after: String?
        var recalculated: Bool? = nil
        /// The object the value is now, and where it sits in the file.
        var objectId: String? = nil
        var spot: Spot? = nil
    }
    /// Where a part sits: a page or slide and a box on it as shares from its top left, a Word paragraph, or a drawing's element.
    struct Spot: Decodable, Equatable {
        struct Box: Decodable, Equatable {
            let x: Double
            let y: Double
            let width: Double
            let height: Double

            func contains(_ point: CGPoint) -> Bool {
                point.x >= x && point.x <= x + width && point.y >= y && point.y <= y + height
            }
            var area: Double { width * height }
            /// Normalized box (top-left shares 0...1) from a rect in PDF page space (bottom-left origin).
            static func from(_ rect: CGRect, in bounds: CGRect) -> Box? {
                guard bounds.width > 0, bounds.height > 0 else { return nil }
                return Box(x: Double((rect.minX - bounds.minX) / bounds.width),
                           y: Double((bounds.maxY - rect.maxY) / bounds.height),
                           width: Double(rect.width / bounds.width),
                           height: Double(rect.height / bounds.height))
            }
        }
        var page: Int? = nil
        var slide: Int? = nil
        var paragraph: Double? = nil
        var elementId: String? = nil
        var property: String? = nil
        var bbox: Box? = nil
    }
    /// A part of a file a note can sit on, as it reads now.
    struct Part: Decodable, Equatable, Identifiable {
        let objectId: String
        var versionId: String? = nil
        var place: String? = nil
        var label: String? = nil
        var value: String? = nil
        var spot: Spot? = nil
        /// False for a value Lasso works out (an area from lines, a size from the solid) or a whole model: notes only.
        var editable: Bool? = nil

        var id: String { objectId }
    }
    struct Size: Decodable, Equatable {
        let before: Int?
        let after: Int?
    }

    let path: String
    let previousPath: String?
    let fileId: String?
    let fileType: String?
    let change: String
    let kind: String
    /// The version shown; nil for a file removed from the folder.
    var contentHash: String? = nil
    /// Written in code, so shown in a code face.
    let code: Bool
    /// Lasso writes this kind of file itself when a suggestion is applied.
    let writable: Bool
    let viewed: Bool
    let size: Size
    let lines: Lines?
    let sheet: Grid?
    let values: [Value]?
    let valueCount: Int
    /// Every part of a PDF, deck or drawing as it reads now, so a note can sit on any of them.
    var spots: [Part]? = nil
    let threads: [LoopReviewThread]

    private struct Envelope: Decodable { let file: LoopReviewFileView }
    static func decode(_ data: Data) throws -> LoopReviewFileView {
        try LoopOverview.decoder().decode(Envelope.self, from: data).file
    }
}

/// A passage drawn on a page.
struct LoopNoteMark: Equatable {
    enum Tone { case plain, changed, chosen, lit }
    let objectId: String
    /// The page, when the part's reader knew it (a PDF page, a slide); otherwise its words are looked for in every page.
    let page: Int?
    /// Where on the page, when the reader knew; otherwise found on the page by `words`.
    let box: LoopReviewFileView.Spot.Box?
    let tone: Tone
    /// Open notes on it; a pin shows when there are any, or a tick once all are closed.
    let notes: Int
    let closed: Bool
    /// A part's words, looked for on the pages when its reader gave no box.
    var words: String? = nil

    /// The box on a page whose crop box is `bounds`, in PDF page space (origin bottom left).
    static func rect(_ box: LoopReviewFileView.Spot.Box, in bounds: CGRect) -> CGRect {
        CGRect(x: bounds.minX + box.x * bounds.width, y: bounds.maxY - (box.y + box.height) * bounds.height,
               width: box.width * bounds.width, height: box.height * bounds.height)
    }

    /// A point on a page as shares of its crop box from the top left, as spots are given.
    static func share(_ point: CGPoint, in bounds: CGRect) -> CGPoint {
        CGPoint(x: (point.x - bounds.minX) / bounds.width, y: (bounds.maxY - point.y) / bounds.height)
    }
}

/// Words highlighted in a passage, line or value, found again in its text: a page's layout may break, space or
/// curl the words differently from the file (a line break for a space, a curly quote for a straight one, a ligature).
enum LoopReviewHighlight {
    /// Highlighted words with their spacing made plain, or nil for none.
    static func words(_ text: String?) -> String? {
        let words = (text ?? "").split(whereSeparator: \.isWhitespace).joined(separator: " ")
        return words.isEmpty ? nil : words
    }

    /// Where `piece` sits in `whole`, any run of spaces matching any other and quote, dash and ligature forms matching
    /// each other; nil when it isn't there.
    static func range(of piece: String, in whole: String) -> Range<String.Index>? {
        let words = piece.split(whereSeparator: \.isWhitespace).map(String.init)
        guard !words.isEmpty else { return nil }
        let pattern = words.map(Self.pattern).joined(separator: #"\s+"#)
        return whole.range(of: pattern, options: [.regularExpression, .caseInsensitive])
    }

    static func contains(_ whole: String?, _ piece: String) -> Bool {
        guard let whole else { return false }
        return range(of: piece, in: whole) != nil
    }

    /// `whole` with the highlighted `piece` replaced by `after`; nil when the piece isn't in it.
    static func replacing(_ piece: String, in whole: String, with after: String) -> String? {
        if piece == whole { return after }
        guard let found = range(of: piece, in: whole) else { return nil }
        return whole.replacingCharacters(in: found, with: after)
    }

    /// One word as a pattern: each character matched literally, with its look-alikes.
    private static func pattern(_ word: String) -> String {
        var out = ""
        for character in word.precomposedStringWithCompatibilityMapping {
            switch character {
            case "'", "\u{2018}", "\u{2019}", "`", "\u{2032}": out += "['\u{2018}\u{2019}`\u{2032}]"
            case "\"", "\u{201C}", "\u{201D}", "\u{2033}": out += "[\"\u{201C}\u{201D}\u{2033}]"
            case "-", "\u{2010}", "\u{2011}", "\u{2012}", "\u{2013}", "\u{2014}", "\u{2212}": out += "[-\u{2010}-\u{2014}\u{2212}]"
            default: out += NSRegularExpression.escapedPattern(for: String(character))
            }
        }
        return out
    }
}

/// The card's words.
enum LoopReviewWords {
    /// This Mac's person, by the name macOS knows them by.
    static var myName: String {
        let name = NSFullUserName()
        return name.isEmpty ? "You" : name
    }

    /// A backslash at the start hands the rest to the AI writer.
    static func isPrompt(_ text: String) -> Bool {
        text.drop(while: \.isWhitespace).first == "\\"
    }

    /// "Dana", "Dana and ChatGPT", "Dana, Sam and 2 others".
    static func names(_ people: [LoopReviewActor]) -> String {
        // "You" leads a sentence and is "you" after a name.
        let shown = people.enumerated().map { index, person in person.isMe ? (index == 0 ? "You" : "you") : person.shownName }
        switch shown.count {
        case 0: return "No one"
        case 1: return shown[0]
        case 2: return "\(shown[0]) and \(shown[1])"
        case 3: return "\(shown[0]), \(shown[1]) and \(shown[2])"
        default: return "\(shown[0]), \(shown[1]) and \(shown.count - 2) others"
        }
    }

    /// "Dana Kim", "Dana Kim and Sam Lee", "Dana Kim, Sam Lee and 2 others".
    static func reviewerNames(_ reviewers: [LoopReviewer]) -> String {
        names(reviewers.map { LoopReviewActor(id: "email:\($0.email)", name: $0.name, type: "HUMAN_COLLABORATOR") })
    }

    /// The line under a review's title: who asked whom to look at how many files.
    static func requestHeadline(_ review: LoopReview) -> String {
        let asker = review.requestedBy.map { $0.isMe ? "You" : $0.shownName } ?? "Someone"
        return "\(asker) \(requestAction(review)) in \(review.name)"
    }

    /// What the asker did: "asked Dana Kim to review 2 files", "asked for a review of 1 file".
    static func requestAction(_ review: LoopReview) -> String {
        let files = review.files.count == 1 ? "1 file" : "\(review.files.count.formatted()) files"
        let reviewers = review.reviewers ?? []
        return reviewers.isEmpty ? "asked for a review of \(files)" : "asked \(reviewerNames(reviewers)) to review \(files)"
    }

    /// The headline after the names that lead it, to follow a name already shown:
    /// "edited 2 files since you approved Nov 12", "asked Sam Lee to review 3 files". Nil when no one leads it.
    static func action(_ review: LoopReview, now: Date = Date()) -> String? {
        if review.requestId != nil { return requestAction(review) }
        guard review.editedCount > 0 else { return nil }
        let line = headline(review, now: now), lead = names(review.people) + " "
        return line.hasPrefix(lead) ? String(line.dropFirst(lead.count)) : nil
    }

    /// The line under the folder's name: who edited how much since when, and the changes asked for.
    static func headline(_ review: LoopReview, now: Date = Date()) -> String {
        if review.requestId != nil { return requestHeadline(review) }
        let edited = review.editedCount
        let requests = review.requests ?? 0
        let since: String
        if let approver = review.base.approvedBy {
            since = "since \(approver.isMe ? "you" : approver.shownName) approved \(day(review.base.at, now: now))"
        } else {
            since = "since Lasso first read it \(day(review.base.at, now: now))"
        }
        let asked = requests == 1 ? "1 change requested" : "\(requests.formatted()) changes requested"
        guard edited > 0 else { return requests > 0 ? asked : "Nothing edited \(since)" }
        let lead = "\(names(review.people)) edited \(edited == 1 ? "1 file" : "\(edited.formatted()) files") \(since)"
        return requests > 0 ? "\(lead) \u{00B7} \(asked)" : lead
    }

    /// "today", "yesterday", "Nov 12".
    static func day(_ date: Date?, now: Date = Date()) -> String {
        guard let date else { return "" }
        let calendar = Calendar.current
        if calendar.isDate(date, inSameDayAs: now) { return "today" }
        if let yesterday = calendar.date(byAdding: .day, value: -1, to: now), calendar.isDate(date, inSameDayAs: yesterday) { return "yesterday" }
        return date.formatted(.dateTime.month(.abbreviated).day())
    }

    /// "Just now", "38 min ago", "3 hr ago", "Nov 12".
    static func ago(_ date: Date?, now: Date = Date()) -> String {
        guard let date else { return "" }
        let seconds = now.timeIntervalSince(date)
        if seconds < 60 { return "Just now" }
        if seconds < 3600 { return "\(Int(seconds / 60)) min ago" }
        if seconds < 86_400 { return "\(Int(seconds / 3600)) hr ago" }
        return day(date, now: now)
    }

    static func viewed(_ review: LoopReview) -> String {
        "\(review.viewedCount)/\(review.viewable.count) viewed"
    }

    /// What approving asks first: "2 files not viewed yet".
    static func notViewed(_ count: Int) -> String {
        count == 1 ? "1 file not viewed yet" : "\(count.formatted()) files not viewed yet"
    }

    /// "Saved once", "Saved 14 times".
    static func saves(_ count: Int) -> String {
        count == 1 ? "Saved once" : "Saved \(count.formatted()) times"
    }

    /// A review asked for by name shows its number; a folder's own review shows none.
    static func number(_ review: LoopReview) -> String? {
        review.number.map { "#\($0)" }
    }

    /// Under the file list when the server listed only the first files.
    static func unlisted(listed: Int, more: Int) -> String {
        "Lasso lists the first \(listed.formatted()) files. Approving covers all \((listed + more).formatted())."
    }

    /// A request chip's help: "High priority · You asked Dana Kim to review 2 files".
    static func requestHelp(_ asked: LoopReviewRequest) -> String {
        let asker = asked.requestedBy.map { $0.isMe ? "You" : $0.shownName } ?? "Someone"
        let files = asked.files == 1 ? "1 file" : "\(asked.files.formatted()) files"
        let who = asked.reviewers.isEmpty ? "asked for a review of \(files)" : "asked \(reviewerNames(asked.reviewers)) to review \(files)"
        return "\(LoopReviewPriority(asked.priority).title) priority \u{00B7} \(asker) \(who)"
    }

    /// The banner after a revert, with Undo beside it.
    static func reverted(_ name: String) -> String { "You reverted \(name) to how it read before these edits" }

    /// What Revert asks first.
    static func revertQuestion(_ name: String) -> String { "Write \(name) back as it read before these edits?" }

    /// A tab's help: "Edited by Dana Walker and ChatGPT"; nil when no one is named.
    static func editedBy(_ editors: [LoopReviewActor]) -> String? {
        editors.isEmpty ? nil : "Edited by \(names(editors))"
    }

    /// "You approved these changes with 1 comment".
    static func approved(_ approval: LoopReview.Approval) -> (lead: String, rest: String) {
        let who = approval.by.map { $0.isMe ? "You" : $0.shownName } ?? "Someone"
        let rest = approval.comments == 0 ? "" : approval.comments == 1 ? "with 1 comment" : "with \(approval.comments.formatted()) comments"
        return ("\(who) approved these changes", rest)
    }

    static func change(_ change: String) -> String {
        switch change {
        case "added": return "New"
        case "removed": return "Removed"
        case "renamed": return "Renamed"
        case "moved": return "Moved"
        case "unchanged": return "Change requested"
        case "review": return "To review"
        default: return "Edited"
        }
    }

    /// What a sheet's changes add up to: "2 cells · 1 recalculated · 1 row added".
    static func sheetCounts(_ counts: LoopReviewFileView.Counts) -> String {
        var parts: [String] = []
        let typed = counts.cells - counts.recalculated
        if typed > 0 { parts.append(typed == 1 ? "1 cell" : "\(typed.formatted()) cells") }
        if counts.recalculated > 0 { parts.append("\(counts.recalculated.formatted()) recalculated") }
        if counts.rowsAdded > 0 { parts.append(counts.rowsAdded == 1 ? "1 row added" : "\(counts.rowsAdded.formatted()) rows added") }
        if counts.rowsRemoved > 0 { parts.append(counts.rowsRemoved == 1 ? "1 row removed" : "\(counts.rowsRemoved.formatted()) rows removed") }
        return parts.isEmpty ? "No cells changed" : parts.joined(separator: " \u{00B7} ")
    }

    /// A closed thread's line: ("Suggestion applied", "Line 9 · Marcus Johnson").
    static func summary(_ thread: LoopReviewThread) -> (lead: String, rest: String) {
        let place = thread.place.map { [$0] } ?? []
        let author = thread.by.map { [$0.shownName] } ?? []
        if thread.state == "applied" {
            if let editor = thread.applied?.by, editor.isAI {
                let asker = thread.comments.last { $0.author.isAI }?.initiatedBy
                return ("\(editor.shownName) edited", (place + (asker.map { ["asked by \($0.shownName)"] } ?? [])).joined(separator: " \u{00B7} "))
            }
            if thread.applied?.saved == true { return ("Suggestion saved", (place + author).joined(separator: " \u{00B7} ")) }
            return ("Suggestion applied", (place + author).joined(separator: " \u{00B7} "))
        }
        if thread.state == "outdated" { return ("Outdated", (place + author).joined(separator: " \u{00B7} ")) }
        return ("Resolved", (place + author).joined(separator: " \u{00B7} "))
    }
}
