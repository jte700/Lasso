// The Check a Document window, opened from the menu bar panel or by dropping
// a file or folder on Lasso's menu bar icon. Like The Loop, it gives Lasso a
// Dock icon while it is open. Its one-file report saves as a PDF on white
// US Letter paper, pages breaking between passages.

import Cocoa
import SwiftUI
import UniformTypeIdentifiers

final class DocumentCheckWindowController: NSWindowController, NSWindowDelegate {
    static let title = "Check a Document"
    private static let autosaveName = "LassoDocumentCheck"

    let store = DocumentCheckStore()
    var onClose: (() -> Void)?

    var isVisible: Bool { window?.isVisible == true }

    init() {
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 900, height: 660),
                              styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                              backing: .buffered, defer: false)
        window.title = Self.title
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.titlebarSeparatorStyle = .none
        window.isReleasedWhenClosed = false
        window.minSize = NSSize(width: 640, height: 460)
        window.tabbingMode = .disallowed
        LoopGlass.prepare(window)
        // Solid, unlike The Loop's: nothing here is glass for the desktop to show through.
        window.isOpaque = true
        window.backgroundColor = LoopLook.nsPage
        window.appearance = NSAppearance(named: .darkAqua)
        super.init(window: window)
        window.delegate = self
        let hosting = NSHostingController(rootView: DocumentCheckRootView(store: store))
        hosting.sizingOptions = []
        window.contentViewController = hosting
        window.setContentSize(NSSize(width: 900, height: 660))
        window.setFrameAutosaveName(Self.autosaveName)
        store.choose = { [weak self] in self?.choose() }
        store.export = { [weak self] report in self?.export(report) }
    }

    required init?(coder: NSCoder) { nil }

    /// Opens the window, checking `paths` when given.
    func show(paths: [String] = [], serverURL: URL?) {
        store.serverURL = serverURL
        // Closing it cleared the last report, so it opens on the drop zone unless something was dropped.
        if let window, !window.isVisible, !window.setFrameUsingName(Self.autosaveName) { window.center() }
        NSApp.activate(ignoringOtherApps: true)
        showWindow(nil)
        window?.makeKeyAndOrderFront(nil)
        store.check(paths)
    }

    func windowWillClose(_ notification: Notification) {
        store.reset()
        onClose?()
    }

    private func choose() {
        guard let window else { return }
        let panel = NSOpenPanel()
        panel.canChooseFiles = true
        panel.canChooseDirectories = true
        panel.allowsMultipleSelection = true
        panel.prompt = "Check"
        panel.message = "Choose documents, or a folder of them, to check."
        panel.beginSheetModal(for: window) { [weak self] response in
            guard response == .OK else { return }
            self?.store.check(DocumentCheckDrop.paths(panel.urls))
        }
    }

    private func export(_ report: DocumentCheckReport) {
        guard let window else { return }
        let panel = NSSavePanel()
        panel.allowedContentTypes = [.pdf]
        panel.nameFieldStringValue = DocumentCheckDrop.pdfName(for: report)
        panel.canCreateDirectories = true
        panel.beginSheetModal(for: window) { response in
            guard response == .OK, let url = panel.url else { return }
            if !DocumentCheckPDF.write(report, to: url) {
                let alert = NSAlert()
                alert.messageText = "The report could not be saved"
                alert.informativeText = "Lasso could not write \(url.lastPathComponent). Check that the folder can be written to."
                alert.alertStyle = .warning
                alert.beginSheetModal(for: window)
            }
        }
    }
}

// MARK: The PDF

@MainActor
enum DocumentCheckPDF {
    /// US Letter, in points, the margin round each page, and the room between blocks.
    static let page = CGSize(width: 612, height: 792)
    static let margin: CGFloat = 40
    static let gap: CGFloat = 12

    /// Writes the report as a PDF on white paper, a page breaking only
    /// between the summary and the passages; whether it was written.
    @discardableResult
    static func write(_ report: DocumentCheckReport, to url: URL) -> Bool {
        let width = page.width - margin * 2
        var mediaBox = CGRect(origin: .zero, size: page)
        guard let context = CGContext(url as CFURL, mediaBox: &mediaBox,
                                      [kCGPDFContextTitle as String: "Provenance report: \(report.name)",
                                       kCGPDFContextCreator as String: "Lasso"] as CFDictionary) else { return false }
        let blocks: [AnyView] = [AnyView(DocumentCheckReportView(report: report, palette: .paper, printed: true, showsPassages: false))]
            + report.passages.map { AnyView(DocumentCheckPassageRow(passage: $0, palette: .paper).environment(\.colorScheme, .light)) }
            + activityBlocks(report)
        let room = page.height - margin * 2
        var used: CGFloat = 0
        var open = false
        for block in blocks {
            let renderer = ImageRenderer(content: block.frame(width: width, alignment: .leading))
            renderer.proposedSize = ProposedViewSize(width: width, height: nil)
            renderer.render { size, draw in
                if open, used > 0, used + size.height > room {
                    context.endPDFPage()
                    open = false
                }
                if !open {
                    context.beginPDFPage(nil)
                    context.setFillColor(NSColor.white.cgColor)
                    context.fill(mediaBox)
                    open = true
                    used = 0
                }
                context.saveGState()
                context.clip(to: CGRect(x: margin, y: margin, width: width, height: room))
                context.translateBy(x: margin, y: margin + room - used - size.height)
                draw(context)
                context.restoreGState()
                used += size.height + gap
            }
        }
        if open { context.endPDFPage() }
        context.closePDF()
        return true
    }

    /// The activity after the passages, each event on its own so a page breaks between them, its details shown.
    static func activityBlocks(_ report: DocumentCheckReport) -> [AnyView] {
        let palette = DocumentCheckPalette.paper
        let heading = VStack(alignment: .leading, spacing: 8) {
            Text("Activity").font(LoopLook.font(13, .medium)).foregroundStyle(palette.ink)
            Rectangle().fill(palette.line).frame(height: 1)
        }
        .padding(.top, 14)
        let events = report.activity.enumerated().map { index, event in
            AnyView(DocumentCheckEventRow(event: event, palette: palette, last: index == report.activity.count - 1, open: true)
                .environment(\.colorScheme, .light))
        }
        let note = report.activityNote.map { [AnyView(Text($0).font(LoopLook.font(12)).foregroundStyle(palette.faint))] } ?? []
        return [AnyView(heading)] + events + note
    }
}

// MARK: Dropping on the menu bar icon

/// Takes files and folders dropped on Lasso's menu bar icon, through the
/// icon's window, which hands a drag to its delegate.
final class StatusItemDrop: NSObject, NSWindowDelegate, NSDraggingDestination {
    private weak var button: NSStatusBarButton?
    private let received: ([String]) -> Void

    init(button: NSStatusBarButton, received: @escaping ([String]) -> Void) {
        self.button = button
        self.received = received
        super.init()
        button.window?.registerForDraggedTypes([.fileURL])
        button.window?.delegate = self
    }

    private func paths(_ sender: NSDraggingInfo) -> [String] {
        let urls = sender.draggingPasteboard.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL]
        return DocumentCheckDrop.paths(urls ?? [])
    }

    func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
        guard !paths(sender).isEmpty else { return [] }
        button?.highlight(true)
        return .copy
    }

    func draggingExited(_ sender: NSDraggingInfo?) { button?.highlight(false) }

    func prepareForDragOperation(_ sender: NSDraggingInfo) -> Bool { !paths(sender).isEmpty }

    func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        button?.highlight(false)
        let dropped = paths(sender)
        guard !dropped.isEmpty else { return false }
        received(dropped)
        return true
    }
}
