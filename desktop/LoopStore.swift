// The Loop's state: the library as the server last described it, what is
// selected, and how directories and files are ordered. It reads the server
// while the window is open and changes nothing in any file.

import Cocoa
import Combine

/// The indexed object a share link for a whole file pins.
struct LoopShareTarget: Equatable {
    let projectId: String
    let objectId: String
    let versionId: String?
    let label: String
    let path: String
    /// Lines that look like a key, password or token, for the share card to warn of.
    var keyLines: [ShareKeyLine] = []
}

final class LoopStore: ObservableObject {
    enum Section: Hashable {
        case changes, sources, links, review, network
        /// Review Changes: a folder's changes since it was last approved.
        case reviews
        case directory(String)

        /// How the window remembers where it was left.
        var saved: String {
            switch self {
            case .changes: return "changes"
            case .sources: return "sources"
            case .links: return "links"
            case .review: return "review"
            case .network: return "network"
            case .reviews: return "reviews"
            case .directory(let id): return "directory:" + id
            }
        }

        init?(saved: String?) {
            switch saved {
            case "changes": self = .changes
            case "sources": self = .sources
            case "links": self = .links
            case "review": self = .review
            case "network": self = .network
            case "reviews": self = .reviews
            case let value? where value.hasPrefix("directory:") && value.count > 10:
                self = .directory(String(value.dropFirst(10)))
            default: return nil
            }
        }
    }

    enum LinkTab: String, CaseIterable, Identifiable {
        case outgoing, received
        var id: String { rawValue }
        var title: String { self == .outgoing ? "Shared by You" : "Received" }
    }

    /// How far the window is through its opening: the tour (the first time),
    /// the dots and Begin, the directories, the card leaving, then the
    /// library itself.
    enum Stage { case tour, welcome, directories, leaving, home }
    @Published var stage = Stage.home
    /// Which of the tour's steps is showing (LoopTourStep).
    @Published var tourStep = 0
    /// The file being shared from its Share button, while the share dialog is open.
    @Published var sharing: LoopSource?
    /// Counts asks to open the sources page's search, from ⌘F or the sidebar.
    @Published var searchRequest = 0
    /// Additional Needs Review items loaded past the initial overview cap.
    @Published var extraReviewItems: [LoopReviewItem] = []
    @Published var loadingMoreReview = false

    /// Whether the window is still in its opening, with the library waiting behind.
    var isOpening: Bool { stage == .tour || stage == .welcome || stage == .directories }

