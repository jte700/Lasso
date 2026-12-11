// The Loop's Review Changes page, after an inbox cleared from the keyboard:
// the reviews down the left (LoopReviewInboxList), the folders' own reviews of
// their edits and those asked for by name, and beside them the open review
// (LoopReviewDetail): its files, each drawn for its kind with the comments and
// suggested changes people pinned to it. Snooze puts a review out of sight
// until later; Approve closes it and opens the next, with Undo in a note.

import SwiftUI

struct LoopReviewPage: View {
    @ObservedObject var store: LoopStore
    @ObservedObject var model: LoopReviewModel
    @State private var keys = LoopReviewKeys()

    /// The list's width, and the height of the bars over the list and the open review, which line up.
    static let listWidth: CGFloat = 320
    static let barHeight: CGFloat = 50

    var body: some View {
        let list = model.inboxList
        HStack(spacing: 0) {
            LoopReviewInboxList(store: store, model: model, list: list)
                .frame(width: Self.listWidth)
            LoopLook.line.frame(width: 1)
            detail(list)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .overlay(alignment: .bottom) { problem }
        }
        .onAppear { model.serverURL = store.serverURL; model.refresh(); keys.attach(model) }
        .onDisappear { keys.detach(); model.snoozeMenu = nil }
        .onChange(of: store.overview.history.first?.id) { _ in model.refresh() }
        .onChange(of: model.chosenItemID) { _ in
            if model.snoozeMenu?.fromSelection == false { model.closeSnoozeMenu() }
        }
        .onChange(of: model.inboxSearch) { _ in
            // A search that leaves the open review out opens the first review it finds.
            let found = model.inboxList
            if !found.isEmpty, !found.contains(where: { $0.id == model.chosenItemID }) { model.open(found.first?.id) }
        }
        .overlay {
            if let draft = model.draft {
                LoopNewReviewOverlay(store: store, model: model, draft: draft).transition(.opacity)
            }
        }
        .animation(.spring(response: 0.42, dampingFraction: 0.86), value: model.draft)
    }

    @ViewBuilder private func detail(_ list: [LoopInboxItem]) -> some View {
        if let item = list.first(where: { $0.id == model.chosenItemID }) {
            // The review read for another row stays out until this one's arrives.
            let review = model.review.flatMap { $0.directoryId == item.directoryId && $0.requestId == item.requestId ? $0 : nil }
            LoopReviewDetail(store: store, model: model, item: item, review: review, list: list)
        } else {
            empty(list)
        }
    }

    private func empty(_ list: [LoopInboxItem]) -> some View {
        VStack(spacing: 10) {
            Image(systemName: list.isEmpty && model.inboxTab == .open ? "checkmark.circle" : "tray")
                .font(.system(size: 28, weight: .light)).foregroundStyle(LoopLook.sky)
            if list.isEmpty && model.inboxTab == .open && model.inboxSearch.isEmpty {
                Text("Nothing to review").font(LoopReviewStyle.font(15, .medium)).foregroundStyle(LoopLook.ink)
                Text("Files someone edits in your folders wait here until you approve them. To ask someone to look at files, choose New Review.")
                    .font(LoopReviewStyle.font(13)).foregroundStyle(LoopLook.ink2).multilineTextAlignment(.center)
                    .frame(maxWidth: 420)
                LoopReviewFilledButton(title: "New Review", systemImage: "plus", compact: true) { model.startReview(folder: model.chosenFolder) }
                    .padding(.top, 8)
            } else {
                Text(list.isEmpty ? "Nothing here" : "Choose a review").font(LoopReviewStyle.font(15, .medium)).foregroundStyle(LoopLook.ink)
                Text(list.isEmpty ? "Reviews show here once there are some." : "Its files open here, with the comments on them. \u{2191} and \u{2193} move between reviews.")
                    .font(LoopReviewStyle.font(13)).foregroundStyle(LoopLook.ink2).multilineTextAlignment(.center)
                    .frame(maxWidth: 420)
            }
        }
        .padding(28)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    @ViewBuilder private var problem: some View {
        if let message = model.problem {
            HStack(spacing: 10) {
                Image(systemName: "exclamationmark.circle").foregroundStyle(LoopLook.terracottaSoft)
                Text(message).font(LoopReviewStyle.font(13)).foregroundStyle(LoopLook.ink).lineLimit(3)
                Button { withAnimation(LoopLook.spring) { model.problem = nil } } label: {
                    Image(systemName: "xmark").font(.system(size: 10.5, weight: .semibold)).foregroundStyle(LoopLook.ink3)
                }
                .buttonStyle(.plain)
            }
            .padding(.horizontal, 16).frame(minHeight: 44)
            .background(Capsule().fill(LoopLook.lift))
            .overlay(Capsule().strokeBorder(LoopLook.line, lineWidth: 1))
            .padding(.bottom, 24)
            .transition(.move(edge: .bottom).combined(with: .opacity))
            .task(id: message) {
                try? await Task.sleep(nanoseconds: 6_000_000_000)
                withAnimation(LoopLook.spring) { if model.problem == message { model.problem = nil } }
            }
        }
    }
}

/// How many reviews wait under Open, beside the page's name at the top of the window.
struct LoopReviewOpenCount: View {
    @ObservedObject var model: LoopReviewModel

