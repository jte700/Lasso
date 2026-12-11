// The Loop's sidebar: Orca's structure drawn in the manner of Up.computer's
// sidebar, on Liquid Glass with the desktop showing through. At the top,
// Search and Sources; then the Activity pages (Recent Changes, Review Changes,
// Needs Review, Links, Network), each a line icon and the page's name; then the
// directories in sections that fold away (Pinned, Active, Directories,
// Connected apps), each a row with a chevron, a colour tag, a status word,
// its name and age, the chosen one in Orca's outlined card with its newest
// change; each opens into its folders and files as a tree, and under every
// file a review holds sits that review's button in the review's colour
// (LoopReviewPeek.swift, with the card that grows out beside the sidebar);
// and at the foot the person's Lasso account (LoopAccountRow.swift) over a row
// of icons. The pieces are in LoopSidebarWorkspaces.swift
// and LoopSidebarCues.swift, the rows in LoopTreeRow.swift.

import Cocoa
import SwiftUI

/// What the sidebar chooses: a library page or directory, a folder to open, or a file.
enum LoopSidebarItem: Hashable {
    case section(LoopStore.Section)
    case folder(String)
    case file(String)
}

/// A directory in the sidebar and what its outline shows.
private struct LoopBranch {
    let directory: LoopDirectory
    let tree: LoopTree
    let open: Bool
    let rows: [LoopTree.Row]

    var files: [String] {
        rows.compactMap { row in
            if case .file(let source, _) = row { return source.id }
            return nil
        }
    }
}

struct LoopSidebar: View {
    @ObservedObject var store: LoopStore
    /// Read for which files each waiting review holds.
    @ObservedObject var reviews: LoopReviewModel
    let actions: LoopActions
    var search: FocusState<Bool>.Binding
    /// The row the pointer is on, for the pill that glides between rows. Held,
    /// not watched: only the pill follows it, so a hover does not work out the
    /// whole sidebar again.
    @State private var hover = LoopTreeHover()
    @Namespace private var treeSpace
    /// Which sections are unfolded.
    /// Kept under its first key, from when the section was called Agents.
    @AppStorage("LoopAgentsOpen") private var activityOpen = true
    @AppStorage("LoopPinnedOpen") private var pinnedOpen = true
    @AppStorage("LoopActiveOpen") private var activeOpen = true
    @AppStorage("LoopDirectoriesOpen") private var directoriesOpen = true
    @AppStorage("LoopAppsOpen") private var appsOpen = true
    /// When a folder last opened or closed, so the rows it shows drop into place.
    @State private var turned = Date.distantPast
    /// Inline filter for workspaces with many directories.
    @State private var directoryFilter = ""

    private func matchesFilter(_ directory: LoopDirectory) -> Bool {
        let query = directoryFilter.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !query.isEmpty else { return true }
        return directory.name.localizedCaseInsensitiveContains(query)
            || directory.rootPath.localizedCaseInsensitiveContains(query)
    }

