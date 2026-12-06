// The Loop's window. Like Settings, it gives Lasso a Dock icon and menu bar
// while it is open, and Lasso goes back to the menu bar when it closes.

import Cocoa
import SwiftUI

final class LoopWindowController: NSWindowController, NSWindowDelegate {
    static let title = Loop.title
    private static let autosaveName = "LassoLoop"

    let store: LoopStore
    var onClose: (() -> Void)?

    var isVisible: Bool { window?.isVisible == true }

    init(actions: LoopActions, store: LoopStore = LoopStore()) {
        self.store = store
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1240, height: 780),
                              styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                              backing: .buffered, defer: false)
        // The title names the window in the Window menu and to VoiceOver; the
        // sidebar shows it. The columns run to the top edge, under the window's
        // buttons, and their headers move the window as a title bar would.
        window.title = Self.title
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.titlebarSeparatorStyle = .none
        window.backgroundColor = LoopTheme.nsSurface
        window.isReleasedWhenClosed = false
        window.minSize = NSSize(width: 860, height: 520)
        window.tabbingMode = .disallowed
        LoopGlass.prepare(window)
        // The Loop is dark whatever the Mac is set to.
        window.appearance = NSAppearance(named: .darkAqua)
        super.init(window: window)
        // Before the content: the window keeps the first undo manager anything
        // asks it for, and SwiftUI asks while the content is set up.
        window.delegate = self
        let hosting = NSHostingController(rootView: LoopRootView(store: store, actions: actions))
        // The window keeps the size people give it, not the content's ideal size.
        hosting.sizingOptions = []
        window.contentViewController = hosting
        // The window opens with no field taking the keyboard, as Finder's do;
        // left alone, AppKit would give it to the search field.
        window.initialFirstResponder = hosting.view
        window.setContentSize(NSSize(width: 1240, height: 780))
        window.setFrameAutosaveName(Self.autosaveName)
    }

    required init?(coder: NSCoder) { nil }

    /// Opens the window, on `section` when given, reading the library afresh.
    func show(section: LoopStore.Section? = nil, serverURL: URL?) {
        store.serverURL = serverURL
        if let section { store.section = section }
        // Opened afresh the first time ever, the window starts with its tour,
        // the Begin card and the directories. After that it opens straight to
        // the library, after a restart or an update too. Sent to a particular
        // view, or already open, it goes straight there.
        if section == nil, window?.isVisible != true {
            store.tourStep = 0
            setStage(Self.openingStage(tourFinished: LoopTour.finished()))
        } else if section != nil {
            setStage(.home)
        }
        place()
        store.startRefreshing()
        NSApp.activate(ignoringOtherApps: true)
        showWindow(nil)
        window?.makeKeyAndOrderFront(nil)
    }

    /// Builds the window and reads the library without showing it, so the
    /// first opening after Lasso starts finds both ready instead of making
    /// the window, laying it out and drawing the library while the person waits.
    func prepare(serverURL: URL) {
        guard window?.isVisible != true, !store.hasLoaded else { return }
        store.serverURL = serverURL
        setStage(Self.openingStage(tourFinished: LoopTour.finished()))
        place()
        store.reload { [weak self] in
            guard let self, self.window?.isVisible != true else { return }
            // Laid out now, at the size it will open at, rather than when it is shown.
            self.window?.contentView?.layoutSubtreeIfNeeded()
        }
    }

    /// A hidden window takes the frame it was last left at, or the middle of the screen.
    private func place() {
        if let window, !window.isVisible, !window.setFrameUsingName(Self.autosaveName) { window.center() }
    }

    /// Set only when it changes: every set redraws the whole window.
    private func setStage(_ stage: LoopStore.Stage) {
        if store.stage != stage { store.stage = stage }
    }

    /// Where a window opened afresh starts: the first-time opening (tour,
    /// Begin, directories) until the tour has been seen, then the library.
    static func openingStage(tourFinished: Bool) -> LoopStore.Stage {
        tourFinished ? .home : .tour
    }

    func windowWillReturnUndoManager(_ window: NSWindow) -> UndoManager? { store.undoManager }

    func windowWillClose(_ notification: Notification) {
        store.stopRefreshing()
        // The lasso shell keeps running, so the terminal pane finds it again when the window comes back.
        onClose?()
    }
}