    var body: some View {
        let open = LoopInbox.counts(model.inboxItems)[.open] ?? 0
        if open > 0 {
            Text("\(open.formatted()) open").foregroundStyle(LoopTheme.tertiaryInk).monospacedDigit()
        }
    }
}

/// Approve: spins while it is sent, then reads "Approved". On the open review's bar it is the clip's light
/// primary button with a tick.
struct LoopApproveButton: View {
    let approved: Bool
    let working: Bool
    var enabled = true
    /// The size for the bar over the open review, with a tick before "Approve".
    var compact = false
    let action: () -> Void

    private var fill: Color { compact ? LoopReviewStyle.primary : LoopLook.sky }
    private var ink: Color { compact ? LoopReviewStyle.onPrimary : LoopLook.onSky }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: compact ? LoopReviewStyle.radius : 20, style: .continuous)
        Button(action: action) {
            ZStack {
                if working {
                    TimelineView(.animation) { context in
                        Circle().trim(from: 0, to: 0.72)
                            .stroke(ink, style: StrokeStyle(lineWidth: 2, lineCap: .round))
                            .frame(width: 14, height: 14)
                            .rotationEffect(.degrees(context.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 0.8) / 0.8 * 360))
                    }
                    .transition(.scale(scale: 0.5).combined(with: .opacity))
                } else if approved {
                    Label("Approved", systemImage: "checkmark").transition(.opacity.combined(with: .scale(scale: 0.9)))
                } else if compact {
                    Label("Approve", systemImage: "checkmark").transition(.opacity)
                } else {
                    Text("Approve").transition(.opacity)
                }
            }
            .font(compact ? LoopReviewStyle.font(13, .medium) : LoopLook.font(14.5, .medium))
            .foregroundStyle(approved && !working ? (compact ? LoopLook.ink2 : LoopLook.sky) : ink)
            .frame(minWidth: compact ? 64 : 70)
            .padding(.horizontal, compact ? 12 : 20).frame(height: compact ? LoopReviewStyle.control : 40)
            .background(shape.fill(approved && !working ? (compact ? Color.clear : LoopLook.sky.opacity(0.16)) : fill.opacity(enabled ? 1 : 0.3)))
            .overlay(shape.strokeBorder(compact && approved && !working ? LoopReviewStyle.edge : .clear, lineWidth: 1))
            .contentShape(shape)
        }
        .buttonStyle(.plain)
        .disabled(working || approved || !enabled)
        .animation(.spring(response: 0.42, dampingFraction: 0.8), value: approved)
        .animation(.spring(response: 0.3, dampingFraction: 0.8), value: working)
        .help(approved ? "Approved. A new save starts the next review." : "Approve everything changed here since it was last approved (E)")
    }
}

/// A file's tab in the strip over the open file: whether it is viewed, its name, who else edited it, its comments.
struct LoopReviewTab: View {
    let file: LoopReview.File
    let chosen: Bool
    let action: () -> Void