    var body: some View {
        let activity = store.activity
        let groups = groups(activity)
        let marks = LoopReviewMarks(folders: reviews.folders, requests: reviews.requests)
        let shownFiles = Set(groups.shown.flatMap(\.files))
        // A file open in the outline is the one thing chosen; the directory it is in turns quiet.
        let fileShown = store.selectedSourceID.map(shownFiles.contains) ?? false
        let place = Place(activity: activity, marks: marks, fileShown: fileShown)
        VStack(spacing: 0) {
            // The window's buttons sit in this strip; the sidebar button is at the start of the page's title.
            LoopWindowDragArea().frame(height: LoopTheme.titlebarHeight)
            LoopCardList(selection: selection(fileShown: fileShown), order: { order(groups) }, pinnedHeaders: false, spacing: 0,
                         sideways: { sideways($0, from: selection(fileShown: fileShown).wrappedValue) }) {
                searchRow
                view(.sources, "Sources", icon: .layers) {
                    LoopSidebarCount(value: store.overview.sources.count)
                }
                LoopSidebarSectionHeading(title: "Activity", open: $activityOpen) { EmptyView() }
                if activityOpen {
                    ForEach(LoopSidebarPage.all) { page in
                        view(page.section, page.title, icon: page.icon) { pageWork(page, activity: activity) }
                            .help(page.summary)
                    }
                }
                section("Pinned", open: $pinnedOpen, groups.pinned, place: place)
                section("Active", open: $activeOpen, groups.active, place: place)
                section("Directories", open: $directoriesOpen, groups.rest, place: place, always: true) {
                    LoopOrderMenu(title: "Sort Directories By", order: $store.directoryOrder)
                    Button(action: actions.addDirectories) {
                        LoopLucideIcon(icon: .plus, size: 13, color: LoopTreeStyle.toolInk)
                    }
                    .buttonStyle(LoopSidebarToolStyle())
                    .help("Add a directory")
                    .accessibilityLabel("Add Directory")
                } lead: {
                    if store.orderedDirectories.count > 10 { directoryFilterBar }
                }
                if directoriesOpen && store.folders.isEmpty && store.hasLoaded {
                    Text("No work directories yet.").font(LoopTreeStyle.font(13))
                        .foregroundStyle(LoopTreeStyle.dimInk)
                        .padding(.leading, LoopTreeStyle.margin + LoopTreeStyle.lead).padding(.vertical, 6)
                } else if directoriesOpen && !directoryFilter.isEmpty && groups.shown.isEmpty {
                    Text("No matching directories.").font(LoopTreeStyle.font(13))
                        .foregroundStyle(LoopTreeStyle.dimInk)
                        .padding(.leading, LoopTreeStyle.margin + LoopTreeStyle.lead).padding(.vertical, 6)
                }
                section("Connected apps", open: $appsOpen, groups.apps, place: place)
                // Room for the last row to scroll clear of the foot.
                Color.clear.frame(height: 24)
            }
            .overlay(alignment: .bottom) {
                // The list fades into the foot, as Up's does.
                LinearGradient(colors: [.clear, Color.black.opacity(0.22)], startPoint: .top, endPoint: .bottom)
                    .frame(height: 28)
                    .allowsHitTesting(false)
            }
            LoopAccountRow(account: store.account)
                .padding(.top, 6)
            footer
        }
        .background { LoopSidebarGlass().ignoresSafeArea() }
        // The column's edge against the page.
        .overlay(alignment: .trailing) { LoopTreeStyle.hairline.frame(width: 1) }
        .environment(\.loopTree, LoopTreeContext(hover: hover, space: treeSpace))
        .environment(\.loopIconStroke, LoopTreeStyle.iconStroke)
    }

    private var directoryFilterBar: some View {
        HStack(spacing: 6) {
            LoopLucideIcon(icon: .search, size: 12, color: LoopTreeStyle.restInk)
            TextField("", text: $directoryFilter, prompt: Text("Filter \(store.orderedDirectories.count) directories\u{2026}")
                .foregroundColor(LoopTreeStyle.restInk))
                .textFieldStyle(.plain)
                .font(LoopLook.font(12.5))
                .foregroundStyle(LoopTheme.ink)
            if !directoryFilter.isEmpty {
                Button { directoryFilter = "" } label: {
                    Image(systemName: "xmark.circle.fill").foregroundStyle(LoopTheme.tertiaryInk)
                }.buttonStyle(.plain)
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 5)
        .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(Color.white.opacity(0.05)))
        .padding(.horizontal, 12)
        .padding(.bottom, 6)
    }
    // MARK: Top

    private var showsSources: Bool {
        switch store.section ?? .sources {
        case .sources, .directory: return true
        default: return false
        }
    }

