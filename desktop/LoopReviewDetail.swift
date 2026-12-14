// The open review beside the inbox, laid out as the inbox clip lays out an
// open conversation. Its bar: the arrows to the review above and below, then
// who was asked to review it (or Ask for Review on a folder's edits), Snooze
// and Approve. Below, its title and one line of facts (number, folder,
// priority, conversations, how much is viewed), then who it is from as a
// message: their name, what they did and when, and their note. Then the
// banners after approving or reverting, then one card for the files: a strip
// of tabs with the open file's change, Revert and Viewed, and the file drawn
// for its kind with its conversations. The comment box sits at the foot.

import SwiftUI

struct LoopReviewDetail: View {
    @ObservedObject var store: LoopStore
    @ObservedObject var model: LoopReviewModel
    let item: LoopInboxItem
    /// The review read for this row; nil until it arrives.
    let review: LoopReview?
    let list: [LoopInboxItem]
    @State private var confirming = false
    @State private var listing = false

    private let inset = LoopReviewStyle.inset

    var body: some View {
        VStack(spacing: 0) {
            toolbar.padding(.horizontal, 12).frame(height: LoopReviewPage.barHeight).zIndex(1)
            ScrollViewReader { scroller in
                ScrollView {
                    VStack(alignment: .leading, spacing: 0) {
                        heading.padding(.horizontal, inset).padding(.top, 4)
                        message.padding(.horizontal, inset).padding(.top, 20)
                        if let approval = review?.approval {
                            banner(approval).padding(.horizontal, 12).padding(.top, 16)
                                .transition(.move(edge: .top).combined(with: .opacity))
                        }
                        if let last = model.reverted {
                            revertBanner(last).padding(.horizontal, 12).padding(.top, 16)
                                .transition(.move(edge: .top).combined(with: .opacity))
                        }
                        files { id in
                            withAnimation(.spring(response: 0.35, dampingFraction: 0.88)) { scroller.scrollTo(id, anchor: .center) }
                        }
                        .padding(.horizontal, 12).padding(.top, 20)
                    }
                    .padding(.bottom, 16)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            .id(item.id)
            replyBox
        }
        .animation(.spring(response: 0.5, dampingFraction: 0.86), value: review?.approval)
        .animation(.spring(response: 0.5, dampingFraction: 0.86), value: model.reverted)
        .onChange(of: model.approveAsked) { _ in confirming = true }
    }

    // MARK: Bar

    private var toolbar: some View {
        let index = list.firstIndex { $0.id == item.id }
        let first = index == 0, last = index.map { $0 == list.count - 1 } ?? true
        return HStack(spacing: 8) {
            HStack(spacing: 2) {
                LoopInboxBarButton(symbol: "chevron.up", help: "Previous review (\u{2191})") { model.stepReview(by: -1, extending: false) }
                    .disabled(first).opacity(first ? 0.35 : 1)
                LoopInboxBarButton(symbol: "chevron.down", help: "Next review (\u{2193})") { model.stepReview(by: 1, extending: false) }
                    .disabled(last).opacity(last ? 0.35 : 1)
            }
            Spacer(minLength: 8)
            asked
            if item.state == "open" { LoopSnoozeButton(model: model, item: item) }
            LoopApproveButton(approved: item.state == "approved" || review?.approval != nil, working: model.approving,
                               enabled: review.map { !model.tabs($0).isEmpty } ?? false, compact: true) {
                if let review, review.unviewed > 0 { confirming = true } else { model.approve() }
            }
            .popover(isPresented: $confirming, arrowEdge: .bottom) { approveQuestion }
        }
    }

    /// Who was asked to review it, or for a folder's own edits, Ask for Review.
    @ViewBuilder private var asked: some View {
        if item.kind == .request {
            if !item.reviewers.isEmpty {
                HStack(spacing: 7) {
                    LoopFaceStack(faces: item.reviewers.map { LoopFace.person($0.name) }, size: 18, limit: 3, step: 0.7, counted: false)
                    Text(item.reviewers.count == 1 ? item.reviewers[0].name : "\(item.reviewers[0].name) +\(item.reviewers.count - 1)")
                        .font(LoopReviewStyle.font(13)).foregroundStyle(LoopLook.ink2).lineLimit(1)
                }
                .loopReviewOutline(padding: 8)
                .help("Asked to review: \(LoopReviewWords.reviewerNames(item.reviewers))")
            }
        } else if item.state == "open" {
            LoopHover { hovering in
                Button { model.startReview(folder: item.directoryId) } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "person.badge.plus").font(.system(size: 11.5, weight: .medium))
                        Text("Ask for Review").font(LoopReviewStyle.font(13))
                    }
                    .foregroundStyle(hovering ? LoopLook.ink : LoopLook.ink2)
                    .loopReviewOutline(lit: hovering)
                }
                .buttonStyle(.plain)
                .help("Ask people to review these changes")
            }
        }
    }

    /// Asked when Approve is chosen with files not looked at: look at the next one, or approve anyway.
    private var approveQuestion: some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(LoopReviewWords.notViewed(review?.unviewed ?? 0)).font(LoopReviewStyle.font(13.5, .semibold)).foregroundStyle(LoopLook.ink)
            Text("Approving covers them too.").font(LoopReviewStyle.font(13)).foregroundStyle(LoopLook.ink2)
            HStack(spacing: 6) {
                Spacer(minLength: 0)
                LoopReviewQuietButton(title: "Show next file", compact: true) { confirming = false; model.openNextUnviewed() }
                LoopReviewFilledButton(title: "Approve anyway", compact: true) { confirming = false; model.approve() }
                    .keyboardShortcut(.defaultAction)
            }
            .padding(.top, 8)
        }
        .padding(14)
        .frame(width: 300, alignment: .leading)
    }

    // MARK: Heading

    private var heading: some View {
        VStack(alignment: .leading, spacing: 7) {
            Text(item.kind == .request ? item.title : item.folder)
                .font(LoopReviewStyle.font(17, .medium)).foregroundStyle(LoopLook.ink)
                .fixedSize(horizontal: false, vertical: true)
            facts
        }
    }

    /// One line of facts under the title, as the clip's "#4818 · Live chat · High · Overdue 6m".
    private var facts: some View {
        HStack(spacing: 12) {
            if let number = item.number { Text("#\(number)").monospacedDigit() }
            if item.kind == .request {
                HStack(spacing: 6) {
                    Circle().fill(store.directory(item.directoryId)?.color ?? LoopLook.ink3).frame(width: 7, height: 7)
                    Text(item.folder).lineLimit(1)
                }
            } else {
                Label("Edits since last approved", systemImage: "square.and.pencil").labelStyle(LoopInboxMetaLabel())
            }
            if let priority = item.priority {
                HStack(spacing: 5) {
                    LoopPriorityBadge(priority: priority, size: 13)
                    Text(priority.title)
                }
            }
            if let review, review.saves > 0, review.requestId == nil {
                Text(LoopReviewWords.saves(review.saves))
            }
            if item.openThreads > 0 {
                Label(item.openThreads == 1 ? "1 open" : "\(item.openThreads) open", systemImage: "bubble.left")
                    .labelStyle(LoopInboxMetaLabel())
                    .help(item.openThreads == 1 ? "1 open conversation" : "\(item.openThreads) open conversations")
            }
            if let snooze = item.snooze {
                LoopInboxPill(symbol: "clock", text: LoopInboxWords.until(snooze), tint: LoopLook.rope)
            } else if item.tab == .approved || review?.approval != nil {
                LoopInboxPill(symbol: "checkmark", text: "Approved", tint: LoopLook.sage)
            }
            if let review, !review.viewable.isEmpty { LoopReviewProgress(review: review, barWidth: 44) }
        }
        .font(LoopReviewStyle.font(12.5)).foregroundStyle(LoopLook.ink3)
        .lineLimit(1)
    }

    /// Everyone a review is from, named in full: the list's rows shorten it.
    private var fromNames: String {
        guard let first = item.from.first else { return "Someone" }
        return item.kind == .request ? first.shownName : LoopReviewWords.names(item.from)
    }

    /// Who it is from, as the clip draws a message: the face, the name and what they did with when, then
    /// what they wrote.
    private var message: some View {
        let action = review.flatMap { LoopReviewWords.action($0) }
        let note = review?.note.flatMap { $0.isEmpty ? nil : $0 }
        return HStack(alignment: .top, spacing: 12) {
            faces.padding(.top, 1)
            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    (Text(fromNames).font(LoopReviewStyle.font(13, .medium)).foregroundColor(LoopLook.ink)
                        + Text(" " + (action ?? (item.kind == .request ? "asked for this review" : "edited")))
                            .font(LoopReviewStyle.font(13)).foregroundColor(LoopLook.ink3))
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 8)
                    Text(LoopReviewWords.ago(item.at)).font(LoopReviewStyle.font(12.5)).foregroundStyle(LoopLook.ink3).fixedSize()
                }
                if action == nil, let review {
                    Text(LoopReviewWords.headline(review)).font(LoopReviewStyle.font(13)).foregroundStyle(LoopLook.ink2)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if let note {
                    Text(note).font(LoopReviewStyle.font(13)).foregroundStyle(LoopLook.ink).textSelection(.enabled)
                        .lineSpacing(3)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }

    @ViewBuilder private var faces: some View {
        if item.kind == .request || item.from.count < 2 {
            LoopReviewAvatar(actor: item.from.first, size: 24)
        } else {
            ZStack(alignment: .topLeading) {
                ForEach(Array(item.from.prefix(2).enumerated()), id: \.offset) { index, person in
                    LoopReviewAvatar(actor: person, size: 18)
                        .overlay(Circle().strokeBorder(LoopLook.panel, lineWidth: 2))
                        .offset(x: CGFloat(index) * 7, y: CGFloat(index) * 7)
                }
            }
            .frame(width: 25, height: 25, alignment: .topLeading)
        }
    }

    private func banner(_ approval: LoopReview.Approval) -> some View {
        let words = LoopReviewWords.approved(approval)
        return LoopReviewBanner(symbol: "checkmark.circle", undo: { model.undo() }) {
            Text(words.lead).foregroundColor(LoopLook.ink).font(LoopReviewStyle.font(13, .medium))
                + Text(words.rest.isEmpty ? "" : " \(words.rest)").foregroundColor(LoopLook.ink3).font(LoopReviewStyle.font(13))
        }
    }

    private func revertBanner(_ last: LoopReviewRevert) -> some View {
        LoopReviewBanner(symbol: "arrow.uturn.backward.circle", undo: { model.undoRevert() }) {
            Text(LoopReviewWords.reverted(last.name)).font(LoopReviewStyle.font(13, .medium)).foregroundColor(LoopLook.ink)
        }
    }

    // MARK: Files

    /// The file open in the card, when there is one.
    private var chosen: LoopReview.File? {
        guard let review else { return nil }
        return model.tabs(review).first { $0.path == model.chosenFile }
    }

    /// The files card. A part chosen on a PDF, document or drawing asks to have its strip scrolled into view.
    @ViewBuilder private func files(scrollTo: @escaping (String) -> Void) -> some View {
        if let review {
            let tabs = model.tabs(review)
            if tabs.isEmpty {
                Text(review.state == "approved" ? "Everything here has been looked at and approved." : "Nothing here waits for review.")
                    .font(LoopReviewStyle.font(13)).foregroundStyle(LoopLook.ink3)
                    .padding(.horizontal, inset - 12).padding(.vertical, 8)
            } else {
                let shape = RoundedRectangle(cornerRadius: 10, style: .continuous)
                VStack(spacing: 0) {
                    HStack(spacing: 10) {
                        fileTabs(tabs, review)
                        if let chosen {
                            LoopReviewFileActions(model: model, file: chosen, view: model.files[chosen.path],
                                                  canRevert: chosen.change == "edited" && review.approval == nil)
                                .id(chosen.path)
                        }
                    }
                    .padding(.leading, 6).padding(.trailing, 12).frame(height: 42)
                    LoopReviewStyle.edge.frame(height: 1)
                    if let chosen {
                        LoopReviewFileArea(store: store, model: model, directoryId: review.directoryId, file: chosen,
                                           view: model.files[chosen.path], scrollTo: scrollTo)
                            .id(chosen.path)
                    }
                }
                .background(shape.fill(LoopLook.page.opacity(0.28)))
                .overlay(shape.strokeBorder(LoopReviewStyle.edge, lineWidth: 1))
                .clipShape(shape)
            }
        } else {
            Text("Reading the review\u{2026}").font(LoopReviewStyle.font(13)).foregroundStyle(LoopLook.ink3)
                .padding(.horizontal, inset - 12)
        }
    }

    private func fileTabs(_ files: [LoopReview.File], _ review: LoopReview) -> some View {
        HStack(spacing: 6) {
            ScrollViewReader { scroller in
                ScrollView(.horizontal, showsIndicators: false) {
                    LazyHStack(spacing: 2) {
                        ForEach(files) { file in
                            LoopReviewTab(file: file, chosen: file.path == model.chosenFile) {
                                withAnimation(.spring(response: 0.35, dampingFraction: 0.86)) { model.chosenFile = file.path }
                            }
                            .id(file.path)
                        }
                    }
                }
                .onAppear { if let path = model.chosenFile { scroller.scrollTo(path, anchor: .center) } }
                .onChange(of: model.chosenFile) { path in
                    guard let path else { return }
                    withAnimation(.spring(response: 0.4, dampingFraction: 0.9)) { scroller.scrollTo(path, anchor: .center) }
                }
            }
            if files.count > Self.tabsBeforeList || review.moreFiles > 0 { allFiles(files, review) }
        }
    }

    /// Past this many tabs, a list of every file, grouped by what is left to do with each, sits beside them.
    private static let tabsBeforeList = 3

    private func allFiles(_ files: [LoopReview.File], _ review: LoopReview) -> some View {
        LoopHover { hovering in
            Button { listing.toggle() } label: {
                HStack(spacing: 5) {
                    Image(systemName: "list.bullet").font(.system(size: 10.5, weight: .medium))
                    Text("\(files.count + review.moreFiles) files").font(LoopReviewStyle.font(12.5)).monospacedDigit()
                }
                .foregroundStyle(hovering || listing ? LoopLook.ink : LoopLook.ink2)
                .padding(.horizontal, 9).frame(height: 26)
                .background(RoundedRectangle(cornerRadius: 7, style: .continuous).fill(hovering || listing ? LoopLook.raise : .clear))
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .fixedSize()
            .help("Every file in this review, by what is left to do with it")
            .popover(isPresented: $listing, arrowEdge: .bottom) {
                LoopReviewFileList(model: model, review: review, files: files) { listing = false }
                    .frame(width: 320)
            }
        }
    }

    // MARK: Comment box

    @ViewBuilder private var replyBox: some View {
        if review != nil, let chosen {
            LoopReviewReplyBox(model: model, file: chosen, writable: model.files[chosen.path]?.writable ?? true)
                .id(chosen.path)
                .padding(.horizontal, 12).padding(.bottom, 12).padding(.top, 4)
        }
    }
}

/// A note across the open review after approving or reverting, with Undo.
struct LoopReviewBanner<Words: View>: View {
    let symbol: String
    let undo: () -> Void
    @ViewBuilder let words: () -> Words

    var body: some View {
        HStack(spacing: 9) {
            Image(systemName: symbol).font(.system(size: 13, weight: .medium)).foregroundStyle(LoopLook.sky)
            words().lineLimit(1)
            Spacer(minLength: 8)
            LoopReviewQuietButton(title: "Undo", compact: true, action: undo)
        }
        .padding(.leading, 12).padding(.trailing, 5).frame(height: 38)
        .background(RoundedRectangle(cornerRadius: 9, style: .continuous).fill(LoopLook.sky.opacity(0.09)))
    }
}

/// A line of the open review's facts: an icon and its words, close together.
struct LoopInboxMetaLabel: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 5) {
            configuration.icon.font(.system(size: 10.5, weight: .medium))
            configuration.title
        }
    }
}
