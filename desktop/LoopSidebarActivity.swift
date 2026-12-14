// What The Loop's sidebar tells at a glance, worked out once per read of the
// library rather than for every row on every redraw: each directory's newest
// change, each file's, who has been changing files, which links still show
// what they shared, and where Needs Review items wait.

import Foundation

struct LoopSidebarActivity: Equatable {
    /// Someone or something that changed files: a person, an AI, or a save seen on disk.
    struct Editor: Identifiable, Equatable {
        /// "self", "person:<name>", "agent:<name>" or "disk", as `editorID` names a change's maker.
        let id: String
        let name: String
        /// The actor's type as history gives it: HUMAN_SELF, HUMAN_COLLABORATOR, AI_AGENT, or nil for the disk.
        let type: String?
        var changes: Int
        var last: Date?

        var isAI: Bool { type == "AI_AGENT" }
    }

    /// Links shared out of a directory that are still live: those whose source
    /// reads as it did when shared, and those whose source has changed since.
    struct Links: Equatable {
        var working = 0
        var drifted = 0

        var live: Int { working + drifted }
    }

    /// A change this recent counts as happening now.
    static let liveFor: TimeInterval = 10 * 60
    /// A directory shows its newest change under its row for this long.
    static let previewFor: TimeInterval = 24 * 3600

    /// Each directory's newest edit (not its first reading, nor Lasso's own), by directory id.
    private(set) var latest: [String: LoopHistoryEntry] = [:]
    /// Each file's newest change, by file id.
    private(set) var files: [String: LoopHistoryEntry] = [:]
    /// The newest change anywhere, the first reading of a directory included.
    private(set) var newest: Date?
    /// How many changes the library lists.
    private(set) var changeCount = 0
    /// Who changed files, the most recent first.
    private(set) var editors: [Editor] = []
    private(set) var links: [String: Links] = [:]
    private(set) var allLinks = Links()
    /// Needs Review items, by directory, and the files they are about.
    private(set) var waiting: [String: Int] = [:]
    private(set) var waitingFiles: Set<String> = []

    static let empty = LoopSidebarActivity()

    private init() {}

    init(_ overview: LoopOverview) {
        var editors: [String: Editor] = [:]
        changeCount = overview.history.count
        for entry in overview.history {
            if let at = entry.at, newest.map({ at > $0 }) ?? true { newest = at }
            // A directory's first reading and Lasso's own rereading are no one's edits.
            let id = Self.editorID(entry)
            guard entry.change != "directory-added", id != "lasso" else { continue }
            if Self.isNewer(entry, than: latest[entry.directoryId]) { latest[entry.directoryId] = entry }
            if let file = entry.fileId, Self.isNewer(entry, than: files[file]) { files[file] = entry }
            var editor = editors[id] ?? Editor(id: id, name: Self.editorName(entry), type: entry.actor?.type, changes: 0, last: nil)
            editor.changes += 1
            if let at = entry.at, editor.last.map({ at > $0 }) ?? true { editor.last = at }
            editors[id] = editor
        }
        self.editors = editors.values.sorted { ($0.last ?? .distantPast, $1.name) > ($1.last ?? .distantPast, $0.name) }
        for link in overview.links.outgoing where link.status == "active" {
            var counted = links[link.directoryId] ?? Links()
            if link.drifted { counted.drifted += 1; allLinks.drifted += 1 } else { counted.working += 1; allLinks.working += 1 }
            links[link.directoryId] = counted
        }
        for item in overview.review {
            waiting[item.directoryId, default: 0] += 1
            if let file = item.fileId { waitingFiles.insert(file) }
        }
    }

    /// The directory's newest change while it is recent enough to show under its row.
    func preview(for directoryId: String, now: Date = Date()) -> LoopHistoryEntry? {
        guard let entry = latest[directoryId], let at = entry.at, now.timeIntervalSince(at) < Self.previewFor else { return nil }
        return entry
    }

    /// The file's newest change while it is recent enough to mark in the outline.
    func recentChange(to fileId: String, now: Date = Date()) -> LoopHistoryEntry? {
        guard let entry = files[fileId], let at = entry.at, now.timeIntervalSince(at) < Self.previewFor else { return nil }
        return entry
    }

    func editor(_ id: String?) -> Editor? { editors.first { $0.id == id } }

    private static func isNewer(_ entry: LoopHistoryEntry, than other: LoopHistoryEntry?) -> Bool {
        guard let other else { return true }
        return (entry.at ?? .distantPast) > (other.at ?? .distantPast)
    }