    /// Search, as Up's: a row like the others. On the sources pages it goes to
    /// the page's own field; elsewhere the row is the field.
    @ViewBuilder private var searchRow: some View {
        if showsSources {
            LoopTreeRow(id: "search", title: "Search", chevron: false, click: { _ in store.searchRequest += 1 }) { lit in
                LoopLucideIcon(icon: .search, size: 17, color: lit ? LoopTreeStyle.ink : LoopTreeStyle.iconInk)
            } trailing: {
                EmptyView()
            }
            .help("Search the sources (\u{2318}F)")
        } else {
            HStack(spacing: LoopTreeStyle.gap) {
                LoopLucideIcon(icon: .search, size: 17, color: LoopTreeStyle.iconInk)
                    .frame(width: LoopTreeStyle.slot, height: LoopTreeStyle.slot)
                TextField("", text: $store.searchText, prompt: Text("Search").foregroundColor(LoopTreeStyle.restInk))
                    .textFieldStyle(.plain)
                    .font(LoopTreeStyle.font(14))
                    .foregroundStyle(LoopTreeStyle.ink)
                    .focused(search)
                    .onExitCommand { store.searchText = ""; search.wrappedValue = false }
                if !store.searchText.isEmpty {
                    Button { store.searchText = "" } label: {
                        Image(systemName: "xmark.circle.fill").foregroundStyle(LoopTreeStyle.dimInk)
                    }
                    .buttonStyle(.plain)
                    .help("Clear the search")
                }
            }
            .padding(.horizontal, LoopTreeStyle.lead)
            .frame(height: LoopTreeStyle.rowHeight)
            .background(RoundedRectangle(cornerRadius: 9, style: .continuous)
                .fill(search.wrappedValue ? LoopTreeStyle.fill : .clear))
            .padding(.horizontal, LoopTreeStyle.margin)
        }
    }

    /// A library page's row: its icon, its name and what it holds.
    private func view<Trailing: View>(_ section: LoopStore.Section, _ title: String, icon: LoopLucide,
                                      @ViewBuilder trailing: () -> Trailing) -> some View {
        LoopTreeRow(id: LoopSidebarItem.section(section), title: title, chevron: false, chosen: store.section == section,
                    click: { _ in choose(section) }) { lit in
            LoopLucideIcon(icon: icon, size: 17, color: lit ? LoopTreeStyle.ink : LoopTreeStyle.iconInk)
        } trailing: {
            trailing()
        }
    }

    /// Shows a page or directory.
    private func choose(_ section: LoopStore.Section) {
        if section == .changes { store.changesBy = nil }
        store.section = section
        store.selectedSourceID = nil
    }

    // MARK: Activity

    /// How an Activity page stands, in a few characters.
    @ViewBuilder
    private func pageWork(_ page: LoopSidebarPage, activity: LoopSidebarActivity) -> some View {
        switch page.section {
        case .changes:
            LoopSidebarAge(date: activity.newest)
                .help("\(LoopSidebarActivity.changes(activity.changeCount)) in the last two weeks"
                      + (activity.newest.map { ", the latest \(LoopFormat.ago($0))" } ?? ""))
        case .reviews:
            LoopReviewCue(model: store.reviews)
        case .review:
            LoopDotCount(value: store.reviewCount, color: LoopTreeStyle.busy)
                .help(store.reviewCount == 1 ? "1 item needs review" : "\(store.reviewCount) items need review")
        case .links:
            LoopLinkCue(links: activity.allLinks, received: store.overview.links.received.count)
        default:
            EmptyView()
        }
    }

    /// Recent Changes with one change open, from a directory's line.
    private func showChange(_ entry: LoopHistoryEntry) {
        store.changesBy = nil
        store.section = .changes
        store.changeFocus = entry.id
    }

    // MARK: Directories

    /// What every directory's row and outline read: the library's activity,
    /// which files the waiting reviews hold, and whether a file in the outline is chosen.
    private struct Place {
        let activity: LoopSidebarActivity
        let marks: LoopReviewMarks
        let fileShown: Bool
    }

    /// The directories as the sidebar groups them, each group in the chosen order.
    private struct Groups {
        var pinned: [LoopBranch] = []
        /// Changed in the last hour, as Orca's In progress.
        var active: [LoopBranch] = []
        var rest: [LoopBranch] = []
        var apps: [LoopBranch] = []
        /// Every directory whose section is open, top to bottom.
        var shown: [LoopBranch] = []
    }

    private func groups(_ activity: LoopSidebarActivity) -> Groups {
        var groups = Groups()
        let now = Date()
        for directory in store.orderedDirectories where matchesFilter(directory) {
            let branch = branch(directory)
            if directory.isApp {
                groups.apps.append(branch)
            } else if store.isPinned(directory.id) {
                groups.pinned.append(branch)
            } else if let at = lastChange(directory, activity), now.timeIntervalSince(at) < 3600 {
                groups.active.append(branch)
            } else {
                groups.rest.append(branch)
            }
        }
        groups.shown = (pinnedOpen ? groups.pinned : []) + (activeOpen ? groups.active : [])
            + (directoriesOpen ? groups.rest : []) + (appsOpen ? groups.apps : [])
        return groups
    }

