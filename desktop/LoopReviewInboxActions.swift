// What a person does in the Review Changes inbox: open the review above or
// below, tick reviews to act on together, approve or snooze them, and take
// that back from the note at the foot of the list. As in an inbox cleared
// from the keyboard, a review that leaves the list opens the one below it.

import Cocoa
import SwiftUI

/// The note at the foot of the list after an action, with Undo when it can be taken back.
struct LoopInboxToast: Identifiable, Equatable {
    let id = UUID()
    let text: String
    let undo: (() -> Void)?

    static func == (a: LoopInboxToast, b: LoopInboxToast) -> Bool { a.id == b.id }
}

/// The Snooze menu while it is open.
struct LoopSnoozeMenuState: Equatable {
    /// The reviews it snoozes.
    let ids: [String]
    /// Opened from the bar over ticked reviews, rather than the open review's header.
    let fromSelection: Bool
    let choices: [LoopSnoozeChoice]
    /// Every review it acts on is snoozed already, so it offers to bring them back too.
    let offersUnsnooze: Bool
    /// The row lit by the arrows.
    var lit = 0

    var rows: Int { choices.count + (offersUnsnooze ? 1 : 0) }
}

/// What Undo needs to take an approval back.
enum LoopInboxUndo {
    case folder(directoryId: String, approvalId: String)
    case request(String)
}

extension LoopReviewModel {
    // MARK: Moving and ticking

    /// Shows another tab, opening its first review unless the open one is under it.
    func switchTab(_ tab: LoopInboxTab) {
        guard tab != inboxTab else { return }
        withAnimation(.spring(response: 0.38, dampingFraction: 0.86)) {
            inboxTab = tab
            picked = []
            snoozeMenu = nil
        }
        openAfterRefresh = nil
        let list = inboxList
        if !list.contains(where: { $0.id == chosenItemID }) { open(list.first?.id) }
    }

    /// Opens the review `offset` rows along (the arrows); with Shift, ticks the rows passed over too.
    func stepReview(by offset: Int, extending: Bool) {
        let list = inboxList
        guard let next = LoopInbox.step(list, from: chosenItemID, by: offset) else { return }
        if extending {
            if pickAnchor == nil || picked.isEmpty { pickAnchor = chosenItemID }
            withAnimation(.spring(response: 0.3, dampingFraction: 0.86)) {
                picked.formUnion(LoopInbox.range(list, from: pickAnchor, to: next))
            }
        }
        guard next != chosenItemID else { return }
        withAnimation(.spring(response: 0.35, dampingFraction: 0.86)) { open(next) }
    }

    /// Ticks a review, or takes its tick off (X, or its checkbox).
    func togglePick(_ id: String) {
        withAnimation(.spring(response: 0.3, dampingFraction: 0.8)) {
            if picked.contains(id) { picked.remove(id) } else { picked.insert(id) }
        }
        pickAnchor = id
    }

    /// A click on a row: Command ticks it, Shift ticks every row from the last one ticked, a plain click opens it.
    func click(_ id: String, modifiers: NSEvent.ModifierFlags) {
        if modifiers.contains(.command) { return togglePick(id) }
        if modifiers.contains(.shift) {
            let anchor = pickAnchor ?? chosenItemID
            withAnimation(.spring(response: 0.3, dampingFraction: 0.86)) {
                picked.formUnion(LoopInbox.range(inboxList, from: anchor, to: id))
            }
            pickAnchor = anchor
            return
        }
        withAnimation(.spring(response: 0.35, dampingFraction: 0.86)) { open(id) }
    }

    /// Ticks every row the list shows (Command-A), or takes the ticks off when all are ticked.
    func pickAll() {
        let all = Set(inboxList.map(\.id))
        withAnimation(.spring(response: 0.3, dampingFraction: 0.86)) { picked = picked == all ? [] : all }
    }

    func clearPicks() {
        withAnimation(.spring(response: 0.3, dampingFraction: 0.86)) { picked = [] }
        pickAnchor = nil
    }

    /// The reviews an action takes: those ticked, in the list's order, or else the open one.
    var actedOn: [String] {
        if !picked.isEmpty { return inboxList.map(\.id).filter(picked.contains) }
        return chosenItemID.map { [$0] } ?? []
    }

    // MARK: Approving

    /// E: approves the ticked reviews; with none ticked, the open one, asking first when it has files not viewed.
    func approveFromKeys() {
        guard picked.isEmpty else { return approve(actedOn) }
        guard let review, review.approval == nil, !tabs(review).isEmpty else { return }
        if review.unviewed > 0 { approveAsked += 1 } else { approve() }
    }

