// Review Changes as an inbox that is cleared from the keyboard: every review
// is one row, a folder's own review of its edits or one asked for by name,
// under three tabs (Open, Snoozed, Approved), searched and sorted, and
// snoozed until a time or until its folder is next saved. The rules and the
// words the rows say are here, without a window, so they can be checked.

import Foundation

/// One review as the inbox lists it.
struct LoopInboxItem: Identifiable, Equatable {
    enum Kind: Equatable { case edits, request }

    /// "folder:<directory id>" or "request:<request id>".
    let id: String
    let kind: Kind
    let directoryId: String
    let requestId: String?
    let folder: String
    let title: String
    /// The line under the title: a request's note, or else its files.
    let preview: String
    /// Who the row is from: those who edited, or who asked.
    let from: [LoopReviewActor]
    let reviewers: [LoopReviewer]
    /// When the folder was last saved, or when the review was asked for.
    let at: Date?
    let approvedAt: Date?
    let priority: LoopReviewPriority?
    let number: Int?
    let files: Int
    let viewed: Int?
    let openThreads: Int
    /// open, approved or empty.
    let state: String
    let snooze: LoopReviewSnooze?
    let paths: [String]

    static func folderID(_ directoryId: String) -> String { "folder:\(directoryId)" }
    static func requestID(_ requestId: String) -> String { "request:\(requestId)" }

    /// The tab the row is under; none for a folder with nothing edited.
    var tab: LoopInboxTab? {
        if state == "approved" { return .approved }
        guard state == "open", kind == .request || files > 0 else { return nil }
        return snooze == nil ? .open : .snoozed
    }

    /// What the server is told the review is, to snooze it.
    var reference: [String: String] {
        requestId.map { ["requestId": $0] } ?? ["directoryId": directoryId]
    }

    /// Everything a search looks through, in lower case.
    var searchText: String {
        var parts: [String] = [title, folder, preview]
        parts += from.map(\.shownName)
        for reviewer in reviewers { parts += [reviewer.name, reviewer.email] }
        parts += paths
        if let number { parts.append("#\(number)") }
        return parts.joined(separator: "\n").lowercased()
    }
}

enum LoopInboxTab: String, CaseIterable, Identifiable {
    case open, snoozed, approved
    var id: String { rawValue }
    var title: String {
        switch self {
        case .open: return "Open"
        case .snoozed: return "Snoozed"
        case .approved: return "Approved"
        }
    }
}

enum LoopInboxSort: String, CaseIterable, Identifiable {
    case newest, oldest, priority
    var id: String { rawValue }
    var title: String {
        switch self {
        case .newest: return "Newest"
        case .oldest: return "Oldest"
        case .priority: return "Priority"
        }
    }
}

/// A time to snooze until, as the Snooze menu offers it.
struct LoopSnoozeChoice: Identifiable, Equatable {
    /// later, tomorrow, nextWeek or nextSave.
    let id: String
    let title: String
    /// When it comes back, beside the title: "6:15 PM", "Tue 9:00 AM".
    let when: String
    /// Nil until the folder's next save.
    let until: Date?
}

enum LoopInbox {
    /// Every review as a row: the folders' own reviews, then those asked for by name.
    static func items(folders: [LoopReviewFolder], requests: [LoopReviewRequest]) -> [LoopInboxItem] {
        let names = Dictionary(folders.map { ($0.directoryId, $0.name) }, uniquingKeysWith: { first, _ in first })
        let edits = folders.map { folder in
            LoopInboxItem(id: LoopInboxItem.folderID(folder.directoryId), kind: .edits, directoryId: folder.directoryId, requestId: nil,
                          folder: folder.name, title: LoopInboxWords.edited(folder.files),
                          preview: LoopInboxWords.fileNames(folder.paths ?? [], total: folder.files),
                          from: folder.people, reviewers: [], at: folder.at, approvedAt: folder.approvedAt, priority: nil, number: nil,
                          files: folder.files, viewed: folder.viewed, openThreads: folder.openThreads, state: folder.state,
                          snooze: folder.snooze, paths: folder.paths ?? [])
        }
        let asked = requests.map { request in
            let note = (request.note ?? "").split(whereSeparator: \.isNewline).first.map(String.init) ?? ""
            return LoopInboxItem(id: LoopInboxItem.requestID(request.id), kind: .request, directoryId: request.directoryId,
                                 requestId: request.id, folder: names[request.directoryId] ?? "",
                                 title: request.title.isEmpty ? "Review #\(request.number)" : request.title,
                                 preview: note.isEmpty ? LoopInboxWords.fileNames(request.paths ?? [], total: request.files) : note,
                                 from: request.requestedBy.map { [$0] } ?? [], reviewers: request.reviewers, at: request.at,
                                 approvedAt: request.approvedAt, priority: LoopReviewPriority(request.priority), number: request.number,
                                 files: request.files, viewed: nil, openThreads: request.openThreads ?? 0, state: request.state,
                                 snooze: request.snooze, paths: request.paths ?? [])
        }
        return edits + asked
    }