    private func branch(_ directory: LoopDirectory) -> LoopBranch {
        let hasFiles = directory.listedCount > 0 || !store.rawSources(in: directory.id).isEmpty
        let open = hasFiles && store.isOpen(LoopTree.key(directory: directory.id))
        // Only build the full nested file tree when a directory is actually expanded.
        guard open else {
            return LoopBranch(directory: directory, tree: LoopTree(root: LoopTree.Folder(path: "", name: "", folders: [], files: [])),
                              open: false, rows: [])
        }
        let tree = store.tree(in: directory.id)
        let rows = tree.rows { store.isOpen(LoopTree.key(directory: directory.id, folder: $0)) }
        return LoopBranch(directory: directory, tree: tree, open: !tree.isEmpty, rows: rows)
    }

    private func lastChange(_ directory: LoopDirectory, _ activity: LoopSidebarActivity) -> Date? {
        activity.latest[directory.id]?.at ?? directory.lastEditedAt
    }

    /// A section of directories under its folding heading; nothing when it is
    /// empty, unless it is the directories' own section. What `lead` draws sits
    /// between the heading and the rows while the section is open.
    @ViewBuilder
    private func section<Trailing: View, Lead: View>(_ title: String, open: Binding<Bool>, _ branches: [LoopBranch],
                                                     place: Place, always: Bool = false,
                                                     @ViewBuilder trailing: () -> Trailing = { EmptyView() },
                                                     @ViewBuilder lead: () -> Lead = { EmptyView() }) -> some View {
        if always || !branches.isEmpty {
            LoopSidebarSectionHeading(title: title, open: open) { HStack(spacing: 2) { trailing() } }
            if open.wrappedValue {
                lead()
                ForEach(branches, id: \.directory.id) { branch in
                    outline(branch, place: place, showsWork: title == "Active")
                }
            }
        }
    }

    /// A directory's row and, while it is open, its folders and files, with
    /// each waiting review's button under every file it holds.
    @ViewBuilder
    private func outline(_ branch: LoopBranch, place: Place, showsWork: Bool) -> some View {
        row(branch, place: place, showsWork: showsWork)
        ForEach(Array(branch.rows.enumerated()), id: \.element.id) { index, row in
            outlineRow(row, in: branch.directory, position: index, place: place)
        }
    }

    /// A directory's row: its chevron, tag, status word, name, notes and age.
    /// Chosen, it sits in Orca's outlined card; closed and chosen or changing,
    /// it shows its newest change. A first click shows it and opens it; another closes it.
    private func row(_ branch: LoopBranch, place: Place, showsWork: Bool) -> some View {
        let directory = branch.directory
        let key = LoopTree.key(directory: directory.id)
        let chosen = store.section == .directory(directory.id)
        let live = LoopSidebarActivity.isLive(place.activity.latest[directory.id]?.at)
        let marks = place.marks.marks(in: directory.id)
        // A closed directory's tree is not built, so whether it has files comes from its counts.
        let hasChildren = directory.listedCount > 0 || !store.rawSources(in: directory.id).isEmpty
        let canTurn = store.canToggleFolders && hasChildren
        return LoopDirectoryRow(id: LoopSidebarItem.section(.directory(directory.id)), title: directory.name,
                                status: LoopStatusWord.of(directory, live: live, reviewing: !marks.isEmpty),
                                chosen: chosen && !place.fileShown, open: hasChildren ? branch.open : nil,
                                turn: canTurn ? { toggle(key) } : nil,
                                click: { double in
                                    if double {
                                        NSWorkspace.shared.open(URL(fileURLWithPath: directory.rootPath))
                                    } else if chosen && !place.fileShown {
                                        if canTurn { toggle(key) }
                                    } else {
                                        choose(.directory(directory.id))
                                        if !branch.open && canTurn { toggle(key) }
                                    }
                                }) {
            if directory.isApp {
                LassoSymbol(name: directory.sidebarSymbol, size: 13).foregroundStyle(LoopTreeStyle.iconInk)
            } else {
                LoopMonogramTag(text: LoopMonogram.letters(directory.name), color: directory.color)
            }
        } trailing: {
            directoryNotes(directory, activity: place.activity, marks: branch.open ? [] : marks)
        } below: {
            if !branch.open, chosen || (showsWork && live), let entry = place.activity.preview(for: directory.id) {
                LoopDirectoryPreview(entry: entry, directory: directory, live: live) { showChange(entry) }
                    .padding(.bottom, chosen ? 6 : 4)
            }
        }
        .help(Self.directoryHelp(directory))
        .contextMenu { LoopDirectoryMenu(store: store, directory: directory) }
    }

