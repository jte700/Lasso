// The Review Changes inbox: the column of reviews beside the open one, after
// an inbox cleared from the keyboard. At its head a search field, the sort and
// New Review, which give way to "2 selected" with Snooze, Approve and Clear
// while reviews are ticked; then the Open, Snoozed and Approved tabs; then a
// row per review: who it is from and its folder, its age, its title, a line
// of its note or files, and its marks (priority, number, conversations, the
// snooze or approval) with the faces of those asked to review it. The open
// row is outlined, ticked rows tinted. A note at the foot offers Undo.

import Cocoa
import SwiftUI

struct LoopReviewInboxList: View {
    @ObservedObject var store: LoopStore
    @ObservedObject var model: LoopReviewModel
    let list: [LoopInboxItem]
    @FocusState private var searching: Bool

    var body: some View {
        VStack(spacing: 0) {
            Group {
                if model.picked.isEmpty { head } else { selectionBar }
            }
            .frame(height: LoopReviewPage.barHeight)
            .padding(.horizontal, 12)
            .zIndex(1)
            tabs.padding(.horizontal, 12).padding(.bottom, 8)
            rows
        }
        .overlay(alignment: .bottom) { toast }
        .onChange(of: model.searchAsked) { _ in searching = true }
    }

    // MARK: Head

