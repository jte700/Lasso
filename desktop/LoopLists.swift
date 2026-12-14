// Pieces the Loop's lists share: a file's right-click menu, and the button
// that copies a link. The lists themselves are in LoopListTable.swift.

import Cocoa
import SwiftUI

/// The right-click and card menu of a file, wherever it is listed.
/// Avoids synchronous LaunchServices / `getxattr` / disk reads inside SwiftUI `body`
/// (editor alternatives are still resolved asynchronously inside `LoopDetail`).
struct LoopSourceMenu: View {
    let store: LoopStore
    let source: LoopSource

    var body: some View {
        Button("Open") {
            if let url = store.localURL(for: source) { NSWorkspace.shared.open(url) }
        }
        if source.canShareLink { Button("Share\u{2026}") { store.sharing = source } }
        Button("Request Review\u{2026}") { store.requestReview(source) }
        Divider()
        Button("Show in Finder") {
            if let url = store.localURL(for: source) { NSWorkspace.shared.activateFileViewerSelecting([url]) }
        }
        Button("Copy Path") {
            if let url = store.localURL(for: source) { store.copy(url.path) }
        }
    }
}

/// Copies a link, and shows a tick for a moment so the copy is seen to land.
struct LoopCopyButton: View {
    let copy: () -> Void
    @State private var copied = false
    private static let tickDuration: TimeInterval = 1.5

    var body: some View {
        Button {
            copy()
            copied = true
            DispatchQueue.main.asyncAfter(deadline: .now() + Self.tickDuration) { copied = false }
        } label: {
            if copied {
                Image(systemName: "checkmark").foregroundStyle(.green)
            } else {
                Image(systemName: "doc.on.doc")
            }
        }
        .buttonStyle(LoopIconButtonStyle(size: 24))
        .help(copied ? "Copied" : "Copy Link")
        .accessibilityLabel(copied ? "Copied" : "Copy Link")
    }
}