    /// A folder or file under an open directory. A folder opens or closes on
    /// a click and, closed, shows the colours of the reviews inside it; a file
    /// opens beside the list, and under it sits the button of each review that holds it.
    @ViewBuilder
    private func outlineRow(_ row: LoopTree.Row, in directory: LoopDirectory, position: Int, place: Place) -> some View {
        switch row {
        case .folder(let path, let name, let depth):
            let key = LoopTree.key(directory: directory.id, folder: path)
            let open = store.isOpen(key)
            LoopTreeRow(id: LoopSidebarItem.folder(key), title: name, depth: depth + 1, open: open,
                        entered: turned, position: position, click: { _ in toggle(key) },
                        turn: store.canToggleFolders ? { toggle(key) } : nil) { lit in
                LoopTreeFolderIcon(open: open, tint: lit ? LoopTreeStyle.ink : LoopTreeStyle.iconInk)
            } trailing: {
                if !open { LoopReviewDots(marks: place.marks.marks(within: path, in: directory.id)) }
            }
            .help(path)
        case .file(let source, let depth):
            LoopTreeRow(id: LoopSidebarItem.file(source.id), title: source.name, depth: depth + 1,
                        chosen: store.selectedSourceID == source.id, entered: turned, position: position,
                        click: { double in
                            if double { edit(source) } else { store.showFromOutline(source.id) }
                        }) { _ in
                LoopFileIcon(url: nil, fileExtension: source.fileExtension, size: 16)
            } trailing: {
                LoopFileCue(source: source, activity: place.activity)
            }
            .help(source.path)
            .contextMenu { LoopSourceMenu(store: store, source: source) }
            .onDrag { store.localURL(for: source).flatMap { NSItemProvider(contentsOf: $0) } ?? NSItemProvider() }
            // Each button's own identity: one review sits under several files, and a lazy list draws only one of two alike.
            ForEach(place.marks.marks(for: source.path, in: directory.id)) { mark in
                reviewChip(mark, depth: depth + 1, entered: turned, position: position)
                    .id("review:\(source.id):\(mark.id)")
            }
        }
    }

    /// A review's button under a file it holds: in line with the file's icon,
    /// with the tree's lines running on past it.
    private func reviewChip(_ mark: LoopReviewMark, depth: Int, entered: Date, position: Int) -> some View {
        LoopReviewChip(model: reviews, mark: mark, peek: store.peek) { openReview(mark) }
            .padding(.leading, LoopTreeStyle.lead + CGFloat(depth) * LoopTreeStyle.indent + LoopTreeStyle.slot + LoopTreeStyle.gap)
            .padding(.trailing, LoopTreeStyle.lead)
            .padding(.top, 1)
            .padding(.bottom, 5)
            .background(alignment: .leading) { LoopTreeGuides(depth: depth, entered: entered) }
            .modifier(LoopTreeEnter(entered: entered, position: position))
            .padding(.horizontal, LoopTreeStyle.margin)
    }

    /// Opens a review: the folder's own, or one asked for by name.
    private func openReview(_ mark: LoopReviewMark) {
        store.peek.close()
        store.section = .reviews
        if let request = mark.requestId { store.reviews.choose(request: request) } else { store.reviews.choose(folder: mark.directoryId) }
    }

    /// "Documents · ~/Documents/Thesis · 12 files".
    private static func directoryHelp(_ directory: LoopDirectory) -> String {
        let files = directory.listedCount == 1 ? "1 file" : "\(directory.listedCount.formatted()) files"
        let place = directory.isApp ? directory.placeText : (directory.rootPath as NSString).abbreviatingWithTildeInPath
        return "\(LoopDirectoryPlace.name(directory)) \u{00B7} \(place) \u{00B7} \(files)"
    }

