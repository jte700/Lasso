// The Loop window: its opening, then a sidebar of library views and
// directories beside the page the chosen one shows.

import Cocoa
import SwiftUI
import UniformTypeIdentifiers

/// What the window asks the rest of Lasso to do.
struct LoopActions {
    /// Opens the share composer for a file; the rect is where it was asked from, in screen coordinates.
    let createShareLink: (LoopShareTarget, NSRect) -> Void
    let addDirectories: () -> Void
    /// Opens Lasso's Settings window.
    var openSettings: () -> Void = {}
    /// Pauses and resumes directories, one after another.
    var setDirectoriesActive: ([LoopDirectoryChange]) -> Void = { _ in }
}

enum LoopFormat {
    private static let relative: RelativeDateTimeFormatter = {
        let formatter = RelativeDateTimeFormatter()
        formatter.unitsStyle = .full
        return formatter
    }()

    private static let time: DateFormatter = {
        let formatter = DateFormatter()
        formatter.dateStyle = .none
        formatter.timeStyle = .short
        return formatter
    }()

    private static let day: DateFormatter = {
        let formatter = DateFormatter()
        formatter.setLocalizedDateFormatFromTemplate("EEEEMMMMd")
        return formatter
    }()

    private static let medium: DateFormatter = {
        let formatter = DateFormatter()
        formatter.dateStyle = .medium
        formatter.timeStyle = .short
        return formatter
    }()

    static func ago(_ date: Date?, now: Date = Date()) -> String {
        guard let date else { return "Unknown" }
        let seconds = date.timeIntervalSince(now)
        guard abs(seconds) >= 60 else { return "just now" }
        // The formatter is slow and a list asks once a row per redraw, so its
        // words are kept by the whole minute they describe.
        let minutes = Int((seconds / 60).rounded(.towardZero))
        if let said = agoByMinute[minutes] { return said }
        if agoByMinute.count >= maxAgoKept { agoByMinute.removeAll() }
        let said = relative.localizedString(fromTimeInterval: Double(minutes) * 60)
        agoByMinute[minutes] = said
        return said
    }

    private static var agoByMinute: [Int: String] = [:]
    private static let maxAgoKept = 4096

    static func clock(_ date: Date?) -> String { date.map(time.string(from:)) ?? "" }
    static func full(_ date: Date?) -> String { date.map(medium.string(from:)) ?? "Unknown" }

    /// "Today", "Yesterday", or "Monday, October 19".
    static func dayTitle(_ date: Date, calendar: Calendar = .current) -> String {
        if calendar.isDateInToday(date) { return "Today" }
        if calendar.isDateInYesterday(date) { return "Yesterday" }
        return day.string(from: date)
    }

    static func size(_ bytes: Int) -> String {
        ByteCountFormatter.string(fromByteCount: Int64(bytes), countStyle: .file)
    }
}

extension LoopDirectory {
    var color: Color { LoopDirectoryColors.color(for: id) }

    /// The connected app's own symbol, a drive while it is disconnected, or a folder.
    var sidebarSymbol: String {
        if isApp, let logo = ConnectorLogo.symbolName(for: provider) { return logo }
        if isApp, let symbol, NSImage(systemSymbolName: symbol, accessibilityDescription: nil) != nil { return symbol }
        if isApp { return "app" }
        return offline ? "externaldrive" : "folder"
    }

    /// Where the source lives, as a person would say it: a folder's path, or
    /// what kind of connection it is. A connection's folder is Lasso's own copy.
    var placeText: String {
        guard isApp else { return rootPath }
        return cloud == true ? "Cloud drive" : "Connected app"
    }

    /// The same symbol, filled where it has a filled form.
    var filledSymbol: String {
        let filled = sidebarSymbol + ".fill"
        return NSImage(systemSymbolName: filled, accessibilityDescription: nil) == nil ? sidebarSymbol : filled
    }
}

/// Each directory's colour, read from Settings once and again only after a
/// colour changes, not for every row a list draws.
enum LoopDirectoryColors {
    private static var known: [String: Color] = [:]
    private static let watcher = NotificationCenter.default.addObserver(
        forName: .directoryColorsDidChange, object: nil, queue: .main) { _ in known.removeAll() }

    static func color(for id: String) -> Color {
        _ = watcher
        if let color = known[id] { return color }
        let color = Color(nsColor: DirectoryColorPreferences.color(for: id)?.color ?? .controlAccentColor)
        known[id] = color
        return color
    }
}

/// The Finder's own icon for a file, or the one for its type. Lists use the
/// type's, kept once per extension, so a long list never reads the disk to draw.
/// Types macOS draws as plain white pages get Lasso's own (`LoopTypeIcon`).
struct LoopFileIcon: View {
    let url: URL?
    let fileExtension: String
    var size: CGFloat = 16

    private static var typeIcons: [String: NSImage] = [:]

    var body: some View {
        Image(nsImage: icon).resizable().interpolation(.high).frame(width: size, height: size)
    }