    /// The rows under a tab that hold every word searched for, in the order chosen. `keeping` is a row shown
    /// under Open though it has no tab: a folder someone chose a file in to ask a change of.
    static func list(_ items: [LoopInboxItem], tab: LoopInboxTab, sort: LoopInboxSort, search: String,
                     keeping: String? = nil) -> [LoopInboxItem] {
        let words = search.lowercased().split(whereSeparator: \.isWhitespace)
        let shown = items.filter { item in
            (item.tab == tab || (tab == .open && item.tab == nil && item.id == keeping))
                && words.allSatisfy { item.searchText.contains($0) }
        }
        return sorted(shown, by: sort, tab: tab)
    }

    /// How many rows each tab holds, whatever is searched for.
    static func counts(_ items: [LoopInboxItem]) -> [LoopInboxTab: Int] {
        var counts: [LoopInboxTab: Int] = [:]
        for item in items { if let tab = item.tab { counts[tab, default: 0] += 1 } }
        return counts
    }

    /// Newest or oldest by when each was saved or asked for (approved ones by when they were approved); by
    /// priority, High first, then Medium with a folder's own edits, then Low, each newest first.
    static func sorted(_ items: [LoopInboxItem], by sort: LoopInboxSort, tab: LoopInboxTab) -> [LoopInboxItem] {
        let when = { (item: LoopInboxItem) -> Date in (tab == .approved ? item.approvedAt ?? item.at : item.at) ?? .distantPast }
        let rank = { (item: LoopInboxItem) -> Int in
            switch item.priority {
            case .high: return 0
            case .low: return 2
            default: return 1
            }
        }
        return items.enumerated().sorted { a, b in
            let (x, y) = (a.element, b.element)
            switch sort {
            case .oldest where when(x) != when(y): return when(x) < when(y)
            case .priority where rank(x) != rank(y): return rank(x) < rank(y)
            case .newest where when(x) != when(y), .priority where when(x) != when(y): return when(x) > when(y)
            default: return a.offset < b.offset
            }
        }.map(\.element)
    }

    /// The row `offset` places from `id`, stopping at either end; the first when none is open.
    static func step(_ list: [LoopInboxItem], from id: String?, by offset: Int) -> String? {
        guard let index = list.firstIndex(where: { $0.id == id }) else { return list.first?.id }
        return list[max(0, min(list.count - 1, index + offset))].id
    }

    /// The row to open once `leaving` leave the list: the open one if it stays, else the first below it that
    /// stays, else the nearest above, else none.
    static func neighbour(of current: String?, leaving: Set<String>, in list: [LoopInboxItem]) -> String? {
        guard let current, leaving.contains(current) else { return current }
        guard let index = list.firstIndex(where: { $0.id == current }) else { return list.first { !leaving.contains($0.id) }?.id }
        return list[(index + 1)...].first { !leaving.contains($0.id) }?.id
            ?? list[..<index].last { !leaving.contains($0.id) }?.id
    }

    /// The rows from `anchor` to `id` along the list, both included, for Shift with an arrow or a click.
    static func range(_ list: [LoopInboxItem], from anchor: String?, to id: String) -> [String] {
        guard let start = list.firstIndex(where: { $0.id == anchor }), let end = list.firstIndex(where: { $0.id == id }) else { return [id] }
        return list[min(start, end)...max(start, end)].map(\.id)
    }

    /// Later today (three hours on, to the next quarter hour, before six in the evening), tomorrow at nine,
    /// next week (a Monday at nine at least two days away), and until the folder's next save.
    static func snoozeChoices(now: Date, calendar: Calendar = .current, locale: Locale = .current) -> [LoopSnoozeChoice] {
        var choices: [LoopSnoozeChoice] = []
        let time = formatter("h:mm a", calendar: calendar, locale: locale)
        if calendar.component(.hour, from: now) < 18 {
            let later = Date(timeIntervalSinceReferenceDate: (now.timeIntervalSinceReferenceDate / 60).rounded(.down) * 60 + 3 * 3600)
            let quarter = (15 - calendar.component(.minute, from: later) % 15) % 15
            let rounded = later.addingTimeInterval(Double(quarter) * 60)
            if calendar.isDate(rounded, inSameDayAs: now) {
                choices.append(LoopSnoozeChoice(id: "later", title: "Later today", when: time.string(from: rounded), until: rounded))
            }
        }
        let today = calendar.startOfDay(for: now)
        if let tomorrow = calendar.date(byAdding: .day, value: 1, to: today).flatMap({ calendar.date(bySettingHour: 9, minute: 0, second: 0, of: $0) }) {
            choices.append(LoopSnoozeChoice(id: "tomorrow", title: "Tomorrow", when: formatter("EEE h:mm a", calendar: calendar, locale: locale).string(from: tomorrow),
                                            until: tomorrow))
        }
        var monday = calendar.nextDate(after: now, matching: DateComponents(hour: 9, minute: 0, weekday: 2), matchingPolicy: .nextTime)
        if let found = monday, found.timeIntervalSince(today) < 2 * 86_400 {
            monday = calendar.date(byAdding: .day, value: 7, to: found)
        }
        if let monday {
            choices.append(LoopSnoozeChoice(id: "nextWeek", title: "Next week", when: formatter("EEE, MMM d", calendar: calendar, locale: locale).string(from: monday),
                                            until: monday))
        }
        choices.append(LoopSnoozeChoice(id: "nextSave", title: "Until the next save", when: "", until: nil))
        return choices
    }

