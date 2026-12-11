// A file in a review with no changes to show line by line, cell by cell or
// value by value (one asked to be looked at, one no one edited, a drawing
// whose values held, a renamed file) is shown whole, in the viewer The
// Loop's file drawer uses: a STEP model turns, DXF, IFC and LandXML plans
// pan and zoom, LandXML without coordinates lists its property tables, a
// native CAD file shows its export from the same folder, decks show their
// slides, and anything else opens in Quick Look.

import SwiftUI

struct LoopReviewWholeFile: View {
    @ObservedObject var store: LoopStore
    let source: LoopSource
    /// What happened to the file, said above it.
    let caption: String
    @State private var file: Result<URL, Error>?
    @State private var citedCell: LoopCellPlace?

    static let height: CGFloat = 520

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(caption).font(LoopLook.font(13.5)).foregroundStyle(LoopLook.ink2)
                .padding(.horizontal, 28).padding(.top, 16).padding(.bottom, 12)
            shown
                .frame(maxWidth: .infinity)
                .frame(height: Self.height)
                .background(LoopLook.raise.opacity(0.4))
                .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(LoopLook.line2))
                .padding(.horizontal, 20).padding(.bottom, 20)
        }
        .onAppear { store.resolveFile(source) { file = $0 } }
    }

    @ViewBuilder private var shown: some View {
        switch file {
        case .none:
            ProgressView().controlSize(.small).frame(maxWidth: .infinity, maxHeight: .infinity)
        case .failure(let error):
            Text(error.localizedDescription).font(LoopLook.font(13.5)).foregroundStyle(LoopLook.ink3)
                .multilineTextAlignment(.center).padding(24).frame(maxWidth: .infinity, maxHeight: .infinity)
        case .success(let url):
            LoopFileViewer(store: store, source: source, url: url, citedCell: $citedCell)
        }
    }

    /// The file a review tab is about, as the library lists it; nil for one removed from the folder.
    static func source(for view: LoopReviewFileView, directoryId: String, store: LoopStore) -> LoopSource? {
        guard view.change != "removed" else { return nil }
        if let listed = store.source(view.fileId), listed.path == view.path {
            if let hash = view.contentHash, hash != listed.contentHash {
                return LoopSource(id: listed.id, directoryId: listed.directoryId, path: listed.path, name: listed.name,
                                  kind: listed.kind, size: view.size.after ?? listed.size, contentHash: hash,
                                  modifiedAt: listed.modifiedAt, createdAt: listed.createdAt, lastUsedAt: listed.lastUsedAt,
                                  counts: listed.counts, activeShares: listed.activeShares, activity: listed.activity,
                                  fileType: listed.fileType ?? view.fileType, shareable: listed.shareable)
            }
            return listed
        }
        // A library too large to list whole may leave the file out; the review knows enough to show it.
        let name = (view.path as NSString).lastPathComponent
        return LoopSource(id: view.fileId ?? view.path, directoryId: directoryId, path: view.path, name: name,
                          kind: view.fileType ?? "file", size: view.size.after ?? 0, contentHash: view.contentHash,
                          modifiedAt: nil, createdAt: nil, lastUsedAt: nil, counts: .none, activeShares: 0, activity: 0,
                          fileType: view.fileType, shareable: false)
    }
}