    private var icon: NSImage {
        if let drawn = LoopTypeIcon.image(for: fileExtension, size: size) { return drawn }
        if let url, FileManager.default.fileExists(atPath: url.path) { return NSWorkspace.shared.icon(forFile: url.path) }
        return Self.typeIcon(fileExtension)
    }

    static func typeIcon(_ fileExtension: String) -> NSImage {
        let key = fileExtension.lowercased()
        if let cached = typeIcons[key] { return cached }
        let icon = UTType(filenameExtension: key).map(NSWorkspace.shared.icon(for:)) ?? NSWorkspace.shared.icon(for: .data)
        typeIcons[key] = icon
        return icon
    }
}

/// A dot in the network's grey-to-green, for how much a file is used.
struct LoopActivityDot: View {
    let activity: Double
    var body: some View {
        Circle().fill(Color(nsColor: LoopActivityColor.color(for: activity))).frame(width: 7, height: 7)
            .help(activity > 0 ? "Used \(Int((activity * 100).rounded()))% as much as your busiest file" : "Not used yet")
    }
}

/// An empty pane: a quiet symbol, what is missing, and how to fill it.
struct LoopEmptyState: View {
    let symbol: String
    let title: String
    let message: String

    var body: some View {
        VStack(spacing: 10) {
            Image(systemName: symbol)
                .font(.system(size: 19))
                .foregroundStyle(LoopTheme.secondaryInk)
                .frame(width: 48, height: 48)
                .background(Circle().fill(LoopTheme.card))
            Text(title).font(LoopTheme.titleFont).foregroundStyle(LoopTheme.ink).multilineTextAlignment(.center)
            Text(message).font(.system(size: 12)).foregroundStyle(LoopTheme.secondaryInk)
                .multilineTextAlignment(.center).frame(maxWidth: 300)
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

struct LoopRootView: View {
    @ObservedObject var store: LoopStore
    let actions: LoopActions
    @FocusState private var searchFocused: Bool
    @AppStorage("LoopSidebarWidth") private var sidebarWidth = 264.0
    /// Whether the lasso terminal shows beside the page, and how wide.
    @AppStorage("LoopTerminalOpen") private var terminalOpen = false
    @AppStorage("LoopTerminalWidth") private var terminalWidth = 520.0
    private static let shortcuts: [LoopStore.Section] = [.sources, .changes, .reviews, .links, .review, .network]
    /// The sidebar's usual width, between Up's and Orca's.
    private static let sidebarWidth = 264.0
    /// Narrower than this, the sidebar's chips and names crowd each other out.
    private static let sidebarWidths = 240.0...420.0

    var body: some View {
        let opening = store.isOpening
        ZStack {
            // Behind the glass sidebar, the desktop; each page draws its own solid ground.
            LoopWindowBackdrop().ignoresSafeArea()
            // The library waits, blurred and still, behind the opening's card,
            // and comes into focus as the card goes. Omit `.blur` once home to avoid an offscreen pass.
            library
                .modifier(LoopOpeningBlur(active: opening))
                .scaleEffect(opening ? 0.985 : 1)
                .animation(.easeOut(duration: 0.7), value: opening)
                .allowsHitTesting(!opening)
                .accessibilityHidden(opening)
            // A review's card, out from the sidebar's edge beside the button the pointer rests on.
            if !store.sidebarHidden && !opening {
                LoopReviewPeekLayer(store: store, peek: store.peek, edge: shownSidebarWidth) { mark in
                    store.section = .reviews
                    if let request = mark.requestId { store.reviews.choose(request: request) } else { store.reviews.choose(folder: mark.directoryId) }
                }
            }
            // A source's share dialog, over the whole window.
            if let source = store.sharing {
                LoopShareFlow(store: store, source: source)
                    .equatable()
                    .id(source.id)
                    .transition(.opacity)
            }
            if store.stage != .home {
                LoopOpening(store: store, actions: actions)
            }
        }
        // Everything runs up under the window's buttons, the opening card's dim included.
        .ignoresSafeArea()
        // Where the sidebar's review buttons say they sit, for their card to come out beside them.
        .coordinateSpace(name: LoopReviewPeek.space)
        .loopDark()
        .frame(minWidth: 860, minHeight: 520)
        .background { shortcuts }
        // A width kept from before the sidebar's least grew is set back to the usual, so dragging starts from it.
        .onAppear { if sidebarWidth < Self.sidebarWidths.lowerBound { sidebarWidth = Self.sidebarWidth } }
        .alert("Something Didn\u{2019}t Work", isPresented: Binding(get: { store.actionError != nil },
                                                                 set: { if !$0 { store.actionError = nil } })) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(store.actionError ?? "")
        }
    }

    /// The window as Up's and Orca's: the sidebar a column of Liquid Glass from
    /// top to bottom with the desktop showing through, and the page flush
    /// beside it on near black, its title row starting with the sidebar button.
    private var library: some View {
        HStack(spacing: 0) {
            if !store.sidebarHidden {
                LoopSidebar(store: store, reviews: store.reviews, actions: actions, search: $searchFocused)
                    .frame(width: shownSidebarWidth)
                    .transition(.move(edge: .leading))
                LoopColumnDivider(width: $sidebarWidth, range: Self.sidebarWidths, showsLine: false)
            }
            VStack(spacing: 0) {
                // Above the page: a page's scroll view reaches up under this row
                // (it extends into the window's title bar area), and would
                // otherwise take the bell's clicks.
                LoopTitleRow(store: store, leading: store.sidebarHidden ? Self.windowButtons : 0,
                             sidebarHidden: store.sidebarHidden, toggleSidebar: toggleSidebar,
                             terminalOpen: terminalOpen, toggleTerminal: toggleTerminal)
                    .zIndex(1)
                page
            }
            .background(LoopTheme.surface)
            // The lasso shell beside the page, its width the person's to drag.
            if terminalOpen {
                LoopColumnDivider(width: $terminalWidth, range: Self.terminalWidths, leftward: true)
                LoopTerminalPane(session: store.terminal, close: toggleTerminal)
                    .frame(width: min(max(terminalWidth, Self.terminalWidths.lowerBound), Self.terminalWidths.upperBound))
                    .transition(.move(edge: .trailing))
            }
        }
    }

    private static let terminalWidths = 340.0...960.0

    private func toggleTerminal() {
        withAnimation(.easeInOut(duration: 0.2)) { terminalOpen.toggle() }
    }

    /// The sidebar's width as drawn: a width kept from before the sidebar's least grew opens at the usual width.
    private var shownSidebarWidth: CGFloat {
        sidebarWidth < Self.sidebarWidths.lowerBound ? Self.sidebarWidth : min(sidebarWidth, Self.sidebarWidths.upperBound)
    }

    /// Room the window's buttons and the sidebar button take at the top left.
    private static var windowButtons: CGFloat { LoopGlass.isAvailable ? 84 : 76 }

    /// What the chosen view shows beside the sidebar: sources, directories,
    /// changes, links and review items as pages of one kind of list, and the
    /// network across the whole width.
    @ViewBuilder
    private var page: some View {
        switch store.section ?? .sources {
        case .sources:
            LoopSourcesPage(store: store, actions: actions, directoryId: nil, search: $searchFocused)
        case .directory(let id):
            LoopSourcesPage(store: store, actions: actions, directoryId: id, search: $searchFocused)
        case .network:
            LoopNetworkPane(store: store, actions: actions)
        case .changes:
            LoopActivityPage(store: store, actions: actions, kind: .changes)
        case .links:
            LoopActivityPage(store: store, actions: actions, kind: .links)
        case .review:
            LoopActivityPage(store: store, actions: actions, kind: .review)
        case .reviews:
            LoopReviewPage(store: store, model: store.reviews)
        }
    }

    private func toggleSidebar() {
        withAnimation(.easeInOut(duration: 0.2)) { store.sidebarHidden.toggle() }
    }

    /// Command-F searches, unless code being read has the keyboard: its own
    /// find bar keeps Command-F, as in any text view.
    private func find() {
        if let text = NSApp.keyWindow?.firstResponder as? NSTextView, !text.isFieldEditor {
            let item = NSMenuItem()
            item.tag = Int(NSFindPanelAction.showFindPanel.rawValue)
            text.performFindPanelAction(item)
            return
        }
        // The sources pages put the cursor in their search bar; the other views use the sidebar's field.
        switch store.section ?? .sources {
        case .sources, .directory:
            store.searchRequest += 1
        default:
            if store.sidebarHidden { toggleSidebar() }
            searchFocused = true
        }
    }

    /// Command-1 to Command-6 go to the library views, as Mail's do to its
    /// mailboxes; Control-Command-S hides the sidebar, as in Finder and Mail.
    private var shortcuts: some View {
        ZStack {
            ForEach(Array(Self.shortcuts.enumerated()), id: \.offset) { index, section in
                LoopHiddenShortcut(key: KeyEquivalent(Character("\(index + 1)"))) { store.section = section }
            }
            LoopHiddenShortcut(key: "s", modifiers: [.command, .control], action: toggleSidebar)
            // Control-` shows and hides the lasso terminal, as in code editors.
            LoopHiddenShortcut(key: "`", modifiers: .control, action: toggleTerminal)
            // Command-[ and Command-] go back and forward through the views shown, as the sidebar's arrows do.
            LoopHiddenShortcut(key: "[") { store.goBack() }
            LoopHiddenShortcut(key: "]") { store.goForward() }
            LoopHiddenShortcut(key: "f", action: find)
        }
    }
}

/// A keyboard shortcut with no button of its own on screen.
struct LoopHiddenShortcut: View {
    let key: KeyEquivalent
    var modifiers: EventModifiers = .command
    let action: () -> Void

    var body: some View {
        Button("", action: action)
            .keyboardShortcut(key, modifiers: modifiers)
            .opacity(0).frame(width: 0, height: 0).accessibilityHidden(true)
    }
}

/// Applies the onboarding blur only while active so the home library avoids a permanent offscreen pass.
private struct LoopOpeningBlur: ViewModifier {
    let active: Bool

    @ViewBuilder
    func body(content: Content) -> some View {
        if active {
            content.blur(radius: 14)
        } else {
            content
        }
    }
}
