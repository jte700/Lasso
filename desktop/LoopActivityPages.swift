// Recent Changes, Links and Needs Review, each as a page with the same list
// as Sources (LoopListTable.swift): a table or cards, the row toggle, the
// time the library was read, and pull to refresh on the list. Recent Changes
// is an audit log instead (LoopChangeLog.swift), whose rows open in place to
// what changed. Choosing a link brings its file in from the right, and a
// review item opens at the place it is about.

import Cocoa
import SwiftUI

struct LoopActivityPage: View {
    enum Kind { case changes, links, review }

    @ObservedObject var store: LoopStore
    let actions: LoopActions
    let kind: Kind
    @AppStorage("LoopSourcesLayout") private var layoutName = LoopListLayout.table.rawValue
    @AppStorage("LoopSourcesCompact") private var compact = false
    @State private var laidOut = Date()
    @State private var chosen: String?
    /// The change opened in the log, showing its detail.
    @State private var expanded: String?
    /// Which changes the log lists; ones that arrive later wait behind the pill.
    @State private var feed = LoopChangeFeed()
    /// Where the list's top sits in the page's view, for the pill to float over it.
    @State private var listTop: CGFloat = 80
    // Held, not watched: the pull redraws only its own parts, at 120 frames a second while it moves.
    @State private var pull = LoopPull()

    private static let scrollSpace = "loop-activity-scroll"
    private static let topID = "loop-activity-top"
    /// How far below the page's top the new-changes pill sits once the list scrolls under it.
    private static let pillTop: CGFloat = 14

    var body: some View {
        let content = listContent
        GeometryReader { geometry in
            ZStack(alignment: .trailing) {
                ScrollViewReader { proxy in
                    ScrollView {
                        VStack(alignment: .leading, spacing: 0) {
                            LoopScrollTopProbe(pull: pull, space: Self.scrollSpace).id(Self.topID)
                            LoopListHeader(title: title, caption: content.caption,
                                            layout: kind == .changes ? .constant(.table) : layout, compact: $compact,
                                            pull: pull, read: store.loadError == nil ? store.overview.generatedAt : nil,
                                            relaid: { laidOut = Date() }, layouts: kind != .changes) {
                                if kind == .links { linkTabs }
                                if kind == .review, store.overview.effectiveDismissedReviewCount > 0 {
                                    Button("Restore \(store.overview.effectiveDismissedReviewCount.formatted()) dismissed") {
                                        store.restoreDismissedReviewItems()
                                    }
                                    .buttonStyle(LoopPillButtonStyle())
                                }
                                if kind == .changes, store.changesBy != nil { editorChip }
                            }
                            .padding(.top, -8)
                            LoopPullList(pull: pull) {
                                if kind == .changes, !shownChanges.isEmpty {
                                    LoopChangeLog(store: store, entries: shownChanges, width: geometry.size.width - 56,
                                                   compact: compact, since: laidOut, chosen: $chosen, expanded: $expanded,
                                                   menu: { menu(id: $0.id) })
                                } else {
                                    LoopList(items: content.items, columns: content.columns,
                                              layout: LoopListLayout(rawValue: layoutName) ?? .table,
                                              width: geometry.size.width - 56, compact: compact, since: laidOut,
                                              chosen: open ? chosen : nil, empty: content.empty,
                                              choose: { item, double in choose(item, double: double) },
                                              menu: { menu(id: $0.id) })
                                }
                            }
                            .background(GeometryReader { place in
                                Color.clear.preference(key: LoopListTopKey.self, value: place.frame(in: .named(Self.scrollSpace)).minY)
                            })
                            if let notice = content.notice {
                                HStack(spacing: 10) {
                                    Text(notice).font(LoopLook.font(12.5)).foregroundStyle(LoopLook.ink3)
                                    if kind == .review, store.hasMoreReviewItems {
                                        Button(store.loadingMoreReview ? "Loading\u{2026}" : "Load more") {
                                            store.loadMoreReviewItems()
                                        }
                                        .buttonStyle(LoopPillButtonStyle())
                                        .disabled(store.loadingMoreReview)
                                    }
                                }
                                .padding(.top, 12)
                            }
                        }
                        .padding(.horizontal, 28)
                        .padding(.bottom, 28)
                    }
                    .coordinateSpace(name: Self.scrollSpace)
                    .onPreferenceChange(LoopPullTopKey.self) { top in pull.atTop = top >= -0.5 }
                    .onPreferenceChange(LoopListTopKey.self) { top in
                        // Kept only while it moves the pill: every change redraws the whole page,
                        // which scrolling would otherwise do on every frame.
                        let pinned = max(Self.pillTop - 4, top.rounded())
                        if pinned != listTop { listTop = pinned }
                    }
                    .overlay(alignment: .top) { newChangesPill(proxy) }
                    .animation(LoopLook.spring, value: waitingChanges.count)
                    // A change chosen from a directory's preview in the sidebar opens in place.
                    .onAppear { focusChange(proxy) }
                    .onChange(of: store.changeFocus) { _ in focusChange(proxy) }
                }
                LoopFileDrawer(store: store, actions: actions, width: geometry.size.width)
            }
        }
        .background(LoopLook.page)
        .onChange(of: open) { isOpen in
            pull.blocked = isOpen
            // A change stays chosen in the log while its file comes and goes beside it.
            if !isOpen, kind != .changes { chosen = nil }
        }
        .onChange(of: store.linkTab) { _ in laidOut = Date() }
        // An item opened from the bell is chosen in the list too.
        .onChange(of: store.reviewFocus?.id) { id in if kind == .review, let id { chosen = id } }
        .onChange(of: store.hasLoaded) { loaded in if loaded { feed.begin(with: store.overview.history) } }
        .onAppear {
            if store.hasLoaded { feed.begin(with: store.overview.history) }
            if kind == .review, let id = store.reviewFocus?.id { chosen = id }
            pull.blocked = open
            // Pulled down, the log takes in what the read brings, as its pill would.
            pull.onRefresh = { store.reload(then: { takeInChanges() }) }
            pull.onLanded = {
                laidOut = Date()
                takeInChanges()
            }
            pull.attach()
        }
        .onDisappear { pull.detach() }
    }

