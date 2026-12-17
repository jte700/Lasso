// The tip about writing with AI comes while the person is writing: at a
// pause, beside their words, when nothing else of Lasso's is showing there.

import Cocoa

extension GlobalAssistant {
    /// How long the keys rest before it counts as a pause.
    private static let writingPause: TimeInterval = 1.4
    /// Roughly the suggestion card with a preview, which the tip leaves room for.
    private static let cardRoom = CGSize(width: 480, height: 320)

    /// A field was read after a key. Costs nothing once the tip has been seen.
    func noteWritingForTips(in captured: CaretContext) {
        tipPause?.cancel()
        tipPause = nil
        guard FeatureTipController.shared.wouldShow(.writer), !isDictating else { return }
        let pause = DispatchWorkItem { [weak self] in self?.offerWriterTip(in: captured) }
        tipPause = pause
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.writingPause, execute: pause)
    }

    private func offerWriterTip(in captured: CaretContext) {
        tipPause = nil
        guard let serverURL, mayShowWriterTip(in: captured) else { return }
        // Only on a Mac with an AI to write with.
        WriterStream.installed(serverURL: serverURL) { [weak self] installed in
            guard let self, let installed, !installed.isEmpty else { return }
            self.writer.choice.offer(installed: installed)
            guard self.writer.choice.entries.count > 1, self.mayShowWriterTip(in: captured) else { return }
            guard let caret = (self.popupCaret ?? captured.caretRect).map(CaretLine.line) else { return }
            let primary = NSScreen.screens.first { $0.frame.origin == .zero } ?? NSScreen.screens.first
            let place = HostGeometryConverter.toAppKit(caret, primaryHeight: primary?.frame.maxY ?? 0)
            let screen = NSScreen.screens.first { $0.frame.intersects(place.insetBy(dx: -1, dy: -1)) } ?? NSScreen.main
            let card = CaretCardPlacement.beside(caret: place, size: Self.cardRoom, visible: screen?.visibleFrame).frame
            FeatureTipController.shared.pausedWriting(caret: place, card: card)
        }
    }

    /// The same field is still in front, and no card, pill or switcher of Lasso's is up.
    private func mayShowWriterTip(in captured: CaretContext) -> Bool {
        guard isEnabled, tipPause == nil, panel?.isVisible != true, writer.session == nil, writer.offered == nil,
              !WriterPillController.shared.isShown, !ScopeSwitcherController.shared.isOpen, !isDictating,
              let context, CFEqual(context.element, captured.element) else { return false }
        return Self.bundleID(owning: captured.element) == Self.frontmostBundleID
    }

    /// The person's own writers and folders, for the tips' demos.
    var tipCast: FeatureTipCast {
        FeatureTipCast(writers: writer.choice.entries.filter { $0.id != nil },
                       folders: sourceScope.entries.filter { $0.projectId != nil })
    }
}