    /// At the end of a directory's row: an amber mark for a problem or for
    /// what needs review, a link for what it shares, while it is closed the
    /// colours of the reviews waiting inside it, and its age.
    private func directoryNotes(_ directory: LoopDirectory, activity: LoopSidebarActivity, marks: [LoopReviewMark]) -> some View {
        HStack(spacing: 7) {
            if let issue = directory.issue {
                LoopLucideIcon(icon: .triangleAlert, size: 13, color: LoopTreeStyle.busy).help(issue)
            }
            if let waiting = activity.waiting[directory.id], waiting > 0 {
                LoopDotCount(value: waiting, color: LoopTreeStyle.busy)
                    .help(waiting == 1 ? "1 item needs review" : "\(waiting) items need review")
            }
            if let links = activity.links[directory.id], links.live > 0 {
                LoopLucideIcon(icon: .link, size: 13, color: links.drifted > 0 ? LoopTreeStyle.busy : LoopTreeStyle.dimInk)
                    .help(LoopLinkCue.words(links, received: 0))
            }
            LoopReviewDots(marks: marks)
            LoopSidebarAge(date: lastChange(directory, activity))
        }
    }

    // MARK: Keys

    /// Clicking or moving to a page or directory shows it; a file opens
    /// beside the list; a folder opens or closes.
    private func selection(fileShown: Bool) -> Binding<LoopSidebarItem?> {
        Binding(get: {
            if fileShown, let id = store.selectedSourceID { return .file(id) }
            return store.section.map(LoopSidebarItem.section)
        }, set: { item in
            switch item {
            case .section(let section)?: choose(section)
            case .file(let id)?: store.showFromOutline(id)
            case .folder(let key)?: toggle(key)
            case nil: break
            }
        })
    }

    /// The rows ↑ and ↓ move through: Sources, the Activity pages while they show,
    /// and the directories shown with the files open under them. Folders are
    /// opened and closed, not chosen.
    private func order(_ groups: Groups) -> [LoopSidebarItem] {
        [LoopSidebarItem.section(.sources)]
            + (activityOpen ? LoopSidebarPage.all.map { LoopSidebarItem.section($0.section) } : [])
            + groups.shown.flatMap { branch in
                [LoopSidebarItem.section(.directory(branch.directory.id))] + branch.files.map(LoopSidebarItem.file)
            }
    }

    /// → opens the chosen directory and ← closes it, as in Finder's list; ←
    /// on a file closes the folder it is in.
    private func sideways(_ direction: MoveCommandDirection, from item: LoopSidebarItem?) {
        guard store.canToggleFolders else { return }
        switch item {
        case .section(.directory(let id))?:
            let key = LoopTree.key(directory: id)
            if (direction == .right) != store.openFolders.contains(key) { toggle(key) }
        case .file(let id)? where direction == .left:
            store.closeFolder(around: id)
        default:
            break
        }
    }

    /// Opens or closes a folder: the rows below slide to make room, and those it shows drop in.
    private func toggle(_ key: String) {
        guard store.canToggleFolders else { return }
        turned = Date()
        store.peek.close()
        withAnimation(LoopTreeStyle.layout) { store.toggleFolder(key) }
    }

    private func edit(_ source: LoopSource) {
        guard let url = store.localURL(for: source) else { return }
        LoopEditors.primary(for: url)?.open(url)
    }

    // MARK: Foot

    /// At the foot, as Up's: four icons, each in its own quarter: Settings,
    /// adding a directory, reading the library again (amber while it cannot),
    /// and what is waiting on the person.
    private var footer: some View {
        HStack(spacing: 0) {
            foot {
                Button(action: actions.openSettings) {
                    LoopLucideIcon(icon: .settings, size: 17, color: LoopTreeStyle.toolInk)
                }
                .buttonStyle(LoopFootButtonStyle())
                .help("Open Lasso\u{2019}s Settings")
                .accessibilityLabel("Settings")
            }
            foot {
                Button(action: actions.addDirectories) {
                    LoopLucideIcon(icon: .folderPlus, size: 17, color: LoopTreeStyle.toolInk)
                }
                .buttonStyle(LoopFootButtonStyle())
                .help("Add a directory")
                .accessibilityLabel("Add Directory")
            }
            foot {
                Button { store.reload() } label: {
                    LoopLucideIcon(icon: .refreshCw, size: 16, color: store.loadError == nil ? LoopTreeStyle.toolInk : LoopTreeStyle.busy)
                }
                .buttonStyle(LoopFootButtonStyle())
                .help(status)
                .accessibilityLabel("Refresh")
                .accessibilityValue(status)
            }
            foot { LoopSidebarBell(store: store, reviews: store.reviews) }
        }
        .padding(.horizontal, LoopTreeStyle.margin)
        .frame(height: 46)
    }