    private var title: String {
        switch kind {
        case .changes: return "Recent Changes"
        case .links: return "Links"
        case .review: return "Needs Review"
        }
    }

    private var layout: Binding<LoopListLayout> {
        Binding(get: { LoopListLayout(rawValue: layoutName) ?? .table }, set: { layoutName = $0.rawValue })
    }

    /// Whether a file, a change's note or a review item is open over the page.
    private var open: Bool {
        store.source(store.selectedSourceID) != nil || store.reviewFocus != nil || store.selectionNote != nil
    }

    private var linkTabs: some View {
        LoopSegments(selection: $store.linkTab, options: LoopStore.LinkTab.allCases.map { tab in
            let count = tab == .outgoing ? store.overview.links.outgoing.count : store.overview.links.received.count
            return .init(value: tab, title: "\(tab == .outgoing ? "Shared by you" : "Received") \(count)")
        })
    }

    // MARK: What the list holds

    private struct Content {
        var items: [LoopListItem]
        var caption: String
        var columns: LoopListColumns
        var empty: (symbol: String, title: String, message: String)
        var notice: String? = nil
    }

    private var listContent: Content {
        switch kind {
        case .changes: return changes
        case .links: return store.linkTab == .outgoing ? sharedLinks : receivedLinks
        case .review: return review
        }
    }

    private func matches(_ text: String) -> Bool {
        let query = store.searchText.trimmingCharacters(in: .whitespacesAndNewlines)
        return query.isEmpty || text.localizedCaseInsensitiveContains(query)
    }

    private func place(_ directoryId: String) -> (name: String, color: Color)? {
        store.directory(directoryId).map { (name: $0.name, color: $0.color) }
    }

    private static func folder(of path: String) -> String {
        let folder = (path as NSString).deletingLastPathComponent
        return folder.isEmpty ? "Top of the directory" : folder
    }

    /// The changes the search keeps, and the editor chosen in the sidebar, newest first.
    private var changeEntries: [LoopHistoryEntry] {
        let editor = store.changesBy
        return store.overview.history.filter { entry in
            matches(entry.path ?? store.directoryName(entry.directoryId))
                && (editor == nil || LoopSidebarActivity.editorID(entry) == editor)
        }
    }