    /// Who else edited the file: your own edits need no face on every tab.
    private var others: [LoopReviewActor] { file.editors.filter { !$0.isMe } }

    var body: some View {
        LoopHover { hovering in
            Button(action: action) {
                HStack(spacing: 6) {
                    ZStack {
                        if file.viewed {
                            Image(systemName: "checkmark").font(.system(size: 10, weight: .semibold)).foregroundStyle(LoopLook.sky)
                                .transition(.scale(scale: 0.4).combined(with: .opacity))
                        } else {
                            Image(systemName: Self.symbol(file.kind)).font(.system(size: 10.5)).foregroundStyle(LoopLook.ink3)
                                .transition(.opacity)
                        }
                    }
                    .frame(width: 13)
                    Text(file.name).font(LoopReviewStyle.font(13, chosen ? .medium : .regular))
                        .foregroundStyle(chosen ? LoopLook.ink : LoopLook.ink2).lineLimit(1)
                    if !others.isEmpty {
                        HStack(spacing: -4) {
                            ForEach(others.prefix(2), id: \.id) { editor in
                                LoopReviewAvatar(actor: editor, size: 13).overlay(Circle().strokeBorder(LoopLook.panel, lineWidth: 1.5))
                            }
                        }
                    }
                    if file.comments > 0 {
                        HStack(spacing: 3) {
                            Image(systemName: "bubble.left").font(.system(size: 9.5))
                            Text("\(file.comments)").font(LoopReviewStyle.font(11.5)).monospacedDigit()
                        }
                        .foregroundStyle(LoopLook.ink3)
                        .transition(.scale(scale: 0.6).combined(with: .opacity))
                    }
                }
                .padding(.horizontal, 9).frame(height: 28)
                .background(RoundedRectangle(cornerRadius: 7, style: .continuous)
                    .fill(chosen ? LoopLook.raise : hovering ? LoopLook.raise.opacity(0.5) : .clear))
                .contentShape(Rectangle())
                .animation(.spring(response: 0.35, dampingFraction: 0.75), value: file.viewed)
                .animation(.spring(response: 0.35, dampingFraction: 0.75), value: file.comments)
            }
            .buttonStyle(.plain)
            .help([file.path, LoopReviewWords.editedBy(file.editors)].compactMap { $0 }.joined(separator: "\n"))
        }
    }

    static func symbol(_ kind: String) -> String {
        switch kind {
        case "sheet": return "tablecells"
        case "lines": return "doc.text"
        case "values": return "doc.richtext"
        default: return "doc"
        }
    }
}

/// The open file's change and what can be done with it, at the end of the strip of tabs: "Edited · 4 cells",
/// Revert, Viewed.
struct LoopReviewFileActions: View {
    @ObservedObject var model: LoopReviewModel
    let file: LoopReview.File
    let view: LoopReviewFileView?
    /// An edited file in a review not yet approved can be written back as it read before.
    var canRevert = false
    @State private var askingRevert = false