    static func formatter(_ format: String, calendar: Calendar, locale: Locale) -> DateFormatter {
        let formatter = DateFormatter()
        formatter.calendar = calendar
        formatter.timeZone = calendar.timeZone
        formatter.locale = locale
        formatter.dateFormat = format
        return formatter
    }
}

/// The inbox's words.
enum LoopInboxWords {
    /// "3 files edited".
    static func edited(_ files: Int) -> String { files == 1 ? "1 file edited" : "\(files.formatted()) files edited" }

    /// "crew.csv, backoff.ts and 2 more".
    static func fileNames(_ paths: [String], total: Int) -> String {
        let names = paths.map { ($0 as NSString).lastPathComponent }
        guard !names.isEmpty else { return total == 1 ? "1 file" : "\(total.formatted()) files" }
        let shown = names.prefix(2).joined(separator: ", ")
        let more = max(total, names.count) - min(2, names.count)
        return more > 0 ? "\(shown) and \(more.formatted()) more" : shown
    }

    /// Who a row is from, short enough to leave room for the folder: "Dana Walker and ChatGPT", "Dana Walker +2", or "Someone".
    static func from(_ item: LoopInboxItem) -> String {
        guard let first = item.from.first else { return "Someone" }
        if item.kind == .request { return first.shownName }
        return item.from.count > 2 ? "\(LoopReviewWords.names([first])) +\(item.from.count - 1)" : LoopReviewWords.names(item.from)
    }

    /// A row's age: "Now", "4m", "2h", "3d", "Nov 12".
    static func age(_ date: Date?, now: Date = Date(), calendar: Calendar = .current, locale: Locale = .current) -> String {
        guard let date else { return "" }
        let seconds = max(0, now.timeIntervalSince(date))
        if seconds < 60 { return "Now" }
        if seconds < 3600 { return "\(Int(seconds / 60))m" }
        if seconds < 86_400 { return "\(Int(seconds / 3600))h" }
        if seconds < 7 * 86_400 { return "\(Int(seconds / 86_400))d" }
        return LoopInbox.formatter("MMM d", calendar: calendar, locale: locale).string(from: date)
    }

    /// A snoozed row's pill: "Until 6:15 PM", "Until Tue 9:00 AM", "Until Dec 14", "Until the next save".
    static func until(_ snooze: LoopReviewSnooze, now: Date = Date(), calendar: Calendar = .current, locale: Locale = .current) -> String {
        guard let until = snooze.until else { return "Until the next save" }
        let format = calendar.isDate(until, inSameDayAs: now) ? "h:mm a"
            : until.timeIntervalSince(now) < 6 * 86_400 ? "EEE h:mm a" : "MMM d"
        return "Until " + LoopInbox.formatter(format, calendar: calendar, locale: locale).string(from: until)
    }

    /// The note after a snooze: Snoozed “Hours”, Snoozed 3 reviews.
    static func snoozed(_ titles: [String]) -> String { done("Snoozed", titles) }

    /// The note after approving: Approved “Hours”, Approved 3 reviews.
    static func approved(_ titles: [String]) -> String { done("Approved", titles) }

    /// The note after bringing reviews back: Unsnoozed “Hours”.
    static func unsnoozed(_ titles: [String]) -> String { done("Unsnoozed", titles) }

    private static func done(_ verb: String, _ titles: [String]) -> String {
        titles.count == 1 ? "\(verb) \u{201C}\(titles[0])\u{201D}" : "\(verb) \(titles.count.formatted()) reviews"
    }

    /// "2 selected".
    static func picked(_ count: Int) -> String { "\(count.formatted()) selected" }

    /// What a row's title says in a note: a request's title, or for a folder's edits its name.
    static func noteTitle(_ item: LoopInboxItem) -> String { item.kind == .request ? item.title : item.folder }

    /// The inbox's keys, for the keyboard button's help.
    static let keys = """
        \u{2191} \u{2193}  previous and next review
        J K  previous and next file \u{00B7} V viewed \u{00B7} C comment
        X  select \u{00B7} \u{21E7}\u{2191} \u{21E7}\u{2193}  select along \u{00B7} \u{2318}A  select all \u{00B7} Esc  clear
        E  approve \u{00B7} H  snooze, then 1 to 4 \u{00B7} Z  undo
        /  search
        """
}