    /// Who made a change, as one key for everything they did: the person at
    /// this Mac, a collaborator or an AI by name, a save seen on disk, or Lasso.
    static func editorID(_ entry: LoopHistoryEntry) -> String {
        switch LoopChangeWords.who(entry.actor, source: entry.source) {
        case .disk: return "disk"
        case .lasso: return "lasso"
        case .agent(let name): return "agent:" + name.lowercased()
        case .person(let name): return entry.actor?.type == "HUMAN_SELF" ? "self" : "person:" + name.lowercased()
        }
    }

    /// The name the sidebar gives a change's maker: this Mac's person by their own name.
    static func editorName(_ entry: LoopHistoryEntry) -> String {
        if entry.actor?.type == "HUMAN_SELF" { return LoopReviewWords.myName }
        return LoopChangeWords.who(entry.actor, source: entry.source).title
    }

    /// "now", "4m", "3h", "2d", "5w", as a sidebar row ends.
    static func age(_ date: Date?, now: Date = Date()) -> String {
        guard let date else { return "" }
        let seconds = max(0, now.timeIntervalSince(date))
        if seconds < 60 { return "now" }
        if seconds < 3600 { return "\(Int(seconds / 60))m" }
        if seconds < 86_400 { return "\(Int(seconds / 3600))h" }
        if seconds < 7 * 86_400 { return "\(Int(seconds / 86_400))d" }
        if seconds < 365 * 86_400 { return "\(Int(seconds / (7 * 86_400)))w" }
        return "\(Int(seconds / (365 * 86_400)))y"
    }

    static func isLive(_ date: Date?, now: Date = Date()) -> Bool {
        guard let date else { return false }
        return now.timeIntervalSince(date) < liveFor
    }

    /// "1 change", "4 changes".
    static func changes(_ count: Int) -> String { count == 1 ? "1 change" : "\(count.formatted()) changes" }
}

/// A directory's two letters: the first of its first two words, or its first
/// two letters when it is one word ("Site Survey" SS, "Thesis" TH).
enum LoopMonogram {
    static func letters(_ name: String) -> String {
        let words = name.split(whereSeparator: { !$0.isLetter && !$0.isNumber }).map(String.init)
        if words.count >= 2, let a = words[0].first, let b = words[1].first { return String([a, b]).uppercased() }
        return String((words.first ?? name).prefix(2)).uppercased()
    }
}

/// A review shown in the sidebar beside the files it holds: the folder's own
/// review of what was edited since it was last approved, or one asked for by name.
struct LoopReviewMark: Identifiable, Equatable {
    enum Kind: Equatable {
        /// The folder's own review of its edits since it was last approved.
        case edits
        /// A review asked for by name, with its number.
        case request(Int)
    }

    /// "edits:<directory>" or "request:<id>".
    let id: String
    let kind: Kind
    let directoryId: String
    let title: String
    /// Its files, relative to the directory.
    let paths: [String]
    /// How many files it holds; more than `paths` when its list was cut short.
    let fileCount: Int
    /// Its place among its directory's reviews, which picks its colour, so two reviews in one directory never share one.
    let colorIndex: Int
    let at: Date?
    /// How pressing it is, for a review asked for by name.
    var priority: LoopReviewPriority? = nil
    /// Who asked for it, for a review asked for by name.
    var requestedBy: LoopReviewActor? = nil
    /// The request's id, for a review asked for by name.
    var requestId: String? { if case .request = kind { return String(id.dropFirst("request:".count)) } else { return nil } }
}

/// Which reviews wait in each directory and which files each touches, worked
/// out once each time the reviews are read, with O(1) lookups per file and folder.
struct LoopReviewMarks: Equatable {
    private(set) var byDirectory: [String: [LoopReviewMark]] = [:]
    private var byFile: [String: [String: [LoopReviewMark]]] = [:]
    private var byFolder: [String: [String: [LoopReviewMark]]] = [:]

    static let empty = LoopReviewMarks()
    private init() {}