    var body: some View {
        HStack(spacing: 10) {
            HStack(spacing: 6) {
                Text(LoopReviewWords.change(file.change)).foregroundStyle(LoopLook.ink2)
                counts
            }
            .font(LoopReviewStyle.font(12.5)).lineLimit(1)
            .help(file.previousPath.map { "Was \($0)" } ?? file.path)
            if canRevert { revertButton }
            if file.change != "removed" {
                LoopHover { hovering in
                    Button { model.setViewed(file, !file.viewed) } label: {
                        HStack(spacing: 6) {
                            LoopReviewCheckbox(on: file.viewed)
                            Text("Viewed").font(LoopReviewStyle.font(12.5)).foregroundStyle(hovering ? LoopLook.ink : LoopLook.ink2)
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .help(file.viewed ? "Mark not viewed (V)" : "Mark viewed and open the next file (V)")
                }
            }
        }
        .fixedSize()
    }

    private var revertButton: some View {
        LoopHover { hovering in
            Button { askingRevert = true } label: {
                HStack(spacing: 5) {
                    Image(systemName: "arrow.uturn.backward").font(.system(size: 10.5, weight: .medium))
                    Text("Revert").font(LoopReviewStyle.font(12.5))
                }
                .foregroundStyle(hovering ? LoopLook.ink : LoopLook.ink2)
                .padding(.horizontal, 8).frame(height: 26)
                .background(RoundedRectangle(cornerRadius: 7, style: .continuous).fill(hovering ? LoopLook.raise : .clear))
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(model.reverting)
            .help("Write this file back as it read before these edits")
            .popover(isPresented: $askingRevert, arrowEdge: .bottom) { revertQuestion }
        }
    }

    private var revertQuestion: some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(LoopReviewWords.revertQuestion(file.name)).font(LoopReviewStyle.font(13.5, .semibold)).foregroundStyle(LoopLook.ink)
                .fixedSize(horizontal: false, vertical: true)
            Text("The edits since the folder was last approved are taken out. You can undo this.")
                .font(LoopReviewStyle.font(13)).foregroundStyle(LoopLook.ink2).fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 6) {
                Spacer(minLength: 0)
                LoopReviewQuietButton(title: "Cancel", compact: true) { askingRevert = false }
                LoopReviewFilledButton(title: "Revert", compact: true) { askingRevert = false; model.revert(file) }
                    .keyboardShortcut(.defaultAction)
            }
            .padding(.top, 8)
        }
        .padding(14)
        .frame(width: 300, alignment: .leading)
    }

    @ViewBuilder private var counts: some View {
        if file.change == "unchanged" || file.change == "review" {
            EmptyView()
        } else if let lines = view?.lines {
            HStack(spacing: 5) {
                Text("+\(lines.added.formatted())").foregroundStyle(LoopLook.lime)
                Text("\u{2212}\(lines.removed.formatted())").foregroundStyle(LoopLook.terracottaSoft)
            }
            .monospacedDigit()
        } else if let grid = view?.sheet {
            Text("\u{00B7} " + LoopReviewWords.sheetCounts(grid.counts)).foregroundStyle(LoopLook.ink3)
        } else if let values = view?.values, view?.valueCount ?? 0 > 0 {
            Text(values.count == 1 ? "\u{00B7} 1 passage or value" : "\u{00B7} \((view?.valueCount ?? values.count).formatted()) passages and values")
                .foregroundStyle(LoopLook.ink3)
        }
    }
}