    /// Approves reviews; the open one among them gives way to the next, and the note offers Undo.
    func approve(_ ids: [String], done: (() -> Void)? = nil) {
        let items = ids.compactMap { id in inboxItems.first { $0.id == id } }.filter { $0.state == "open" }
        guard !items.isEmpty else { done?(); return }
        let leaving = Set(items.map(\.id))
        moveOn(leaving: leaving)
        var undos: [LoopInboxUndo] = []
        let group = DispatchGroup()
        for item in items {
            group.enter()
            if let request = item.requestId {
                post("api/reviews/requests/\(request)/approve", [:]) { ok in
                    if ok { undos.append(.request(request)) }
                    group.leave()
                }
            } else {
                post("api/reviews/\(item.directoryId)/approve", [:], answer: { data in
                    if let approval = (try? LoopReview.decode(data))?.approval?.id {
                        undos.append(.folder(directoryId: item.directoryId, approvalId: approval))
                    }
                }) { _ in group.leave() }
            }
        }
        group.notify(queue: .main) { [weak self] in
            done?()
            guard let self, !undos.isEmpty else { return }
            let first = items.first?.id
            showToast(LoopInboxWords.approved(items.map(LoopInboxWords.noteTitle))) { [weak self] in
                self?.takeBack(undos, reopen: first)
            }
        }
    }

    /// Takes approvals back; the first review opens again once it is back under Open.
    func takeBack(_ undos: [LoopInboxUndo], reopen: String?) {
        openAfterRefresh = reopen
        for undo in undos {
            switch undo {
            case .folder(let directoryId, let approvalId): post("api/reviews/\(directoryId)/undo", ["approvalId": approvalId]) { _ in }
            case .request(let id): post("api/reviews/requests/\(id)/undo", [:]) { _ in }
            }
        }
    }

    // MARK: Snoozing

    /// H, or the Snooze button: the menu over the ticked reviews, or the open one. Again closes it.
    func openSnoozeMenu(fromSelection: Bool) {
        if snoozeMenu != nil { return closeSnoozeMenu() }
        let ids = fromSelection ? actedOn : (chosenItemID.map { [$0] } ?? [])
        let items = ids.compactMap { id in inboxItems.first { $0.id == id } }.filter { $0.state == "open" }
        guard !items.isEmpty else { return }
        withAnimation(.spring(response: 0.28, dampingFraction: 0.86)) {
            snoozeMenu = LoopSnoozeMenuState(ids: items.map(\.id), fromSelection: fromSelection,
                                             choices: LoopInbox.snoozeChoices(now: Date()),
                                             offersUnsnooze: items.allSatisfy { $0.snooze != nil })
        }
    }

    func closeSnoozeMenu() {
        withAnimation(.easeOut(duration: 0.14)) { snoozeMenu = nil }
    }

    /// A row of the Snooze menu: a time, or bringing the reviews back.
    func chooseSnooze(_ row: Int) {
        guard let menu = snoozeMenu, row >= 0, row < menu.rows else { return }
        closeSnoozeMenu()
        if row < menu.choices.count { snooze(menu.ids, until: menu.choices[row].until) } else { unsnooze(menu.ids) }
    }

    /// Snoozes reviews until a time, or with none until their folder is next saved; the note offers Undo.
    func snooze(_ ids: [String], until: Date?) {
        let items = ids.compactMap { id in inboxItems.first { $0.id == id } }.filter { $0.state == "open" }
        guard !items.isEmpty else { return }
        if inboxTab != .snoozed { moveOn(leaving: Set(items.map(\.id))) }
        let body: [String: Any] = ["reviews": items.map(\.reference),
                                   "until": until.map { ISO8601DateFormatter().string(from: $0) } ?? NSNull()]
        post("api/reviews/snooze", body, answer: { [weak self] data in self?.takeLists(data) }) { [weak self] ok in
            guard ok, let self else { return }
            let first = items.first?.id
            showToast(LoopInboxWords.snoozed(items.map(LoopInboxWords.noteTitle))) { [weak self] in
                self?.unsnooze(items.map(\.id), reopen: first)
            }
        }
    }

    /// Brings snoozed reviews back under Open now. From Undo, the first opens again there.
    func unsnooze(_ ids: [String], reopen: String? = nil) {
        let items = ids.compactMap { id in inboxItems.first { $0.id == id } }
        guard !items.isEmpty else { return }
        if let reopen { openAfterRefresh = reopen } else if inboxTab == .snoozed { moveOn(leaving: Set(items.map(\.id))) }
        post("api/reviews/unsnooze", ["reviews": items.map(\.reference)], answer: { [weak self] data in self?.takeLists(data) }) { [weak self] ok in
            guard ok, reopen == nil, let self else { return }
            showToast(LoopInboxWords.unsnoozed(items.map(LoopInboxWords.noteTitle)), undo: nil)
        }
    }