    private var head: some View {
        HStack(spacing: 8) {
            HStack(spacing: 7) {
                Image(systemName: "magnifyingglass").font(.system(size: 11.5, weight: .medium)).foregroundStyle(LoopLook.ink3)
                TextField("", text: $model.inboxSearch, prompt: Text("Search").foregroundColor(LoopLook.ink3))
                    .textFieldStyle(.plain).font(LoopReviewStyle.font(13)).foregroundStyle(LoopLook.ink)
                    .focused($searching)
                    .onExitCommand { model.inboxSearch = ""; searching = false }
                if !model.inboxSearch.isEmpty {
                    Button { model.inboxSearch = "" } label: {
                        Image(systemName: "xmark.circle.fill").font(.system(size: 12)).foregroundStyle(LoopLook.ink3)
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.horizontal, 9).frame(height: LoopReviewStyle.control)
            .background(RoundedRectangle(cornerRadius: LoopReviewStyle.radius, style: .continuous).fill(LoopLook.page.opacity(0.25)))
            .overlay(RoundedRectangle(cornerRadius: LoopReviewStyle.radius, style: .continuous)
                .strokeBorder(searching ? LoopLook.sky.opacity(0.55) : LoopReviewStyle.edge, lineWidth: 1))
            .help("Search reviews by title, folder, file or person (/)")
            sortMenu
            LoopHover { hovering in
                Button { model.startReview(folder: model.chosenFolder) } label: {
                    Image(systemName: "plus").font(.system(size: 12, weight: .medium)).foregroundStyle(hovering ? LoopLook.ink : LoopLook.ink2)
                        .frame(width: LoopReviewStyle.control - 20)
                        .loopReviewOutline(lit: hovering)
                }
                .buttonStyle(.plain)
                .help("New Review: choose reviewers and the files to look at")
            }
        }
    }

    private var sortMenu: some View {
        Menu {
            Picker("Sort", selection: $model.inboxSort) {
                ForEach(LoopInboxSort.allCases) { sort in Text(sort.title).tag(sort) }
            }
            .pickerStyle(.inline)
            .labelsHidden()
        } label: {
            HStack(spacing: 5) {
                Image(systemName: "arrow.up.arrow.down").font(.system(size: 10.5, weight: .medium))
                Text(model.inboxSort.title).font(LoopReviewStyle.font(13))
                Image(systemName: "chevron.down").font(.system(size: 8.5, weight: .semibold))
            }
            .foregroundStyle(LoopLook.ink2)
        }
        .menuStyle(.borderlessButton)
        .menuIndicator(.hidden)
        .fixedSize()
        .loopReviewOutline()
        .help("Order the reviews")
    }

    /// While reviews are ticked: how many, and what can be done to them all.
    private var selectionBar: some View {
        let all = !list.isEmpty && list.allSatisfy { model.picked.contains($0.id) }
        return HStack(spacing: 4) {
            Button { model.pickAll() } label: {
                RoundedRectangle(cornerRadius: 4, style: .continuous).fill(LoopLook.sky).frame(width: 16, height: 16)
                    .overlay {
                        Image(systemName: all ? "checkmark" : "minus").font(.system(size: 9.5, weight: .bold)).foregroundStyle(LoopLook.onSky)
                    }
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help(all ? "Untick all (\u{2318}A)" : "Tick all (\u{2318}A)")
            Text(LoopInboxWords.picked(model.picked.count)).font(LoopReviewStyle.font(13, .medium)).foregroundStyle(LoopLook.ink)
                .padding(.leading, 8).monospacedDigit()
            Spacer(minLength: 8)
            if model.inboxTab != .approved {
                LoopInboxBarButton(symbol: "clock", help: "Snooze the ticked reviews (H)") { model.openSnoozeMenu(fromSelection: true) }
                    .overlay(alignment: .topTrailing) {
                        if let menu = model.snoozeMenu, menu.fromSelection {
                            LoopSnoozeMenu(model: model, menu: menu).offset(x: 36, y: 38)
                                .transition(.opacity.combined(with: .scale(scale: 0.96, anchor: .top)))
                        }
                    }
                LoopInboxBarButton(symbol: "checkmark", help: "Approve the ticked reviews (E)") { model.approve(model.actedOn) }
            }
            LoopInboxBarButton(symbol: "xmark", help: "Untick (Esc)") { model.clearPicks() }
        }
        .transition(.opacity)
    }

    // MARK: Tabs

    private var tabs: some View {
        let counts = LoopInbox.counts(model.inboxItems)
        return HStack(spacing: 2) {
            ForEach(LoopInboxTab.allCases) { tab in
                let chosen = tab == model.inboxTab
                Button { model.switchTab(tab) } label: {
                    HStack(spacing: 6) {
                        Text(tab.title).font(LoopReviewStyle.font(13, chosen ? .medium : .regular))
                            .foregroundStyle(chosen ? LoopLook.ink : LoopLook.ink2)
                        Text("\(counts[tab] ?? 0)").font(LoopReviewStyle.font(12)).foregroundStyle(LoopLook.ink3).monospacedDigit()
                    }
                    .frame(maxWidth: .infinity).frame(height: 26)
                    .background {
                        if chosen {
                            RoundedRectangle(cornerRadius: 6, style: .continuous).fill(LoopLook.page)
                        }
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        }
        .padding(3)
        .background(RoundedRectangle(cornerRadius: 9, style: .continuous).fill(LoopLook.raise))
        .animation(.spring(response: 0.32, dampingFraction: 0.86), value: model.inboxTab)
    }

    // MARK: Rows

    @ViewBuilder private var rows: some View {
        if list.isEmpty {
            empty.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        } else {
            ScrollViewReader { scroller in
                ScrollView {
                    TimelineView(.periodic(from: .now, by: 60)) { context in
                        LazyVStack(spacing: 2) {
                            ForEach(list) { item in
                                LoopInboxRow(item: item, open: item.id == model.chosenItemID, picked: model.picked.contains(item.id),
                                             picking: !model.picked.isEmpty, now: context.date,
                                             click: { model.click(item.id, modifiers: $0) }, tick: { model.togglePick(item.id) })
                                    .id(item.id)
                                    .transition(.asymmetric(insertion: .opacity, removal: .opacity.combined(with: .move(edge: .leading))))
                            }
                        }
                        .padding(.horizontal, 8).padding(.top, 2).padding(.bottom, 72)
                    }
                }
                .onChange(of: model.chosenItemID) { id in
                    guard let id else { return }
                    withAnimation(.spring(response: 0.4, dampingFraction: 0.9)) { scroller.scrollTo(id) }
                }
            }
            .animation(.spring(response: 0.42, dampingFraction: 0.86), value: list.map(\.id))
        }
    }

    private var empty: some View {
        let searched = !model.inboxSearch.trimmingCharacters(in: .whitespaces).isEmpty
        let (symbol, title, words): (String, String, String) = searched
            ? ("magnifyingglass", "No reviews match", "Nothing under \(model.inboxTab.title) holds \u{201C}\(model.inboxSearch)\u{201D}.")
            : {
                switch model.inboxTab {
                case .open: return ("checkmark.circle", "Nothing to review", "Files someone edits in your folders wait here until you approve them.")
                case .snoozed: return ("clock", "Nothing snoozed", "Snooze a review (H) to put it out of sight until later.")
                case .approved: return ("checkmark.seal", "Nothing approved yet", "Reviews you approve are kept here, with Undo.")
                }
            }()
        return VStack(spacing: 8) {
            Image(systemName: symbol).font(.system(size: 22, weight: .light)).foregroundStyle(LoopLook.sky)
            Text(title).font(LoopReviewStyle.font(14, .medium)).foregroundStyle(LoopLook.ink)
            Text(words).font(LoopReviewStyle.font(12.5)).foregroundStyle(LoopLook.ink3).multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 28).padding(.top, 60)
    }

    // MARK: The note

    @ViewBuilder private var toast: some View {
        if let toast = model.toast {
            HStack(spacing: 12) {
                Text(toast.text).font(LoopReviewStyle.font(13)).foregroundStyle(LoopLook.onInk).lineLimit(1).truncationMode(.tail)
                Spacer(minLength: 4)
                if toast.undo != nil {
                    Button { model.undoToast() } label: {
                        Text("Undo").font(LoopReviewStyle.font(13, .medium)).foregroundStyle(LoopLook.onInk)
                            .padding(.horizontal, 8).frame(height: 26).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .help("Take this back (Z)")
                }
            }
            .padding(.leading, 16).padding(.trailing, 8).frame(height: 42)
            .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(LoopLook.ink))
            .shadow(color: .black.opacity(0.4), radius: 14, y: 6)
            .padding(.horizontal, 12).padding(.bottom, 12)
            .transition(.move(edge: .bottom).combined(with: .opacity))
            .task(id: toast.id) {
                try? await Task.sleep(nanoseconds: 7_000_000_000)
                withAnimation(.spring(response: 0.4, dampingFraction: 0.86)) { if model.toast?.id == toast.id { model.toast = nil } }
            }
        }
    }
}

/// An icon button in the bar over ticked reviews.
struct LoopInboxBarButton: View {
    let symbol: String
    let help: String
    let action: () -> Void

    var body: some View {
        LoopHover { hovering in
            Button(action: action) {
                Image(systemName: symbol).font(.system(size: 13, weight: .medium))
                    .foregroundStyle(hovering ? LoopLook.ink : LoopLook.ink2)
                    .frame(width: 30, height: 30)
                    .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(hovering ? LoopLook.raise : .clear))
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help(help)
        }
    }
}

/// One review in the inbox.
struct LoopInboxRow: View {
    let item: LoopInboxItem
    /// The review open beside the list.
    let open: Bool
    let picked: Bool
    /// Some review is ticked, so every row shows its checkbox.
    let picking: Bool
    let now: Date
    let click: (NSEvent.ModifierFlags) -> Void
    let tick: () -> Void
    @State private var hovering = false
    @State private var overLead = false

    /// Saved or asked for within the hour, its age in blue.
    private var fresh: Bool { item.at.map { now.timeIntervalSince($0) < 3600 } ?? false && item.tab == .open }

    var body: some View {
        HStack(alignment: .top, spacing: 11) {
            lead.padding(.top, 1)
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(LoopInboxWords.from(item)).font(LoopReviewStyle.font(13, .medium)).foregroundStyle(LoopLook.ink).lineLimit(1)
                        .layoutPriority(1)
                    Text(item.folder).font(LoopReviewStyle.font(13)).foregroundStyle(LoopLook.ink3).lineLimit(1)
                    Spacer(minLength: 6)
                    Text(LoopInboxWords.age(item.tab == .approved ? item.approvedAt ?? item.at : item.at, now: now))
                        .font(LoopReviewStyle.font(12.5, fresh ? .medium : .regular)).foregroundStyle(fresh ? LoopLook.sky : LoopLook.ink3)
                        .monospacedDigit().fixedSize()
                }
                Text(item.title).font(LoopReviewStyle.font(13)).foregroundStyle(LoopLook.ink).lineLimit(1)
                Text(item.preview).font(LoopReviewStyle.font(13)).foregroundStyle(LoopLook.ink3).lineLimit(1)
                HStack(spacing: 8) {
                    marks
                    Spacer(minLength: 4)
                    if !item.reviewers.isEmpty {
                        LoopFaceStack(faces: item.reviewers.map { LoopFace.person($0.name) }, size: 16, limit: 3, step: 0.7)
                            .help("Asked to review: \(LoopReviewWords.reviewerNames(item.reviewers))")
                    }
                }
                .padding(.top, 4)
            }
        }
        .padding(.leading, 10).padding(.trailing, 12).padding(.vertical, 10)
        .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(fill))
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous)
            .strokeBorder(open ? LoopLook.sky.opacity(0.55) : .clear, lineWidth: 1.5))
        .contentShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        .onHover { hovering = $0 }
        .onTapGesture { click(NSEvent.modifierFlags) }
        .animation(.spring(response: 0.3, dampingFraction: 0.86), value: open)
        .animation(.spring(response: 0.3, dampingFraction: 0.86), value: picked)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(open ? [.isSelected, .isButton] : .isButton)
        .accessibilityAction(named: picked ? "Untick" : "Tick", tick)
    }

    private var fill: Color {
        if picked { return LoopLook.sky.opacity(0.11) }
        if open { return LoopLook.raise }
        return hovering ? LoopLook.raise.opacity(0.55) : .clear
    }

    /// The face of who it is from, or a checkbox while reviews are ticked or the pointer is over it.
    private var lead: some View {
        Button(action: tick) {
            ZStack {
                if picking || overLead {
                    LoopInboxCheckbox(on: picked).transition(.opacity)
                } else {
                    LoopReviewAvatar(actor: item.from.first, size: 24).transition(.opacity)
                }
            }
            .frame(width: 24, height: 24)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { overLead = $0 }
        .animation(.easeOut(duration: 0.12), value: picking || overLead)
        .help(picked ? "Untick (X)" : "Tick to act on several at once (X)")
    }

    @ViewBuilder private var marks: some View {
        if let priority = item.priority {
            LoopPriorityBadge(priority: priority, size: 15).help("\(priority.title) priority")
        } else {
            Image(systemName: "square.and.pencil").font(.system(size: 11, weight: .medium)).foregroundStyle(LoopLook.ink3)
                .help("Edits made since the folder was last approved")
        }
        if let number = item.number {
            Text("#\(number)").font(LoopReviewStyle.font(11.5)).foregroundStyle(LoopLook.ink3).monospacedDigit()
        }
        if item.openThreads > 0 {
            HStack(spacing: 3) {
                Image(systemName: "bubble.left").font(.system(size: 10.5))
                Text("\(item.openThreads)").font(LoopReviewStyle.font(11.5)).monospacedDigit()
            }
            .foregroundStyle(LoopLook.ink3)
            .help(item.openThreads == 1 ? "1 open conversation" : "\(item.openThreads) open conversations")
        }
        if let snooze = item.snooze {
            LoopInboxPill(symbol: "clock", text: LoopInboxWords.until(snooze, now: now), tint: LoopLook.rope)
        } else if item.tab == .approved {
            LoopInboxPill(symbol: "checkmark", text: "Approved", tint: LoopLook.sage)
        } else if let viewed = item.viewed, viewed > 0, item.files > 0 {
            Text("\(viewed)/\(item.files) viewed").font(LoopReviewStyle.font(11.5)).foregroundStyle(LoopLook.ink3).monospacedDigit()
        }
    }
}

/// A small tinted pill on a row: a snooze's time, or Approved.
struct LoopInboxPill: View {
    let symbol: String
    let text: String
    let tint: Color

    var body: some View {
        HStack(spacing: 4) {
            Image(systemName: symbol).font(.system(size: 9.5, weight: .semibold))
            Text(text).font(LoopReviewStyle.font(11.5, .medium)).lineLimit(1)
        }
        .foregroundStyle(tint)
        .padding(.horizontal, 6).frame(height: 19)
        .background(RoundedRectangle(cornerRadius: 5, style: .continuous).fill(tint.opacity(0.14)))
    }
}

/// A row's checkbox, drawn the size of the face it stands in for.
struct LoopInboxCheckbox: View {
    let on: Bool

    var body: some View {
        RoundedRectangle(cornerRadius: 4.5, style: .continuous)
            .fill(on ? LoopLook.sky : .clear)
            .overlay(RoundedRectangle(cornerRadius: 4.5, style: .continuous).strokeBorder(on ? .clear : LoopLook.ink3, lineWidth: 1.3))
            .frame(width: 17, height: 17)
            .overlay {
                if on {
                    Image(systemName: "checkmark").font(.system(size: 9.5, weight: .bold)).foregroundStyle(LoopLook.onSky)
                        .transition(.scale(scale: 0.4).combined(with: .opacity))
                }
            }
            .animation(.spring(response: 0.3, dampingFraction: 0.7), value: on)
    }
}