/// The open file's changes and conversations, drawn for its kind, inside the files card.
struct LoopReviewFileArea: View {
    @ObservedObject var store: LoopStore
    @ObservedObject var model: LoopReviewModel
    let directoryId: String
    let file: LoopReview.File
    let view: LoopReviewFileView?
    var scrollTo: ((String) -> Void)? = nil
    @State private var composing: LoopReviewPlace?

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let view {
                content(view)
            } else {
                Text("Reading the changes\u{2026}").font(LoopReviewStyle.font(13)).foregroundStyle(LoopLook.ink3)
                    .padding(LoopReviewStyle.inset).frame(maxWidth: .infinity, minHeight: 100, alignment: .topLeading)
            }
        }
        .animation(.spring(response: 0.42, dampingFraction: 0.88), value: view.map { "\($0.path)|\($0.contentHash ?? "")" })
    }

    @ViewBuilder private func content(_ view: LoopReviewFileView) -> some View {
        let loose = view.threads.filter { $0.position == nil }
        VStack(spacing: 0) {
            if !loose.isEmpty {
                LoopReviewPinned(model: model, store: store, file: view, threads: loose, place: nil, composing: $composing, send: send)
            }
            switch view.kind {
            case "values" where LoopReviewCanvas.shows(view):
                if let source = LoopReviewWholeFile.source(for: view, directoryId: directoryId, store: store) {
                    LoopReviewCanvas(model: model, store: store, file: view, source: source, composing: $composing,
                                     onRevealStrip: { scrollTo?("canvas-strip") }, send: send)
                }
                if view.path.lowercased().hasSuffix(".pptx"), view.spots?.isEmpty == false {
                    LoopReviewPartsBody(model: model, store: store, file: view, source: nil, composing: $composing, send: send)
                }
                if let values = view.values, !values.isEmpty {
                    LoopReviewChangedFold(count: view.valueCount) {
                        LoopReviewValuesBody(model: model, store: store, file: view, values: values, composing: $composing, send: send)
                    }
                }
            case "values" where view.spots?.isEmpty == false:
                LoopReviewPartsBody(model: model, store: store, file: view,
                                    source: LoopReviewWholeFile.source(for: view, directoryId: directoryId, store: store),
                                    composing: $composing, send: send)
                if let values = view.values, !values.isEmpty {
                    LoopReviewChangedFold(count: view.valueCount) {
                        LoopReviewValuesBody(model: model, store: store, file: view, values: values, composing: $composing, send: send)
                    }
                }
            case "lines" where view.lines != nil:
                LoopReviewLinesBody(model: model, store: store, file: view, lines: view.lines!, composing: $composing, send: send)
            case "sheet" where view.sheet != nil:
                LoopReviewSheetBody(model: model, store: store, file: view, grid: view.sheet!, composing: $composing, send: send)
            case "values" where view.values?.isEmpty == false:
                LoopReviewValuesBody(model: model, store: store, file: view, values: view.values!, composing: $composing, send: send)
            default:
                if let source = LoopReviewWholeFile.source(for: view, directoryId: directoryId, store: store) {
                    LoopReviewWholeFile(store: store, source: source, caption: nothingShown(view))
                } else {
                    Text(nothingShown(view)).font(LoopReviewStyle.font(13)).foregroundStyle(LoopLook.ink2)
                        .padding(.horizontal, LoopReviewStyle.inset).padding(.vertical, 16).frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            // The AI writer at work on the file as a whole, asked from the comment box.
            LoopReviewPinned(model: model, store: store, file: view, threads: [], place: filePlace(view), composing: $composing, send: send)
            if !view.writable && view.kind != "file" {
                Text("Lasso doesn\u{2019}t write this kind of file. A suggestion here is made in its own app.")
                    .font(LoopReviewStyle.font(12)).foregroundStyle(LoopLook.ink3)
                    .padding(.horizontal, LoopReviewStyle.inset).frame(maxWidth: .infinity, minHeight: 34, alignment: .leading)
                    .overlay(alignment: .top) { LoopReviewStyle.edge.frame(height: 1) }
            }
        }
    }

    private func filePlace(_ view: LoopReviewFileView) -> LoopReviewPlace {
        LoopReviewPlace(path: view.path, anchor: ["kind": "file"], label: nil, current: nil)
    }

    private func nothingShown(_ view: LoopReviewFileView) -> String {
        switch view.change {
        case "unchanged": return "No one has edited this file. Comment on it below to ask for a change."
        case "removed": return "Removed from the folder. Lasso keeps its last version."
        case "renamed", "moved": return "Only its name or place changed."
        default:
            return view.kind == "file" ? "Lasso doesn\u{2019}t read inside this kind of file, so there is nothing to show line by line."
                : "Nothing Lasso reads in this file changed."
        }
    }

    private func send(_ place: LoopReviewPlace, _ text: String, _ suggestion: String?) {
        withAnimation(.spring(response: 0.4, dampingFraction: 0.88)) { composing = nil }
        if LoopReviewWords.isPrompt(text) {
            model.ask(path: file.path, anchor: place.anchor, prompt: text) { _ in }
            return
        }
        var suggested: [String: Any]?
        if let after = suggestion {
            // Words highlighted in a passage, line or value are changed in it, so the suggestion is the whole of it as it would read.
            if let whole = place.whole, let piece = place.current {
                guard let changed = LoopReviewHighlight.replacing(piece, in: whole, with: after) else {
                    withAnimation(LoopLook.spring) {
                        model.problem = "Lasso couldn\u{2019}t find the highlighted words in that passage. Highlight words inside one passage and try again."
                    }
                    return
                }
                suggested = ["before": whole, "after": changed]
            } else {
                suggested = ["before": place.current ?? NSNull(), "after": after]
            }
        }
        model.comment(path: file.path, anchor: place.anchor, body: text, suggestion: suggested) { _ in }
    }
}