    // MARK: The note and what follows an action

    func showToast(_ text: String, undo: (() -> Void)?) {
        withAnimation(.spring(response: 0.42, dampingFraction: 0.82)) { toast = LoopInboxToast(text: text, undo: undo) }
    }

    /// Undo on the note (Z, or Command-Z).
    func undoToast() {
        guard let toast else { return }
        withAnimation(.spring(response: 0.36, dampingFraction: 0.86)) { self.toast = nil }
        toast.undo?()
    }

    /// Before reviews leave the list: takes their ticks off, and opens the next row when the open one is among them.
    private func moveOn(leaving: Set<String>) {
        let next = LoopInbox.neighbour(of: chosenItemID, leaving: leaving, in: inboxList)
        withAnimation(.spring(response: 0.35, dampingFraction: 0.86)) {
            picked.subtract(leaving)
            if next != chosenItemID, let next { open(next) }
        }
    }

    /// The review lists a snooze answered with.
    private func takeLists(_ data: Data) {
        struct Lists: Decodable {
            let folders: [LoopReviewFolder]
            let requests: [LoopReviewRequest]
        }
        guard let lists = try? LoopOverview.decoder().decode(Lists.self, from: data) else { return }
        take(folders: lists.folders, requests: lists.requests)
    }
}

/// The Review Changes page's keys, never while a field is being typed in: the arrows move between reviews
/// (with Shift, ticking them), J and K between the open review's files, V marks a file viewed, C comments,
/// X ticks a review, Command-A ticks them all, Escape takes the ticks off, E approves, H snoozes (then 1 to 4,
/// or the arrows and Return), Z undoes what the note offers to, and / searches.
final class LoopReviewKeys {
    private var monitor: Any?

    func attach(_ model: LoopReviewModel) {
        detach()
        monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak model] event in
            guard let model, model.draft == nil else { return event }
            return Self.handle(event, model) ? nil : event
        }
    }

    func detach() {
        if let monitor { NSEvent.removeMonitor(monitor) }
        monitor = nil
    }

    deinit { detach() }

    private static let down: UInt16 = 125, up: UInt16 = 126, escape: UInt16 = 53, enter: UInt16 = 36, padEnter: UInt16 = 76

    /// Whether the page took the key.
    static func handle(_ event: NSEvent, _ model: LoopReviewModel) -> Bool {
        let flags = event.modifierFlags.intersection([.command, .control, .option, .shift])
        let key = event.charactersIgnoringModifiers?.lowercased() ?? ""
        if var menu = model.snoozeMenu, flags.isEmpty {
            switch event.keyCode {
            case escape: model.closeSnoozeMenu()
            case down, up:
                menu.lit = (menu.lit + (event.keyCode == down ? 1 : -1) + menu.rows) % menu.rows
                model.snoozeMenu = menu
            case enter, padEnter: model.chooseSnooze(menu.lit)
            default:
                if key == "h" { model.closeSnoozeMenu(); return true }
                guard let digit = Int(key), (1...menu.rows).contains(digit) else { return false }
                model.chooseSnooze(digit - 1)
            }
            return true
        }
        guard event.window?.title == Loop.title, !LoopSearchShortcut.typing(in: event.window) else { return false }
        if flags == .command {
            switch key {
            case "a": model.pickAll()
            case "z" where model.toast?.undo != nil: model.undoToast()
            default: return false
            }
            return true
        }
        if flags == .shift, event.keyCode == down || event.keyCode == up {
            model.stepReview(by: event.keyCode == down ? 1 : -1, extending: true)
            return true
        }
        guard flags.isEmpty else { return false }
        switch event.keyCode {
        case down: model.stepReview(by: 1, extending: false); return true
        case up: model.stepReview(by: -1, extending: false); return true
        case escape where !model.picked.isEmpty: model.clearPicks(); return true
        default: break
        }
        switch key {
        case "j": model.stepFile(by: 1)
        case "k": model.stepFile(by: -1)
        case "v" where !event.isARepeat: model.toggleViewed()
        case "c" where !event.isARepeat: model.composeFor = model.chosenFile
        case "x" where !event.isARepeat: if let id = model.chosenItemID { model.togglePick(id) }
        case "e" where !event.isARepeat: model.approveFromKeys()
        case "h" where !event.isARepeat: model.openSnoozeMenu(fromSelection: !model.picked.isEmpty)
        case "z" where !event.isARepeat && model.toast?.undo != nil: model.undoToast()
        case "/": model.searchAsked += 1
        default: return false
        }
        return true
    }
}