    private func foot<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        content().frame(maxWidth: .infinity)
    }

    /// Whether the window is showing the library as it is now, said on the refresh button.
    private var status: String {
        if store.loadError != nil {
            return store.hasLoaded ? "Couldn\u{2019}t refresh: showing the last copy. Click to try again." : "Waiting for Lasso\u{2019}s library"
        }
        return store.hasLoaded ? "Up to date. Click to read the library again." : "Reading your library\u{2026}"
    }
}

/// A count behind a coloured dot, as Orca's "● 7".
struct LoopDotCount: View {
    let value: Int
    let color: Color

    var body: some View {
        if value > 0 {
            HStack(spacing: 4) {
                Circle().fill(color).frame(width: 6, height: 6)
                Text(value.formatted()).font(LoopTreeStyle.font(13)).monospacedDigit()
                    .foregroundStyle(LoopTreeStyle.dimInk)
            }
            .fixedSize()
        }
    }
}

/// The thin line between the views and the directories.
struct LoopSidebarRule: View {
    var body: some View {
        LoopTreeStyle.hairline.frame(height: 1)
            .padding(.vertical, 6)
    }
}

/// A count at the end of a sidebar row, in plain figures.
struct LoopSidebarCount: View {
    let value: Int
    var tint: Color? = nil

    var body: some View {
        if value > 0 {
            Text(value.formatted())
                .font(LoopTreeStyle.font(13)).monospacedDigit()
                .foregroundStyle(tint ?? LoopTreeStyle.dimInk)
        }
    }
}

/// Last Edited, Recently Used, Oldest or Newest, from a small menu behind an icon.
struct LoopOrderMenu: View {
    let title: String
    @Binding var order: LoopOrder

    var body: some View {
        Menu {
            Picker(title, selection: $order) {
                ForEach(LoopOrder.allCases) { Text($0.title).tag($0) }
            }
            .pickerStyle(.inline)
        } label: {
            LoopLucideIcon(icon: .slidersHorizontal, size: 13, color: LoopTreeStyle.toolInk)
                .environment(\.loopIconStroke, LoopTreeStyle.toolStroke)
                .frame(width: 22, height: 22)
                .contentShape(Rectangle())
        }
        .modifier(LoopPlainMenuStyle())
        .menuIndicator(.hidden)
        .fixedSize()
        .help("\(title) \(order.title)")
        .accessibilityLabel(title)
    }
}

/// A directory's right-click menu in the sidebar: pin it to the top, give it
/// a colour, which the menu bar panel and its sources share, or find it.
struct LoopDirectoryMenu: View {
    @ObservedObject var store: LoopStore
    let directory: LoopDirectory

    var body: some View {
        Button(store.isPinned(directory.id) ? "Unpin" : "Pin to Top") { store.togglePin(directory.id) }
        Menu("Colour") {
            Picker("Colour", selection: color) {
                ForEach(DirectoryToggleColor.choices(including: color.wrappedValue, DirectoryColorPreferences.lastCustom()),
                        id: \.self) { option in
                    Label { Text(option.title) } icon: { Image(nsImage: option.swatch()) }.tag(option)
                }
            }
            .pickerStyle(.inline)
            .labelsHidden()
        }
        if !directory.isApp && !directory.offline {
            Divider()
            Button("Show in Finder") {
                NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: directory.rootPath)])
            }
        }
    }

    private var color: Binding<DirectoryToggleColor> {
        Binding(get: { DirectoryColorPreferences.color(for: directory.id) ?? DirectoryColorPreferences.defaultColor() },
                set: { store.setColor($0, for: directory.id) })
    }
}
