// When a tip shows, and the panel it shows in. The panel never takes focus,
// so the person goes on typing in their own app with it open; Escape or its
// button closes it, and so does doing what it teaches. Each tip shows once
// (FeatureTips.swift) until Settings' Show Tips Again.

import Cocoa
import SwiftUI

final class FeatureTipController {
    static let shared = FeatureTipController()

    /// Set by the app once it has launched; scratch runners and tests show no tips.
    var isActive = false
    /// Lasso's icon in the menu bar, which the first tip opens under.
    var iconFrame: () -> CGRect? = { nil }
    /// The person's own writers and folders, for the demos.
    var cast: () -> FeatureTipCast = { FeatureTipCast() }

    private var ledger = FeatureTipLedger()
    private let model = FeatureTipModel()
    private var panel: NSPanel?
    private(set) var showing: FeatureTip?

    private init() {
        LassoTransientUI.shared.register(self, isOpen: { [weak self] in self?.showing != nil },
                                         dismiss: { [weak self] in self?.close() })
    }

    func wouldShow(_ tip: FeatureTip) -> Bool { isActive && showing == nil && ledger.offers(tip) }

    // MARK: The moments

    /// The first reading of the library since tips began: what the person
    /// already uses is not taught to them.
    func begin(acceptedBefore: Bool, writerChosen: Bool) {
        guard isActive, ledger.isFresh else { return }
        ledger.begin(knowing: (acceptedBefore ? [.typing] : []) + (writerChosen ? [.writer] : []))
    }

    /// Suggestions are on and a folder is ready: how they work, under Lasso's icon.
    func suggestionsAreOn() {
        guard wouldShow(.typing) else { return }
        show(.typing) { size, visible in
            self.iconFrame().map { FeatureTipPlacement.under(icon: $0, size: size, visible: visible) }
        }
    }

    /// The person paused after typing: writing with AI, beside the words. Both
    /// in AppKit coordinates; `card` is where the suggestion card would open.
    func pausedWriting(caret: CGRect, card: CGRect) {
        guard wouldShow(.writer) else { return }
        show(.writer, near: caret) { size, visible in
            FeatureTipPlacement.beside(caret: caret, card: card, size: size, visible: visible)
        }
    }

    /// A directory or app was switched from the menu: ⌥Tab, beside the menu.
    func switchedFromMenu(_ menu: CGRect?) {
        guard wouldShow(.folders) else { return }
        show(.folders, near: menu) { size, visible in
            menu.map { FeatureTipPlacement.beside(menu: $0, size: size, visible: visible) }
        }
    }

    /// The Loop was opened with a click: its shortcut, in the corner.
    func openedLoopByHand() {
        guard wouldShow(.loop) else { return }
        show(.loop) { _, _ in nil }
    }

    /// The person did what a tip teaches: it has nothing left to say.
    func learned(_ tip: FeatureTip) {
        guard isActive else { return }
        ledger.markSeen(tip)
        guard showing == tip else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [weak self] in
            if self?.showing == tip { self?.close() }
        }
    }

    /// Settings' Show Tips Again: the first now, the rest at their moments.
    func showAgain() {
        close()
        ledger.reset()
        suggestionsAreOn()
    }

    // MARK: The panel

    /// `place` gives the card's frame for its size and the screen, or nil for the top corner.
    private func show(_ tip: FeatureTip, near anchor: CGRect? = nil, place: (CGSize, CGRect) -> CGRect?) {
        let anchor = anchor ?? iconFrame()
        let screen = anchor.flatMap { anchor in NSScreen.screens.first { $0.frame.intersects(anchor) } } ?? NSScreen.main
        guard let visible = screen?.visibleFrame else { return }
        let size = CGSize(width: FeatureTipCard.width, height: FeatureTipCard.height)
        let card = place(size, visible) ?? FeatureTipPlacement.corner(size: size, visible: visible)
        ledger.markSeen(tip)
        showing = tip
        model.cast = cast()
        model.tip = tip
        model.index = 0
        model.start = Date()
        model.isIn = false
        let panel = existingPanel()
        panel.setFrame(card.insetBy(dx: -FeatureTipCard.margin, dy: -FeatureTipCard.margin), display: true)
        panel.orderFrontRegardless()
        DispatchQueue.main.async { [model] in
            withAnimation(.spring(response: 0.46, dampingFraction: 0.72)) { model.isIn = true }
        }
        NSAccessibility.post(element: NSApp as Any, notification: .announcementRequested, userInfo: [
            .announcement: "Lasso tip. \(model.page.title). \(model.page.body)",
            .priority: NSAccessibilityPriorityLevel.medium.rawValue])
    }

    private func turnPage() {
        guard !model.isLast else { return close() }
        withAnimation(.easeOut(duration: 0.25)) {
            model.index += 1
            model.start = Date()
        }
    }

    func close() {
        guard showing != nil else { return }
        showing = nil
        ledger.closedAt = Date()
        withAnimation(.easeIn(duration: 0.16)) { model.isIn = false }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { [weak self] in
            guard let self, self.showing == nil else { return }
            // Let go of, so the fur is not drawn while nothing shows it.
            self.panel?.orderOut(nil)
            self.panel = nil
        }
    }

    private func existingPanel() -> NSPanel {
        if let panel { return panel }
        let created = NSPanel(contentRect: CGRect(origin: .zero, size: FeatureTipCard.panelSize),
                              styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        // Under the suggestion card and the switcher, so neither is ever hidden by a tip about it.
        created.level = .statusBar
        created.isOpaque = false
        created.backgroundColor = .clear
        // The card draws its own: the window's would be worked out from the fur every frame.
        created.hasShadow = false
        created.hidesOnDeactivate = false
        created.isReleasedWhenClosed = false
        created.isMovableByWindowBackground = true
        created.collectionBehavior = [.canJoinAllSpaces, .stationary, .fullScreenAuxiliary]
        let hosting = FeatureTipHostingView(rootView: FeatureTipCard(
            model: model, done: { [weak self] in self?.close() }, next: { [weak self] in self?.turnPage() }))
        hosting.frame = CGRect(origin: .zero, size: FeatureTipCard.panelSize)
        created.contentView = hosting
        panel = created
        return created
    }
}

/// The first click reaches the button, though the panel never has focus.
private final class FeatureTipHostingView: NSHostingView<FeatureTipCard> {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}