    /// Whose changes the log lists, from the sidebar's Editors, with a button to list everyone's again.
    private var editorChip: some View {
        let editor = store.activity.editor(store.changesBy)
        return Button { withAnimation(LoopLook.spring) { store.changesBy = nil } } label: {
            HStack(spacing: 7) {
                if let editor { LoopFaceView(face: LoopFace(editor), size: 16) }
                Text("By \(editor?.name ?? "one editor")").font(LoopLook.font(13, .medium)).foregroundStyle(LoopLook.ink)
                LoopLucideIcon(icon: .x, size: 12, color: LoopLook.ink3)
            }
            .padding(.leading, 8)
            .padding(.trailing, 10)
            .frame(height: 30)
            .background(Capsule().fill(LoopLook.raise))
            .overlay(Capsule().strokeBorder(LoopLook.line, lineWidth: 1))
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .help("List everyone\u{2019}s changes")
    }

    /// Opens the change the sidebar asked for: listed, chosen, opened and scrolled to.
    private func focusChange(_ proxy: ScrollViewProxy) {
        guard kind == .changes, let id = store.changeFocus else { return }
        store.changeFocus = nil
        guard store.overview.history.contains(where: { $0.id == id }) else { return }
        feed.takeIn(store.overview.history)
        chosen = id
        withAnimation(LoopLook.spring) { expanded = id }
        DispatchQueue.main.async { withAnimation(LoopLook.spring) { proxy.scrollTo(id, anchor: .top) } }
    }

    /// The ones the log lists; the rest wait behind the pill until taken in.
    private var shownChanges: [LoopHistoryEntry] { feed.shown(changeEntries) }
    private var waitingChanges: [LoopHistoryEntry] { kind == .changes ? feed.waiting(changeEntries) : [] }

    @ViewBuilder private func newChangesPill(_ proxy: ScrollViewProxy) -> some View {
        let count = waitingChanges.count
        if count > 0 {
            LoopNewChangesPill(count: count) { takeInChanges(scrolling: proxy) }
                // Over the top of the list, and at the top of the page once the list scrolls under it.
                .padding(.top, max(Self.pillTop, listTop + 4))
                .transition(.move(edge: .top).combined(with: .opacity))
        }
    }

    /// Lists the changes waiting behind the pill, newest at the top, rising into place.
    private func takeInChanges(scrolling proxy: ScrollViewProxy? = nil) {
        guard kind == .changes, !feed.waiting(store.overview.history).isEmpty else { return }
        laidOut = Date()
        withAnimation(LoopLook.spring) {
            feed.takeIn(store.overview.history)
            proxy?.scrollTo(Self.topID, anchor: .top)
        }
    }

    /// The log draws its own rows; the list is only asked for its words when there are none.
    private var changes: Content {
        let count = shownChanges.count
        let by = store.activity.editor(store.changesBy).map { " by \($0.name)" } ?? ""
        return Content(items: [], caption: "\(LoopSidebarActivity.changes(count))\(by) \u{00B7} last two weeks",
                       columns: LoopListColumns(status: "Change", detail: "What changed", when: "When"),
                       empty: ("clock", store.searchText.isEmpty ? "No Changes" : "No Matches",
                               "Edits, new files and removals from the last two weeks appear here."),
                       notice: store.overview.historyTruncated
                           ? "Only the latest changes are listed. Every file keeps its full history in Lasso." : nil)
    }

    private var sharedLinks: Content {
        let links = store.overview.links.outgoing.filter { matches($0.name ?? $0.path ?? $0.url) }
        let items = links.map { link -> LoopListItem in
            let path = link.path ?? ""
            let status: LoopListStatus
            switch link.status {
            case "active": status = link.drifted ? LoopListStatus(title: "Changed since", dot: LoopTheme.warning)
                : LoopListStatus(title: "Active", dot: LoopLook.lime)
            case "expired": status = LoopListStatus(title: "Expired", dot: LoopLook.ink3, dim: true)
            default: status = LoopListStatus(title: "Stopped", dot: LoopLook.ink3, dim: true)
            }
            let ends = link.status == "active" ? link.expiresAt.map { "Ends \(LoopFormat.ago($0))" } : nil
            return LoopListItem(
                id: link.id, fileExtension: (path as NSString).pathExtension.lowercased(),
                title: link.name ?? (path as NSString).lastPathComponent, caption: link.locator ?? Self.folder(of: path),
                kind: ["INDEXED": "Cited part", "REDACTED": "Redacted", "MARKED": "Marked up"][link.scope] ?? "Whole file",
                directory: place(link.directoryId), status: status, detail: Self.short(link.url), detailStrong: link.status == "active",
                when: ends ?? LoopFormat.ago(link.createdAt).capitalizedFirst,
                copy: { store.copy(link.url) })
        }
        let active = store.activeLinkCount
        return Content(items: items, caption: "\(active) active \u{00B7} \(links.count) shared",
                       columns: LoopListColumns(kind: "Shares", detail: "Link", when: "Ends"),
                       empty: ("link", "No Shared Links",
                               "Choose Share Link on any file, or press \u{21E7}\u{2318}\u{21A9} on a suggestion, to make one."))
    }

    private var receivedLinks: Content {
        let links = store.overview.links.received.filter { matches($0.url + $0.path) }
        let items = links.map { link in
            LoopListItem(
                id: link.id, fileExtension: (link.path as NSString).pathExtension.lowercased(),
                title: URL(string: link.url)?.host ?? link.url, caption: "In \((link.path as NSString).lastPathComponent)",
                kind: "Received", directory: place(link.directoryId),
                status: LoopListStatus(title: "Received", dot: LoopLook.sky), detail: Self.short(link.url), detailStrong: true,
                when: LoopFormat.ago(link.receivedAt).capitalizedFirst, copy: { store.copy(link.url) })
        }
        return Content(items: items, caption: "\(links.count) received",
                       columns: LoopListColumns(kind: "Kind", detail: "Link", when: "Received"),
                       empty: ("tray.and.arrow.down", "No Received Links",
                               "Share links people send you appear here when they arrive in an indexed folder, a note, or mail from a connected app."))
    }

    /// A link without its scheme, as it is read aloud.
    private static func short(_ url: String) -> String {
        url.replacingOccurrences(of: "https://", with: "").replacingOccurrences(of: "http://", with: "")
    }

    /// How a Needs Review item's kind is said, here and in the bell's list.
    static let reviewKinds: [String: String] = [
        "directory": "Directory", "changed": "Value changed", "missing": "Source missing", "unverified": "To verify",
        "drifted": "Changed since shared", "unreadable": "Not fully read",
    ]

    private var review: Content {
        let allLoaded = store.allReviewItems
        let reviewItems = allLoaded.filter { matches($0.path ?? store.directoryName($0.directoryId)) }
        let items = reviewItems.map { item -> LoopListItem in
            let directory = store.directoryName(item.directoryId)
            let documents = item.documents.map { ($0 as NSString).lastPathComponent }
            return LoopListItem(
                id: item.id, fileExtension: item.kind == "directory" ? nil : item.path.map { ($0 as NSString).pathExtension.lowercased() },
                title: item.path.map { ($0 as NSString).lastPathComponent } ?? directory, caption: item.detail,
                kind: Self.reviewKinds[item.kind] ?? "To review", directory: place(item.directoryId),
                status: LoopListStatus(title: "Needs review", dot: LoopTheme.warning),
                detail: item.valueChangeLine, detailStrong: true,
                when: documents.isEmpty ? "\u{2014}" : documents.count == 1 ? documents[0] : "\(documents[0]) and \(documents.count - 1) more")
        }
        let total = store.overview.effectiveReviewTotal
        let notice: String? = store.hasMoreReviewItems
            ? "Showing \(allLoaded.count.formatted()) of \(total.formatted()) items needing review."
            : nil
        return Content(items: items,
                       caption: total == 0 ? "Everything looks fine" : "\(total.formatted()) source\(total == 1 ? "" : "s") with a possible problem",
                       columns: LoopListColumns(kind: "Kind", detail: "Change", when: "Cited in"),
                       empty: ("checkmark.seal", "Nothing Needs Review",
                               "Changed links, missing sources and files Lasso couldn\u{2019}t fully read show up here."),
                       notice: notice)
    }

    // MARK: Choosing

    private func choose(_ item: LoopListItem, double: Bool) {
        chosen = item.id
        var targetFileId: String?
        switch kind {
        case .changes:
            // Recent Changes is a log that opens its rows in place (LoopChangeLog.swift).
            break
        case .links:
            let shared = store.overview.links.outgoing.first { $0.id == item.id }?.fileId
            let received = store.overview.links.received.first { $0.id == item.id }?.fileId
            targetFileId = shared ?? received
            store.selectedSourceID = targetFileId
        case .review:
            guard let reviewItem = store.allReviewItems.first(where: { $0.id == item.id }) else { return }
            targetFileId = reviewItem.fileId
            store.selectedSourceID = reviewItem.fileId
            store.reviewFocus = reviewItem
        }
        if double, let url = item.localURL ?? store.source(targetFileId).flatMap({ store.localURL(for: $0) }) {
            LoopEditors.primary(for: url)?.open(url)
        }
    }

    private func menu(id: String) -> AnyView {
        switch kind {
        case .links:
            if let link = store.overview.links.outgoing.first(where: { $0.id == id }) {
                return AnyView(Group {
                    Button("Copy Link") { store.copy(link.url) }
                    if link.status == "active" { Button("Stop Sharing") { store.stopSharing(link) } }
                })
            }
            if let link = store.overview.links.received.first(where: { $0.id == id }) {
                return AnyView(Group {
                    Button("Copy Link") { store.copy(link.url) }
                    if let url = URL(string: link.url) { Button("Open Link") { NSWorkspace.shared.open(url) } }
                })
            }
            return AnyView(EmptyView())
        case .changes:
            let fileId = store.overview.history.first { $0.id == id }?.fileId
            guard let source = store.source(fileId) else { return AnyView(EmptyView()) }
            return AnyView(LoopSourceMenu(store: store, source: source))
        case .review:
            guard let reviewItem = store.overview.review.first(where: { $0.id == id }) else { return AnyView(EmptyView()) }
            return AnyView(Group {
                if let source = store.source(reviewItem.fileId) {
                    LoopSourceMenu(store: store, source: source)
                    Divider()
                }
                Button("Dismiss") { store.dismissReviewItems([reviewItem.id]) }
            })
        }
    }
}

/// Where a page's list starts within its scroll view.
private struct LoopListTopKey: PreferenceKey {
    static var defaultValue: CGFloat = 80
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = nextValue() }
}