    /// The folder's own review first, then those asked for by name, by number.
    init(folders: [LoopReviewFolder], requests: [LoopReviewRequest]) {
        var marks: [String: [LoopReviewMark]] = [:]
        for folder in folders where folder.state == "open" && folder.snooze == nil {
            let paths = folder.paths ?? []
            guard !paths.isEmpty else { continue }
            marks[folder.directoryId, default: []].append(LoopReviewMark(
                id: "edits:" + folder.directoryId, kind: .edits, directoryId: folder.directoryId, title: "Edits to approve",
                paths: paths, fileCount: max(folder.files, paths.count), colorIndex: 0, at: folder.at))
        }
        for request in requests.filter(\.isWaiting).sorted(by: { $0.number < $1.number }) {
            let paths = request.paths ?? []
            guard !paths.isEmpty else { continue }
            marks[request.directoryId, default: []].append(LoopReviewMark(
                id: "request:" + request.id, kind: .request(request.number), directoryId: request.directoryId,
                title: request.title.isEmpty ? "Review \(request.number)" : request.title,
                paths: paths, fileCount: max(request.files, paths.count), colorIndex: 0, at: request.at,
                priority: LoopReviewPriority(request.priority), requestedBy: request.requestedBy))
        }
        var numbered: [String: [LoopReviewMark]] = [:]
        var fileIndex: [String: [String: [LoopReviewMark]]] = [:]
        var folderIndex: [String: [String: [LoopReviewMark]]] = [:]
        for (dirId, list) in marks {
            let indexed = list.enumerated().map { index, mark in
                LoopReviewMark(id: mark.id, kind: mark.kind, directoryId: mark.directoryId, title: mark.title, paths: mark.paths,
                               fileCount: mark.fileCount, colorIndex: index, at: mark.at, priority: mark.priority,
                               requestedBy: mark.requestedBy)
            }
            numbered[dirId] = indexed
            var dirFiles: [String: [LoopReviewMark]] = [:]
            var dirFolders: [String: [LoopReviewMark]] = [:]
            for mark in indexed {
                var seenFiles = Set<String>()
                var seenFolders = Set<String>()
                for path in mark.paths {
                    if seenFiles.insert(path).inserted {
                        dirFiles[path, default: []].append(mark)
                    }
                    // Index every ancestor folder prefix once per mark so closed folders look up in O(1).
                    var cursor = path
                    while let slash = cursor.lastIndex(of: "/") {
                        cursor = String(cursor[..<slash])
                        if seenFolders.insert(cursor).inserted {
                            dirFolders[cursor, default: []].append(mark)
                        }
                    }
                }
            }
            fileIndex[dirId] = dirFiles
            folderIndex[dirId] = dirFolders
        }
        byDirectory = numbered
        byFile = fileIndex
        byFolder = folderIndex
    }

    func marks(in directoryId: String) -> [LoopReviewMark] { byDirectory[directoryId] ?? [] }

    /// The reviews that hold this file.
    func marks(for path: String, in directoryId: String) -> [LoopReviewMark] {
        byFile[directoryId]?[path] ?? []
    }

    /// The reviews that hold a file somewhere inside this folder.
    func marks(within folder: String, in directoryId: String) -> [LoopReviewMark] {
        let key = folder.hasSuffix("/") ? String(folder.dropLast()) : folder
        return byFolder[directoryId]?[key] ?? []
    }
}

/// A review's files laid out as a tree, for the card that shows them: folders
/// before files, each by name, with what each row's connecting lines need.
enum LoopReviewTree {
    struct Row: Identifiable, Equatable {
        /// The folder's or file's path within the directory.
        let path: String
        let name: String
        let isFolder: Bool
        /// 0 for what sits at the top of the directory.
        let depth: Int
        /// Whether it is the last under its folder, so its line ends here.
        let isLast: Bool
        /// For each folder above it, whether that folder has more below, so its line runs past this row.
        let continues: [Bool]
        var id: String { (isFolder ? "folder:" : "file:") + path }
    }

    static func rows(_ paths: [String]) -> [Row] {
        final class Node {
            var folders: [String: Node] = [:]
            var files: [String] = []
        }
        let root = Node()
        for path in Set(paths) {
            let parts = path.split(separator: "/").map(String.init)
            guard let file = parts.last else { continue }
            var node = root
            for folder in parts.dropLast() {
                if node.folders[folder] == nil { node.folders[folder] = Node() }
                node = node.folders[folder]!
            }
            node.files.append(file)
        }
        var rows: [Row] = []
        func walk(_ node: Node, prefix: String, depth: Int, continues: [Bool]) {
            let order = { (a: String, b: String) in a.localizedStandardCompare(b) == .orderedAscending }
            let entries = node.folders.keys.sorted(by: order).map { (name: $0, folder: true) }
                + node.files.sorted(by: order).map { (name: $0, folder: false) }
            for (index, entry) in entries.enumerated() {
                let last = index == entries.count - 1
                let path = prefix.isEmpty ? entry.name : prefix + "/" + entry.name
                rows.append(Row(path: path, name: entry.name, isFolder: entry.folder, depth: depth, isLast: last, continues: continues))
                if entry.folder, let child = node.folders[entry.name] {
                    walk(child, prefix: path, depth: depth + 1, continues: continues + [!last])
                }
            }
        }
        walk(root, prefix: "", depth: 0, continues: [])
        return rows
    }
}