    @Published private(set) var overview = LoopOverview.empty {
        didSet {
            sourcesByID = Dictionary(overview.sources.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
            sourcesByDirectory = Dictionary(grouping: overview.sources, by: \.directoryId)
            directoriesByID = Dictionary(overview.directories.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
            rebuildDirectoryCaches()
            rebuildNotifications()
            flaggedFiles = Set(overview.review.compactMap(\.fileId))
            orderCache.removeAll()
            rowCache = (0, [:])
            summaryCache.removeAll()
            termsCache.removeAll()
            localURLs.removeAll()
            clearLists()
            activity = LoopSidebarActivity(overview)
        }
    }
    /// The views shown before this one, and those gone back from, for the sidebar's arrows.
    @Published private(set) var backward: [Section] = []
    @Published private(set) var forward: [Section] = []
    private var travelling = false
    var canGoBack: Bool { !backward.isEmpty }
    var canGoForward: Bool { !forward.isEmpty }

    /// Shows the view shown before this one, as a browser's back.
    func goBack() {
        guard let previous = backward.popLast() else { return }
        if let section { forward.append(section) }
        travel(to: previous)
    }

    /// Shows again the view gone back from.
    func goForward() {
        guard let next = forward.popLast() else { return }
        if let section { backward.append(section) }
        travel(to: next)
    }

    private func travel(to section: Section) {
        travelling = true
        // A directory removed since is passed over for the sources.
        if case .directory(let id) = section, directory(id) == nil { self.section = .sources } else { self.section = section }
        travelling = false
    }

    /// Which review's card is out beside the sidebar.
    let peek = LoopReviewPeek()
    /// The lasso shell in the terminal pane, started when the pane first shows.
    let terminal = LoopTerminalSession()
    /// What the sidebar tells at a glance, worked out once per read of the library.
    private(set) var activity = LoopSidebarActivity.empty
    /// Whether each file is on this Mac, asked of the disk once per read of
    /// the library rather than for every row on every redraw.
    private var localURLs: [String: URL?] = [:]
    /// The terms the search offers on each sources page, made once per library read.
    private var termsCache: [String: LoopChipSearch.Terms] = [:]
    private var sourcesByID: [String: LoopSource] = [:]
    private var sourcesByDirectory: [String: [LoopSource]] = [:]
    private var directoriesByID: [String: LoopDirectory] = [:]
    private(set) var folders: [LoopDirectory] = []
    private(set) var apps: [LoopDirectory] = []
    /// Folders, then connected apps, each in the chosen directory order.
    private(set) var orderedDirectories: [LoopDirectory] = []
    /// Memoized notification list rebuilt only when review items or reviews change.
    @Published private(set) var notifications: [LoopNotification] = []
    private var notificationObservers: Set<AnyCancellable> = []
    private var lastReviewsRefresh = Date.distantPast
    /// Each directory's files as listed: filtered, searched and sorted once per
    /// change, not on every redraw, which a large library would feel.
    private var listCache: [String: [LoopSource]] = [:]
    /// Every file, and each directory's, in the file order: sorted once per
    /// library read, so a search key only narrows what is already in order.
    private var orderCache: [String: [LoopSource]] = [:]
    /// Each directory's outline in the sidebar, kept the same way.
    private var treeCache: [String: LoopTree] = [:]
    /// Each list's rows and the counts above it, made again when the list
    /// changes or a minute passes, since rows say how long ago a file was edited.
    private var itemCache: [String: (minute: Int, items: [LoopListItem])] = [:]
    /// Each file's row, kept across searches: narrowing a list picks from rows
    /// already made. Cleared with the library, a colour change or the minute.
    private var rowCache: (minute: Int, rows: [String: LoopListItem]) = (0, [:])
    private var summaryCache: [String: (minute: Int, summary: LoopLibrarySummary)] = [:]
    /// Files a Needs Review item is about, worked out once per library read.
    private(set) var flaggedFiles: Set<String> = []
    @Published private(set) var hasLoaded = false
    @Published private(set) var loadError: String?
    @Published var section: Section? = .sources {
        didSet {
            defaults.set(section?.saved, forKey: Self.sectionKey)
            // A new view starts with nothing chosen, as Mail does on another mailbox.
            if section != oldValue { selectedSourceID = nil; selectionNote = nil; reviewFocus = nil }
            // Each view shown goes on the way back, unless the arrows themselves moved.
            if section != oldValue, !travelling, let oldValue {
                backward.append(oldValue)
                if backward.count > 50 { backward.removeFirst() }
                forward.removeAll()
            }
            // Recent Changes, left, lists everyone's changes when it is next shown.
            if section != .changes { changesBy = nil }
        }
    }
    @Published var selectedSourceID: String? {
        didSet {
            if let id = selectedSourceID, id != oldValue { recordVisit(id) }
            if selectedSourceID != nil { selectionNote = nil }
            if reviewFocus?.fileId != selectedSourceID { reviewFocus = nil }
        }
    }
    /// The Needs Review item the file on the right is shown for: the viewer
    /// goes to the place it cites and offers ways to resolve it.
    @Published var reviewFocus: LoopReviewItem? {
        didSet {
            if reviewFocus?.links.contains(where: { $0.id == focusedLinkID }) != true { focusedLinkID = reviewFocus?.links.first?.id }
        }
    }
    /// Which of the item's links is in view, when it has several.
    @Published var focusedLinkID: String?
    /// The person or AI Recent Changes lists the changes of, chosen in the sidebar's Editors; nil lists everyone's.
    @Published var changesBy: String?
    /// A change to open in Recent Changes, chosen from a directory's preview in the sidebar; taken once it is shown.
    @Published var changeFocus: String?
    var focusedLink: LoopReviewLink? { reviewFocus?.links.first { $0.id == focusedLinkID } }
    /// What the right side says when the selected row has no file to show,
    /// such as a change that removed one.
    @Published var selectionNote: (title: String, message: String)?
    @Published var directoryOrder: LoopOrder {
        didSet { defaults.set(directoryOrder.rawValue, forKey: LoopOrder.directoryKey); rebuildDirectoryCaches() }
    }
    /// Files are listed last edited first; the sources table's Usage and Last
    /// edited columns rank them otherwise when clicked (`LoopRank`).
    let itemOrder = LoopOrder.lastEdited
    @Published var kindFilter: LoopKindFilter {
        didSet { defaults.set(kindFilter.rawValue, forKey: LoopKindFilter.key); clearLists() }
    }
    @Published var searchText = "" {
        didSet { clearLists() }
    }
    /// The filters in the sources pages' search bar; a file is listed when it holds every one.
    @Published var searchChips: [String] = [] {
        didSet { if searchChips != oldValue { clearLists() } }
    }
    /// The sources pages' recent searches, newest first, kept between launches.
    @Published var searchRecents: [String] = [] {
        didSet { defaults.set(searchRecents, forKey: Self.recentsKey) }
    }
    static let recentsKey = "LoopSearchRecents"
    /// Something the person asked for that did not work, for an alert.
    @Published var actionError: String?
    @Published var linkTab = LinkTab.outgoing
    /// The network shows every directory, or one and what it connects to.
    @Published var networkDirectory: String? {
        didSet { if !retracing { networkTrail.leave(oldValue, for: networkDirectory) } }
    }
    /// Where the network was before each change, for its Back button.
    @Published private(set) var networkTrail = LoopNetworkTrail()
    private var retracing = false
    /// Directories pinned to the top of the sidebar from their right-click menu.
    @Published private(set) var pinnedDirectories: Set<String> {
        didSet { LoopPins.save(pinnedDirectories, defaults: defaults); rebuildDirectoryCaches() }
    }
    /// Hidden, the sidebar gives its width to the list and the file.
    @Published var sidebarHidden: Bool {
        didSet { defaults.set(sidebarHidden, forKey: Self.sidebarKey) }
    }
    /// The directories and folders open in the sidebar's outline, by `LoopTree.key`.
    @Published var openFolders: Set<String> {
        didSet { defaults.set(Array(openFolders).sorted(), forKey: Self.openFoldersKey) }
    }

    var serverURL: URL? {
        didSet { if serverURL != oldValue { etag = nil; reload(); reviews.serverURL = serverURL; account.serverURL = serverURL } }
    }
    /// Review Changes: the folders' changes waiting to be approved, and the open review.
    let reviews = LoopReviewModel()
    /// This Lasso's Lasso account, shown at the foot of the sidebar.
    let account = LoopAccountModel()
    /// The overview's tag from the server; a poll with it is answered "not modified".
    private var etag: String?
    private var reloadAgain = false
    /// What asked to know when the library it asked for has been read.
    private var reloadWaiters: [() -> Void] = []

    private let defaults: UserDefaults
    private let session: URLSession
    private var refreshTimer: Timer?
    private var request: URLSessionDataTask?
    /// The window refreshes this often while it is open; the server answers
    /// from its cache when nothing changed.
    private static let refreshInterval: TimeInterval = 20
    private static let sectionKey = "LoopSection"
    private static let sidebarKey = "LoopSidebarHidden"
    private static let openFoldersKey = "LoopOpenFolders"
    private static let modelTimeout: TimeInterval = 120
    private static let cachedPreviews = 24
    private var previews: [String: AssistModelPreview] = [:]
    private var workbooks: [String: LoopWorkbook] = [:]
    /// Recent Changes rows already opened; history never changes, so they are kept.
    private var changeDetails: [String: LoopChangeDetail] = [:]
    private static let cachedChanges = 64
    private static let cachedWorkbooks = 8
    /// A workbook is kept by file as well as content: its versions and changed
    /// cells belong to that file, and the same bytes can sit under another path.
    static func workbookKey(_ source: LoopSource) -> String? {
        source.contentHash.map { "\(source.directoryId)\u{0}\(source.path)\u{0}\($0)" }
    }
    private var networkCache: (key: String, layout: LoopNetworkLayout)?
    private var colorObserver: NSObjectProtocol?
    /// The window's, so Edit > Undo (⌘Z) reaches what its views offer to undo.
    let undoManager = UndoManager()
    /// Whom the network's offer to show every directory again is registered
    /// for, so withdrawing it leaves pins and colours to undo.
    let networkUndoTarget = NSObject()

    init(defaults: UserDefaults = .standard, session: URLSession = .shared) {
        self.defaults = defaults
        self.session = session
        directoryOrder = LoopOrder.saved(LoopOrder.directoryKey, defaults: defaults)
        kindFilter = defaults.string(forKey: LoopKindFilter.key).flatMap(LoopKindFilter.init(rawValue:)) ?? .all
        sidebarHidden = defaults.bool(forKey: Self.sidebarKey)
        searchRecents = Array((defaults.stringArray(forKey: Self.recentsKey) ?? []).prefix(LoopChipSearch.maxRecents))
        openFolders = Set(defaults.stringArray(forKey: Self.openFoldersKey) ?? [])
        pinnedDirectories = LoopPins.saved(defaults: defaults)
        section = Section(saved: defaults.string(forKey: Self.sectionKey)) ?? .sources
        // A colour chosen here, in the menu bar panel or in Settings redraws every directory.
        colorObserver = NotificationCenter.default.addObserver(forName: .directoryColorsDidChange, object: nil,
                                                               queue: .main) { [weak self] _ in
            self?.itemCache.removeAll()
            self?.rowCache = (0, [:])
            self?.objectWillChange.send()
        }
        reviews.$requests.dropFirst().receive(on: RunLoop.main).sink { [weak self] _ in self?.rebuildNotifications() }
            .store(in: &notificationObservers)
        reviews.$folders.dropFirst().receive(on: RunLoop.main).sink { [weak self] _ in self?.rebuildNotifications() }
            .store(in: &notificationObservers)
    }

    deinit {
        if let colorObserver { NotificationCenter.default.removeObserver(colorObserver) }
    }

    // MARK: Loading

    func startRefreshing() {
        reload()
        refreshTimer?.invalidate()
        refreshTimer = Timer.scheduledTimer(withTimeInterval: Self.refreshInterval, repeats: true) { [weak self] _ in
            self?.reload()
        }
    }

    func stopRefreshing() {
        refreshTimer?.invalidate()
        refreshTimer = nil
        request?.cancel()
        request = nil
    }

    /// Reads the library again; `then` runs once what it read is in place,
    /// after a read already under way and the one this asks for.
    func reload(then done: (() -> Void)? = nil) {
        if let done { reloadWaiters.append(done) }
        guard let serverURL else {
            setLoadError("Lasso\u{2019}s server is starting. The Loop will fill in as soon as it is ready.")
            finishWaiters()
            return
        }
        // A read already under way may predate what was just changed; read again after it.
        guard request == nil else { reloadAgain = true; return }
        var request = URLRequest(url: serverURL.appendingPathComponent("api/loop"))
        if let etag, hasLoaded { request.setValue(etag, forHTTPHeaderField: "If-None-Match") }
        let task = session.dataTask(with: LocalAPIAuth.authorized(request)) { [weak self] data, response, error in
            let status = (response as? HTTPURLResponse)?.statusCode
            let tag = (response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Etag")
            let result: Result<LoopOverview?, Error>
            if status == 304 {
                result = .success(nil)
            } else if let data, status == 200 {
                // Decoded here, off the main thread; a large library takes a moment.
                result = Result { try LoopOverview.decode(data) }
            } else {
                result = .failure(NSError(domain: "LassoLoop", code: 1, userInfo: [NSLocalizedDescriptionKey:
                    WorkspaceAPI.errorMessage(data: data, response: response, error: error)]))
            }
            DispatchQueue.main.async { self?.apply(result, tag: tag) }
        }
        self.request = task
        task.resume()
    }

    private func apply(_ result: Result<LoopOverview?, Error>, tag: String?) {
        request = nil
        defer { if reloadAgain { reloadAgain = false; reload() } else { finishWaiters() } }
        switch result {
        case .success(nil):
            setLoadError(nil)
            // Keep review-request notifications fresh even when no file save occurred.
            if Date().timeIntervalSince(lastReviewsRefresh) >= 60 {
                lastReviewsRefresh = Date()
                reviews.refresh()
            }
        case .success(let next?):
            setLoadError(nil)
            let firstLoad = !hasLoaded
            if firstLoad { hasLoaded = true }
            let tagChanged = tag != nil && tag != etag
            etag = tag
            if firstLoad || tagChanged || next != overview {
                // A new save or periodic tick refreshes review-request notifications.
                if firstLoad || next.history.first?.id != overview.history.first?.id
                    || Date().timeIntervalSince(lastReviewsRefresh) >= 60 {
                    lastReviewsRefresh = Date()
                    reviews.refresh()
                }
                extraReviewItems = []
                overview = next
            }
            if let id = selectedSourceID, source(id) == nil { selectedSourceID = nil }
            // A resolved item leaves the list; one still open keeps its newest details.
            if let focus = reviewFocus {
                let latest = allReviewItems.first { $0.id == focus.id }
                if latest != focus { reviewFocus = latest }
            }
            // A directory removed since the window last showed it.
            if case .directory(let id) = section, directory(id) == nil { section = .sources }
            if let id = networkDirectory, directory(id) == nil { networkDirectory = nil }
        case .failure(let error):
            if (error as NSError).code == NSURLErrorCancelled { return }
            NSLog("The Loop could not load the library: %@", error.localizedDescription)
            setLoadError("The library couldn\u{2019}t be loaded. \(error.localizedDescription)")
        }
    }

    /// Set only when it changes: every set redraws the whole window, and the
    /// poll every few seconds would otherwise make scrolling stutter.
    private func setLoadError(_ message: String?) {
        if loadError != message { loadError = message }
    }

    private func finishWaiters() {
        let waiting = reloadWaiters
        reloadWaiters.removeAll()
        waiting.forEach { $0() }
    }

    // MARK: What the window lists

    private func rebuildDirectoryCaches() {
        folders = LoopPins.ordered(directoryOrder.sorted(overview.directories.filter { !$0.isApp }), pinned: pinnedDirectories)
        apps = LoopPins.ordered(directoryOrder.sorted(overview.directories.filter(\.isApp)), pinned: pinnedDirectories)
        orderedDirectories = folders + apps
    }

    private func rebuildNotifications() {
        let next = LoopNotification.list(store: self, reviews: reviews)
        if next != notifications { notifications = next }
    }

    func directory(_ id: String?) -> LoopDirectory? {
        guard let id else { return nil }
        return directoriesByID[id]
    }

    func rawSources(in directoryId: String) -> [LoopSource] {
        sourcesByDirectory[directoryId] ?? []
    }

    func source(_ id: String?) -> LoopSource? {
        guard let id else { return nil }
        return sourcesByID[id]
    }

    /// One directory's files, or with no directory every file, in the file order.
    private func ordered(_ directoryId: String?) -> [LoopSource] {
        let key = directoryId ?? Self.everyDirectory
        if let kept = orderCache[key] { return kept }
        let sorted = itemOrder.sorted(directoryId.map { sourcesByDirectory[$0] ?? [] } ?? overview.sources)
        orderCache[key] = sorted
        return sorted
    }

    /// Whether the search field, its chips or the kind filter narrow the lists.
    var narrowing: Bool {
        kindFilter != .all || !searchChips.isEmpty || isSearching
    }

    /// One directory's files in the file order, narrowed by the search field and the kind filter.
    func sources(in directoryId: String) -> [LoopSource] {
        if let listed = listCache[directoryId] { return listed }
        let query = searchText.trimmingCharacters(in: .whitespacesAndNewlines)
        let named = directoryName(directoryId)
        let listed = !narrowing ? ordered(directoryId) : ordered(directoryId).filter { source in
            kindFilter.includes(source) && (query.isEmpty || source.path.localizedCaseInsensitiveContains(query))
                && LoopChipSearch.keeps(source, chips: searchChips, directoryName: named)
        }
        listCache[directoryId] = listed
        return listed
    }

    /// One directory's files, or with no directory every file as one list, in
    /// the file order and narrowed by the search field and the kind filter.
    func listedSources(in directoryId: String?) -> [LoopSource] {
        if let directoryId { return sources(in: directoryId) }
        if let listed = listCache[Self.everyDirectory] { return listed }
        let query = searchText.trimmingCharacters(in: .whitespacesAndNewlines)
        let names = Dictionary(overview.directories.map { ($0.id, $0.name) }, uniquingKeysWith: { first, _ in first })
        let listed = !narrowing ? ordered(nil) : ordered(nil).filter { source in
            kindFilter.includes(source) && (query.isEmpty || source.path.localizedCaseInsensitiveContains(query))
                && LoopChipSearch.keeps(source, chips: searchChips, directoryName: names[source.directoryId] ?? "")
        }
        listCache[Self.everyDirectory] = listed
        return listed
    }
    /// The terms the sources page's search offers as it is typed in: on a
    /// directory's page its files and kinds, on Sources every directory too.
    func searchTerms(in directoryId: String?) -> LoopChipSearch.Terms {
        let key = directoryId ?? Self.everyDirectory
        if let terms = termsCache[key] { return terms }
        let terms = LoopChipSearch.Terms(directoryId.map { id in
            LoopChipSearch.suggestions(sources: sourcesByDirectory[id] ?? [], directories: [])
        } ?? LoopChipSearch.suggestions(sources: overview.sources, directories: orderedDirectories))
        termsCache[key] = terms
        return terms
    }

    /// No directory has this id, so the whole library's list can share the cache.
    private static let everyDirectory = "\u{0}every"

    /// The rows a sources page lists, unranked and unfiltered by use.
    func listedItems(in directoryId: String?) -> [LoopListItem] {
        let key = directoryId ?? Self.everyDirectory
        let minute = Self.minute()
        if let kept = itemCache[key], kept.minute == minute { return kept.items }
        let items = listedSources(in: directoryId).map(row)
        itemCache[key] = (minute, items)
        return items
    }

    /// A file's row in a sources list, as kept for this minute.
    func row(_ source: LoopSource) -> LoopListItem {
        let minute = Self.minute()
        if rowCache.minute != minute { rowCache = (minute, [:]) }
        if let kept = rowCache.rows[source.id] { return kept }
        let made = LoopListItem(source: source, store: self, flagged: flaggedFiles.contains(source.id))
        rowCache.rows[source.id] = made
        return made
    }

    /// What a sources page counts above its list: kinds, changes this week and links.
    func librarySummary(in directoryId: String?) -> LoopLibrarySummary {
        let key = directoryId ?? Self.everyDirectory
        let minute = Self.minute()
        if let kept = summaryCache[key], kept.minute == minute { return kept.summary }
        let summary = LoopLibrarySummary(sources: overview.sources, history: overview.history,
                                         links: overview.links.outgoing, directoryId: directoryId)
        summaryCache[key] = (minute, summary)
        return summary
    }

    private static func minute() -> Int { Int(Date().timeIntervalSinceReferenceDate / 60) }

    private func clearLists() {
        listCache.removeAll()
        treeCache.removeAll()
        itemCache.removeAll()
    }

    func directoryName(_ id: String) -> String { directory(id)?.name ?? "Removed directory" }

    // MARK: A directory's right-click menu

    func isPinned(_ id: String) -> Bool { pinnedDirectories.contains(id) }

    /// ⌘Z (Edit > Undo) takes back a pin or a colour, one change at a time.
    func togglePin(_ id: String) {
        let pinning = !pinnedDirectories.contains(id)
        if pinning { pinnedDirectories.insert(id) } else { pinnedDirectories.remove(id) }
        undoManager.registerUndo(withTarget: self) { $0.togglePin(id) }
        nameUndo(pinning ? "Pin \(directoryName(id))" : "Unpin \(directoryName(id))")
    }

    /// The same colour the menu bar panel and every source reference use.
    /// Nil puts the directory back on the default colour.
    func setColor(_ color: DirectoryToggleColor?, for id: String) {
        let previous = DirectoryColorPreferences.ownColor(for: id, defaults: defaults)
        guard color != previous else { return }
        DirectoryColorPreferences.set(color, for: id, defaults: defaults)
        undoManager.registerUndo(withTarget: self) { $0.setColor(previous, for: id) }
        nameUndo("Colour Change")
    }

    /// Undo keeps the name for Redo, so it is set only for the change itself.
    private func nameUndo(_ name: String) {
        if !undoManager.isUndoing && !undoManager.isRedoing { undoManager.setActionName(name) }
    }

    // MARK: The network's Back button

    var canGoBackInNetwork: Bool { networkTrail.canGoBack || networkDirectory != nil }

    /// The directory the network showed before, skipping any since removed, or every directory.
    func networkBack() {
        var trail = networkTrail
        var previous = trail.back()
        while let id = previous, directory(id) == nil, trail.canGoBack { previous = trail.back() }
        if let id = previous, directory(id) == nil { previous = nil }
        retracing = true
        networkTrail = trail
        networkDirectory = previous
        retracing = false
    }

    // MARK: The sidebar's outline

    private var isSearching: Bool { !searchText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    /// A directory's folders and files, narrowed by the search field but not
    /// the kind filter, which belongs to the list beside it.
    func tree(in directoryId: String) -> LoopTree {
        if let tree = treeCache[directoryId] { return tree }
        let query = searchText.trimmingCharacters(in: .whitespacesAndNewlines)
        let tree = LoopTree.make(query.isEmpty ? ordered(directoryId) : ordered(directoryId).filter { source in
            source.path.localizedCaseInsensitiveContains(query)
        })
        treeCache[directoryId] = tree
        return tree
    }

    /// While searching, only the current directory (or up to 10 directories with matches)
    /// auto-opens, preventing hundreds of folders from flattening simultaneously.
    func isOpen(_ key: String) -> Bool {
        if !isSearching { return openFolders.contains(key) }
        if case .directory(let activeId)? = section {
            if key == LoopTree.key(directory: activeId) || key.hasPrefix(activeId + "\u{0}") { return true }
        }
        return openFolders.contains(key)
    }

    /// Whether the outline's open folders can be opened and closed.
    var canToggleFolders: Bool { true }

    func toggleFolder(_ key: String) {
        if openFolders.contains(key) { openFolders.remove(key) } else { openFolders.insert(key) }
    }

    /// Opens Review Changes with a new review of a file under way: reviewers first, then the request.
    func requestReview(_ source: LoopSource) {
        section = .reviews
        reviews.startReview(folder: source.directoryId, path: source.path)
    }

    /// Shows a file chosen in the sidebar's outline. The list stays where it is
    /// when it holds the file, and goes to the file's directory when it doesn't.
    func showFromOutline(_ id: String) {
        guard let source = source(id) else { return }
        switch section {
        case .sources?, .network?: break
        case .directory(let directoryId)? where directoryId == source.directoryId: break
        default: section = .directory(source.directoryId)
        }
        selectedSourceID = id
    }

    /// Closes the folder a file is in, or its directory when it sits at the top.
    func closeFolder(around id: String) {
        guard let source = source(id) else { return }
        openFolders.remove(LoopTree.key(directory: source.directoryId, folder: source.folder))
    }

    var reviewCount: Int { overview.effectiveReviewTotal }
    var activeLinkCount: Int { overview.links.outgoing.filter { $0.status == "active" }.count }

    /// All Needs Review items currently loaded across the initial overview and paginated fetches.
    var allReviewItems: [LoopReviewItem] {
        extraReviewItems.isEmpty ? overview.review : overview.review + extraReviewItems
    }

    var hasMoreReviewItems: Bool {
        allReviewItems.count < overview.effectiveReviewTotal
    }

    private struct ReviewPageResponse: Decodable {
        let items: [LoopReviewItem]
        let hasMore: Bool
    }

    /// Loads the next page of Needs Review items from GET /api/loop/review.
    func loadMoreReviewItems(pageSize: Int = 200) {
        guard !loadingMoreReview, hasMoreReviewItems, let serverURL,
              var components = URLComponents(url: serverURL.appendingPathComponent("api/loop/review"),
                                             resolvingAgainstBaseURL: false) else { return }
        let offset = allReviewItems.count
        components.queryItems = [
            URLQueryItem(name: "offset", value: String(offset)),
            URLQueryItem(name: "limit", value: String(pageSize)),
        ]
        guard let url = components.url else { return }
        loadingMoreReview = true
        var request = URLRequest(url: url)
        request.timeoutInterval = 30
        session.dataTask(with: LocalAPIAuth.authorized(request)) { [weak self] data, response, _ in
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            let decoded = (200..<300).contains(status) ? data.flatMap { try? JSONDecoder().decode(ReviewPageResponse.self, from: $0) } : nil
            DispatchQueue.main.async {
                guard let self else { return }
                self.loadingMoreReview = false
                guard let page = decoded, !page.items.isEmpty else { return }
                let existing = Set(self.allReviewItems.map(\.id))
                let fresh = page.items.filter { !existing.contains($0.id) }
                if !fresh.isEmpty { self.extraReviewItems.append(contentsOf: fresh) }
            }
        }.resume()
    }

    /// Persists dismissal of one or more Needs Review items on the server.
    func dismissReviewItems(_ ids: [String]) {
        guard !ids.isEmpty else { return }
        if let focus = reviewFocus, ids.contains(focus.id) { reviewFocus = nil }
        post("api/loop/notifications/dismiss", ["itemIds": ids], failure: "The notification couldn\u{2019}t be dismissed.")
    }

    /// Restores all dismissed Needs Review items on the server.
    func restoreDismissedReviewItems() {
        guard let serverURL else { actionError = "Lasso\u{2019}s server isn\u{2019}t ready yet."; return }
        var request = URLRequest(url: serverURL.appendingPathComponent("api/loop/notifications/dismiss"))
        request.httpMethod = "DELETE"
        request.setValue("application/json", forHTTPHeaderField: "content-type")
        request.httpBody = try? JSONSerialization.data(withJSONObject: ["all": true])
        request.timeoutInterval = 30
        session.dataTask(with: LocalAPIAuth.authorized(request)) { [weak self] data, response, error in
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            let message = (200..<300).contains(status) ? nil : WorkspaceAPI.errorMessage(data: data, response: response, error: error)
            DispatchQueue.main.async {
                if let message { self?.actionError = "Dismissed items couldn\u{2019}t be restored. \(message)" }
                self?.reload()
            }
        }.resume()
    }

    /// The network's layout, worked out again only when the library or the
    /// directory shown changes, not on every hover.
    func networkLayout() -> LoopNetworkLayout {
        let key = [overview.generatedAt.map { "\($0.timeIntervalSince1970)" } ?? "", networkDirectory ?? "",
                   "\(overview.sources.count)", "\(overview.network.edges.count)"].joined(separator: "|")
        if let cached = networkCache, cached.key == key { return cached.layout }
        let layout = LoopNetworkLayout.make(overview, directoryId: networkDirectory)
        networkCache = (key, layout)
        return layout
    }

    // MARK: Files on disk

    /// Where the file is on this Mac, or nil when its drive is disconnected.
    func localURL(for source: LoopSource) -> URL? {
        let key = source.directoryId + "\u{0}" + source.path
        if let known = localURLs[key] { return known }
        let found = directory(source.directoryId).flatMap { directory -> URL? in
            guard !directory.offline else { return nil }
            let url = URL(fileURLWithPath: directory.rootPath).appendingPathComponent(source.path)
            return FileManager.default.fileExists(atPath: url.path) ? url : nil
        }
        localURLs[key] = .some(found)
        return found
    }

    /// The file itself, or Lasso's saved copy when the original is out of reach.
    /// A Word document's or deck's pages as a PDF Lasso lays out, kept in the caches by the file's content hash.
    func documentPages(objectId: String, version: String, contentHash: String, completion: @escaping (Result<URL, Error>) -> Void) {
        let cache = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Lasso/Loop/\(contentHash)", isDirectory: true)
        let copy = cache.appendingPathComponent("pages.pdf")
        if FileManager.default.fileExists(atPath: copy.path) { return completion(.success(copy)) }
        guard let serverURL, var components = URLComponents(url: serverURL.appendingPathComponent("api/dependency-objects/\(objectId)/pages"),
                                                            resolvingAgainstBaseURL: false) else {
            return completion(.failure(Self.failure("Lasso isn\u{2019}t running, so the pages can\u{2019}t be laid out.")))
        }
        components.queryItems = [URLQueryItem(name: "version", value: version)]
        guard let url = components.url else { return completion(.failure(Self.failure("The file address is invalid."))) }
        session.dataTask(with: LocalAPIAuth.authorized(url)) { data, response, error in
            let result: Result<URL, Error>
            if let data, (response as? HTTPURLResponse)?.statusCode == 200 {
                result = Result {
                    try FileManager.default.createDirectory(at: cache, withIntermediateDirectories: true)
                    try data.write(to: copy, options: .atomic)
                    return copy
                }
            } else {
                result = .failure(Self.failure(WorkspaceAPI.errorMessage(data: data, response: response, error: error)))
            }
            DispatchQueue.main.async { completion(result) }
        }.resume()
    }

    func resolveFile(_ source: LoopSource, completion: @escaping (Result<URL, Error>) -> Void) {
        if let local = localURL(for: source) { return completion(.success(local)) }
        guard let serverURL, let hash = source.contentHash,
              var components = URLComponents(url: serverURL.appendingPathComponent("api/loop/file"),
                                             resolvingAgainstBaseURL: false) else {
            return completion(.failure(Self.failure("This file isn\u{2019}t on this Mac, and Lasso has no copy of it.")))
        }
        let cache = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Lasso/Loop/\(hash)", isDirectory: true)
        let copy = cache.appendingPathComponent(source.name)
        if FileManager.default.fileExists(atPath: copy.path) { return completion(.success(copy)) }
        components.queryItems = [URLQueryItem(name: "directory", value: source.directoryId),
                                 URLQueryItem(name: "path", value: source.path)]
        guard let url = components.url else { return completion(.failure(Self.failure("The file address is invalid."))) }
        session.dataTask(with: LocalAPIAuth.authorized(url)) { data, response, error in
            let result: Result<URL, Error>
            if let data, (response as? HTTPURLResponse)?.statusCode == 200 {
                result = Result {
                    try FileManager.default.createDirectory(at: cache, withIntermediateDirectories: true)
                    try data.write(to: copy, options: .atomic)
                    return copy
                }
            } else {
                result = .failure(Self.failure(WorkspaceAPI.errorMessage(data: data, response: response, error: error)))
            }
            DispatchQueue.main.async { completion(result) }
        }.resume()
    }

    /// The model or drawing Lasso's reader recorded for a STEP, DXF or IFC
    /// file, kept by content so a file looked at twice is read once; with an
    /// element, the drawing is framed on it. The viewer cancels the returned
    /// request when it moves on, and a cancelled request never completes.
    @discardableResult
    func modelPreview(_ source: LoopSource, elementId: String? = nil,
                      completion: @escaping (AssistModelPreview?) -> Void) -> URLSessionDataTask? {
        let key = source.contentHash.map { $0 + "#" + (elementId ?? "") }
        if let key, let cached = previews[key] { completion(cached); return nil }
        return filePreview(source, elementId: elementId) { [weak self] preview in
            let model = preview.flatMap(AssistModelPreview.init(json:))
            if let model, let key {
                if self?.previews.count ?? 0 >= Self.cachedPreviews { self?.previews.removeAll() }
                self?.previews[key] = model
            }
            completion(model)
        }
    }

    /// A LandXML file whole: its plan when it states coordinates, and its property tables.
    @discardableResult
    func landXmlPreview(_ source: LoopSource, completion: @escaping (LoopLandXml?) -> Void) -> URLSessionDataTask? {
        filePreview(source) { preview in completion(preview.flatMap(LoopLandXml.init(json:))) }
    }

    /// The preview the server draws of a whole file in the folder's current
    /// version, as JSON, delivered on the main thread; nil when there is none.
    @discardableResult
    private func filePreview(_ source: LoopSource, elementId: String? = nil,
                             completion: @escaping ([String: Any]?) -> Void) -> URLSessionDataTask? {
        guard let serverURL, let snapshot = directory(source.directoryId)?.snapshotId,
              var components = URLComponents(url: serverURL.appendingPathComponent("api/snapshots/\(snapshot)/preview"),
                                             resolvingAgainstBaseURL: false) else { completion(nil); return nil }
        components.queryItems = [URLQueryItem(name: "path", value: source.path)]
            + (elementId.map { [URLQueryItem(name: "elementId", value: $0)] } ?? [])
        guard let url = components.url else { completion(nil); return nil }
        var request = URLRequest(url: url)
        // A large model takes the reader a while; the viewer says it is reading.
        request.timeoutInterval = Self.modelTimeout
        let task = session.dataTask(with: LocalAPIAuth.authorized(request)) { data, _, error in
            if (error as NSError?)?.code == NSURLErrorCancelled { return }
            let body = data.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
            if let error { NSLog("The Loop could not read the model %@: %@", source.path, error.localizedDescription) }
            DispatchQueue.main.async { completion(body?["preview"] as? [String: Any]) }
        }
        task.resume()
        return task
    }

    /// The file a native CAD file was exported to, beside it in its folder, which Lasso can draw.
    func export(of source: LoopSource) -> LoopSource? {
        LoopNativeCAD.export(of: source, among: sourcesByDirectory[source.directoryId] ?? [])
    }

    /// A workbook's cells as Lasso reads them; nil when it has none to show,
    /// such as a sheet too large to read, and the file shows in Quick Look.
    @discardableResult
    func workbook(_ source: LoopSource, version: String? = nil,
                  completion: @escaping (LoopWorkbook?) -> Void) -> URLSessionDataTask? {
        if version == nil, let key = Self.workbookKey(source), let cached = workbooks[key] { completion(cached); return nil }
        guard let serverURL,
              var components = URLComponents(url: serverURL.appendingPathComponent("api/loop/sheet"),
                                             resolvingAgainstBaseURL: false) else { completion(nil); return nil }
        components.queryItems = [URLQueryItem(name: "directory", value: source.directoryId),
                                 URLQueryItem(name: "path", value: source.path)]
            + (version.map { [URLQueryItem(name: "version", value: $0)] } ?? [])
        guard let url = components.url else { completion(nil); return nil }
        let task = session.dataTask(with: LocalAPIAuth.authorized(url)) { [weak self] data, response, error in
            if (error as NSError?)?.code == NSURLErrorCancelled { return }
            let book = (response as? HTTPURLResponse)?.statusCode == 200
                ? data.flatMap { try? JSONDecoder().decode(LoopWorkbook.self, from: $0) } : nil
            DispatchQueue.main.async {
                let shown = book.flatMap { $0.sheets.isEmpty ? nil : $0 }
                // Only the latest version is kept by content; an earlier one is asked for each time.
                if let shown, version == nil, let key = Self.workbookKey(source) {
                    if self?.workbooks.count ?? 0 >= Self.cachedWorkbooks { self?.workbooks.removeAll() }
                    self?.workbooks[key] = shown
                }
                completion(shown)
            }
        }
        task.resume()
        return task
    }

    /// The passages of a text or PDF file its latest version changed, for its viewer to tint; none when it has none or the server cannot say.
    @discardableResult
    func passageChanges(_ source: LoopSource, completion: @escaping ([LoopPassageChange]) -> Void) -> URLSessionDataTask? {
        guard let serverURL,
              var components = URLComponents(url: serverURL.appendingPathComponent("api/loop/passages"),
                                             resolvingAgainstBaseURL: false) else { completion([]); return nil }
        components.queryItems = [URLQueryItem(name: "directory", value: source.directoryId),
                                 URLQueryItem(name: "path", value: source.path)]
        guard let url = components.url else { completion([]); return nil }
        let task = session.dataTask(with: LocalAPIAuth.authorized(url)) { data, response, error in
            if (error as NSError?)?.code == NSURLErrorCancelled { return }
            let answer = (response as? HTTPURLResponse)?.statusCode == 200
                ? data.flatMap { try? JSONDecoder().decode(LoopPassageChanges.self, from: $0) } : nil
            DispatchQueue.main.async { completion(answer?.changes ?? []) }
        }
        task.resume()
        return task
    }

    /// A Recent Changes row's detail read before, so reopening it shows at once.
    func cachedChange(_ id: String) -> LoopChangeDetail? { changeDetails[id] }

    /// One Recent Changes row opened: who recorded it, its versions and what changed inside the file.
    @discardableResult
    func changeDetail(_ id: String, completion: @escaping (Result<LoopChangeDetail, Error>) -> Void) -> URLSessionDataTask? {
        if let known = changeDetails[id] { completion(.success(known)); return nil }
        guard let serverURL,
              var components = URLComponents(url: serverURL.appendingPathComponent("api/loop/change"),
                                             resolvingAgainstBaseURL: false) else {
            completion(.failure(Self.failure("Lasso\u{2019}s server isn\u{2019}t ready yet.")))
            return nil
        }
        components.queryItems = [URLQueryItem(name: "id", value: id)]
        guard let url = components.url else { completion(.failure(Self.failure("Lasso couldn\u{2019}t ask for this change."))); return nil }
        let task = session.dataTask(with: LocalAPIAuth.authorized(url)) { [weak self] data, response, error in
            if (error as NSError?)?.code == NSURLErrorCancelled { return }
            let result: Result<LoopChangeDetail, Error>
            if let data, (response as? HTTPURLResponse)?.statusCode == 200 {
                result = Result { try LoopChangeDetail.decode(data) }
            } else {
                result = .failure(Self.failure(WorkspaceAPI.errorMessage(data: data, response: response, error: error)))
            }
            DispatchQueue.main.async {
                if case .success(let detail) = result, let self {
                    if self.changeDetails.count >= Self.cachedChanges { self.changeDetails.removeAll() }
                    self.changeDetails[id] = detail
                }
                completion(result)
            }
        }
        task.resume()
        return task
    }

    // MARK: Actions

    private struct VisitAnswer: Decodable {
        struct Visit: Decodable {
            let fileId: String
            let visits: Int
            let lastVisitedAt: Date
        }
        let visit: Visit
    }

    /// Tells the server a file was looked at; it counts once per half hour.
    /// The server's count is applied here: it leaves its tag alone for a visit,
    /// so the window is not sent the whole library again for one.
    private func recordVisit(_ id: String) {
        guard let serverURL, let source = source(id) else { return }
        var request = URLRequest(url: serverURL.appendingPathComponent("api/loop/visits"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "content-type")
        request.httpBody = try? JSONSerialization.data(withJSONObject: ["directoryId": source.directoryId, "path": source.path])
        session.dataTask(with: LocalAPIAuth.authorized(request)) { [weak self] data, response, error in
            if let error { return NSLog("The Loop could not record a visit: %@", error.localizedDescription) }
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            guard status == 200 else { return NSLog("The Loop could not record a visit (HTTP %d)", status) }
            guard let data, let answer = try? LoopOverview.decoder().decode(VisitAnswer.self, from: data) else {
                return NSLog("The Loop could not read the server's answer to a visit")
            }
            DispatchQueue.main.async { self?.applyVisit(answer.visit) }
        }.resume()
    }

    /// Updates the visited file in place across lookups and list caches without
    /// replacing `overview` (which would wipe every cache and re-sort all files mid-animation).
    private func applyVisit(_ visit: VisitAnswer.Visit) {
        guard let current = sourcesByID[visit.fileId] else { return }
        let updated = current.recordingVisit(visits: visit.visits, at: visit.lastVisitedAt)
        guard updated != current else { return }
        sourcesByID[visit.fileId] = updated
        if var list = sourcesByDirectory[updated.directoryId],
           let idx = list.firstIndex(where: { $0.id == visit.fileId }) {
            list[idx] = updated
            sourcesByDirectory[updated.directoryId] = list
        }
        // Patch the single file inside already-built order/list/row/item caches in place.
        for key in orderCache.keys {
            if var list = orderCache[key], let idx = list.firstIndex(where: { $0.id == visit.fileId }) {
                list[idx] = updated
                orderCache[key] = list
            }
        }
        for key in listCache.keys {
            if var list = listCache[key], let idx = list.firstIndex(where: { $0.id == visit.fileId }) {
                list[idx] = updated
                listCache[key] = list
            }
        }
        let updatedRow = LoopListItem(source: updated, store: self, flagged: flaggedFiles.contains(updated.id))
        if rowCache.rows[visit.fileId] != nil {
            rowCache.rows[visit.fileId] = updatedRow
        }
        for key in itemCache.keys {
            if var entry = itemCache[key], let idx = entry.items.firstIndex(where: { $0.id == visit.fileId }) {
                entry.items[idx] = updatedRow
                itemCache[key] = entry
            }
        }
        objectWillChange.send()
    }

    /// The indexed object a share link for the whole file would pin.
    func shareTarget(for source: LoopSource, completion: @escaping (Result<LoopShareTarget, Error>) -> Void) {
        guard let serverURL,
              var components = URLComponents(url: serverURL.appendingPathComponent("api/loop/share-target"),
                                             resolvingAgainstBaseURL: false) else {
            return completion(.failure(Self.failure("Lasso\u{2019}s server isn\u{2019}t ready yet.")))
        }
        components.queryItems = [URLQueryItem(name: "directory", value: source.directoryId),
                                 URLQueryItem(name: "path", value: source.path)]
        guard let url = components.url else { return completion(.failure(Self.failure("The file address is invalid."))) }
        session.dataTask(with: LocalAPIAuth.authorized(url)) { data, response, error in
            let target = data.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }?["target"] as? [String: Any]
            let result: Result<LoopShareTarget, Error>
            if let target, let projectId = target["projectId"] as? String, let objectId = target["objectId"] as? String {
                result = .success(LoopShareTarget(projectId: projectId, objectId: objectId,
                                                   versionId: target["versionId"] as? String,
                                                   label: target["label"] as? String ?? source.name, path: source.path,
                                                   keyLines: ShareKeyLine.list(target["keyLines"])))
            } else {
                result = .failure(Self.failure(WorkspaceAPI.errorMessage(data: data, response: response, error: error)))
            }
            DispatchQueue.main.async { completion(result) }
        }.resume()
    }

    /// A deck's slides as the pictures Lasso's server draws, and its slide
    /// list; nil when Lasso has not indexed the deck, which then shows in Quick Look.
    func slides(_ source: LoopSource, completion: @escaping (SlideDeckDocument?) -> Void) {
        shareTarget(for: source) { [weak self] result in
            guard let self, case .success(let target) = result, let serverURL = self.serverURL,
                  var components = URLComponents(url: serverURL.appendingPathComponent("api/dependency-objects")
                    .appendingPathComponent(target.objectId).appendingPathComponent("preview"), resolvingAgainstBaseURL: false)
            else { return completion(nil) }
            components.queryItems = target.versionId.map { [URLQueryItem(name: "version", value: $0)] }
            guard let url = components.url else { return completion(nil) }
            self.session.dataTask(with: LocalAPIAuth.authorized(url)) { data, response, _ in
                let deck = (response as? HTTPURLResponse)?.statusCode == 200
                    ? data.flatMap { AssistDocumentPreview.parse($0, syntax: nil) }?.deck : nil
                DispatchQueue.main.async {
                    completion(deck.map { SlideDeckDocument(deck: $0, source: SlidePictureSource(
                        serverURL: serverURL, objectId: target.objectId, versionId: target.versionId)) })
                }
            }.resume()
        }
    }

    // MARK: Resolving what needs review

    /// The document keeps citing the version it linked, and the item leaves the list.
    func keepLinkedVersion(_ link: LoopReviewLink) {
        post(WorkspaceAPI.reviseLinkPath(link.id), WorkspaceAPI.reviseLinkBody(action: "KEEP_HISTORICAL"),
             failure: "The link couldn\u{2019}t be kept.")
    }

    /// Lasso stops tracking the link. The document's words are left as they are.
    func removeLink(_ link: LoopReviewLink) {
        post(WorkspaceAPI.reviseLinkPath(link.id), WorkspaceAPI.reviseLinkBody(action: "REMOVE"),
             failure: "The link couldn\u{2019}t be removed.")
    }

    /// Tries a directory that needs attention again, as the menu bar's Try Again does.
    func retryDirectory(_ id: String) {
        post(WorkspaceAPI.fixDirectoryPath(id), WorkspaceAPI.fixDirectoryBody(), failure: "The directory couldn\u{2019}t be tried again.")
    }

    /// Where a link's document is on this Mac, if it is.
    func documentURL(for link: LoopReviewLink) -> URL? {
        if let source = source(link.documentFileId), let url = localURL(for: source) { return url }
        guard let directory = directory(link.documentDirectoryId), !directory.offline else { return nil }
        let url = URL(fileURLWithPath: directory.rootPath).appendingPathComponent(link.documentPath)
        return FileManager.default.fileExists(atPath: url.path) ? url : nil
    }

    /// Opens the document in its app at the linked words, for the person to change.
    func openDocument(for link: LoopReviewLink) {
        guard let url = documentURL(for: link) else {
            actionError = "\(link.documentName) isn\u{2019}t on this Mac right now."
            return
        }
        _ = AssistSourceOpener.open(url, at: link.text.isEmpty ? nil : AssistOpenTarget(text: link.text))
    }

    private func post(_ path: String, _ body: [String: Any], failure: String) {
        guard let serverURL else { actionError = "Lasso\u{2019}s server isn\u{2019}t ready yet."; return }
        var request = URLRequest(url: serverURL.appendingPathComponent(path))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "content-type")
        request.httpBody = try? JSONSerialization.data(withJSONObject: body)
        request.timeoutInterval = 30
        session.dataTask(with: LocalAPIAuth.authorized(request)) { [weak self] data, response, error in
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            let message = (200..<300).contains(status) ? nil : WorkspaceAPI.errorMessage(data: data, response: response, error: error)
            DispatchQueue.main.async {
                if let message { self?.actionError = "\(failure) \(message)" }
                self?.reload()
            }
        }.resume()
    }

    func copy(_ link: String) {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(link, forType: .string)
    }

    /// Stops a share link working. The file and its history are unchanged.
    func stopSharing(_ link: LoopOutgoingLink) {
        guard let serverURL else { return }
        // Links made in the browser editor are kept apart from links to a source.
        var request = URLRequest(url: link.kind == "DEPENDENCY"
            ? serverURL.appendingPathComponent("api/dependency-shares/\(link.token)")
            : serverURL.appendingPathComponent("api/object-shares/\(link.token)/revoke"))
        request.httpMethod = link.kind == "DEPENDENCY" ? "DELETE" : "POST"
        request.timeoutInterval = 10
        session.dataTask(with: LocalAPIAuth.authorized(request)) { [weak self] data, response, error in
            // Not found is a link already stopped, as by a second click before the list refreshes.
            let stopped = [200, 404].contains((response as? HTTPURLResponse)?.statusCode)
            let message = stopped ? nil : WorkspaceAPI.errorMessage(data: data, response: response, error: error)
            DispatchQueue.main.async {
                if let message { self?.actionError = "The link couldn\u{2019}t be stopped. \(message)" }
                self?.reload()
            }
        }.resume()
    }

    static func failure(_ message: String) -> NSError {
        NSError(domain: "LassoLoop", code: 2, userInfo: [NSLocalizedDescriptionKey: message])
    }
}
