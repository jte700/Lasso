// The Check a Document window's page: a place to drop a file or folder
// before anything is checked, the report of one file, or a sortable table of
// several, one row per document, a row opening that file's report. The
// store asks the server for the reports; the window's controller chooses
// files and saves PDFs.

import Cocoa
import SwiftUI
import UniformTypeIdentifiers

final class DocumentCheckStore: ObservableObject {
    enum Phase: Equatable {
        case waiting
        case checking(Int)
        case failed(String)
        case done
    }

    @Published var phase: Phase = .waiting
    @Published private(set) var result: DocumentCheckResult?
    /// The report open in place of the table, when several files were checked.
    @Published var opened: DocumentCheckReport?
    @Published var sortOrder: [KeyPathComparator<DocumentCheckReport>] = [KeyPathComparator(\DocumentCheckReport.name)]
    @Published var selection: Set<DocumentCheckReport.ID> = []
    @Published var isTargeted = false

    var serverURL: URL?
    var choose: () -> Void = {}
    var export: (DocumentCheckReport) -> Void = { _ in }
    private var generation = 0

    /// The one report the page shows, or nil while it shows the table.
    var shown: DocumentCheckReport? {
        guard let files = result?.files, phase == .done else { return nil }
        return files.count == 1 ? files[0] : opened
    }

    var hasTable: Bool { (result?.files.count ?? 0) > 1 }

    var rows: [DocumentCheckReport] {
        guard let files = result?.files else { return [] }
        guard let order = sortOrder.first else { return files }
        return DocumentCheckSort.sorted(files, by: Self.column(of: order), ascending: order.order == .forward)
    }

    static func column(of order: KeyPathComparator<DocumentCheckReport>) -> DocumentCheckSort.Column {
        switch order.keyPath {
        case \DocumentCheckReport.signerName: .signer
        case \DocumentCheckReport.aiShare: .aiShare
        case \DocumentCheckReport.noRecordShare: .noRecordShare
        case \DocumentCheckReport.pastedBlocks: .pastedBlocks
        default: .name
        }
    }

    /// Back to the drop zone, as the window is each time it opens; a check still under way is left unanswered.
    func reset() {
        generation += 1
        phase = .waiting
        checkedPaths = []
        reopenPath = nil
        result = nil
        opened = nil
        selection = []
        isTargeted = false
    }

    /// What was checked last, for Refresh.
    private(set) var checkedPaths: [String] = []

    var canRefresh: Bool { phase == .done && !checkedPaths.isEmpty }

    /// Checks the same files again, keeping the report that was open.
    func refresh() {
        let reopen = opened?.path
        check(checkedPaths)
        reopenPath = reopen
    }

    private var reopenPath: String?

    func check(_ paths: [String]) {
        guard !paths.isEmpty else { return }
        checkedPaths = paths
        reopenPath = nil
        guard let serverURL else { phase = .failed("Lasso\u{2019}s server is not running yet. Try again in a moment."); return }
        generation += 1
        let asked = generation
        opened = nil
        selection = []
        phase = .checking(paths.count)
        DocumentCheckClient.check(serverURL: serverURL, paths: paths) { [weak self] outcome in
            guard let self, asked == self.generation else { return }
            switch outcome {
            case .success(let result):
                self.result = result
                if let reopen = self.reopenPath { self.opened = result.files.first { $0.path == reopen } }
                self.reopenPath = nil
                self.phase = result.files.isEmpty ? .failed("There is no document Lasso can read there.") : .done
            case .failure(let error):
                self.phase = .failed(error.message)
            }
        }
    }

    func open(_ ids: Set<DocumentCheckReport.ID>) {
        guard let id = ids.first, let report = result?.files.first(where: { $0.id == id }) else { return }
        opened = report
    }

    /// Reads the file URLs dropped on the page, then checks them.
    func drop(_ providers: [NSItemProvider]) -> Bool {
        let files = providers.filter { $0.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) }
        guard !files.isEmpty else { return false }
        let group = DispatchGroup()
        var urls: [Int: URL] = [:]
        let lock = NSLock()
        for (index, provider) in files.enumerated() {
            group.enter()
            _ = provider.loadObject(ofClass: URL.self) { url, _ in
                if let url { lock.lock(); urls[index] = url; lock.unlock() }
                group.leave()
            }
        }
        group.notify(queue: .main) { [weak self] in
            self?.check(DocumentCheckDrop.paths(urls.keys.sorted().compactMap { urls[$0] }))
        }
        return true
    }
}

struct DocumentCheckRootView: View {
    @ObservedObject var store: DocumentCheckStore

    var body: some View {
        VStack(spacing: 0) {
            header
            Rectangle().fill(LoopLook.line2).frame(height: 1)
            page
                .overlay {
                    // A file held over the window outlines the page in the person's colour.
                    if store.isTargeted {
                        RoundedRectangle(cornerRadius: LoopGlass.panelRadius, style: .continuous)
                            .strokeBorder(Color(nsColor: AIAgentStyle.person), lineWidth: 2)
                            .padding(LoopGlass.panelInset)
                            .allowsHitTesting(false)
                    }
                }
        }
        // The title row runs up under the window's buttons, level with them, as The Loop's does.
        .ignoresSafeArea(.container, edges: .top)
        // One solid ground under the title row and the page, as The Loop's
        // page has: the window has no glass sidebar for a clear one to show.
        .background(LoopLook.page.ignoresSafeArea())
        .onDrop(of: [.fileURL], isTargeted: $store.isTargeted) { store.drop($0) }
        .loopDark()
    }

    private var header: some View {
        HStack(spacing: 10) {
            if store.hasTable, store.opened != nil {
                Button { store.opened = nil } label: { Label("All Documents", systemImage: "chevron.left") }
                    .modifier(LoopNativeButton(prominent: false))
            }
            VStack(alignment: .leading, spacing: 1) {
                Text("Check a Document").font(LoopTheme.titleFont).foregroundStyle(LoopLook.ink)
                Text("Provenance report").font(LoopTheme.captionFont).foregroundStyle(LoopLook.ink3)
            }
            Spacer()
            if let report = store.shown, report.supported {
                Button { store.export(report) } label: { Label("Export PDF", systemImage: "arrow.down.doc") }
                    .modifier(LoopNativeButton(prominent: false))
            }
            if store.canRefresh {
                Button { store.refresh() } label: { Label("Refresh", systemImage: "arrow.clockwise") }
                    .modifier(LoopNativeButton(prominent: false)).help("Check the same documents again")
                    .keyboardShortcut("r", modifiers: .command)
            }
            Button { store.choose() } label: { Label("Choose\u{2026}", systemImage: "folder") }
                .modifier(LoopNativeButton(prominent: store.phase == .waiting))
        }
        .environment(\.loopToolbar, true)
        // As far from the window's buttons as The Loop's title row sits.
        .padding(.leading, LoopGlass.windowButtonsWidth + 12)
        .padding(.trailing, 14)
        .frame(height: LoopTheme.titlebarHeight)
    }

    @ViewBuilder private var page: some View {
        switch store.phase {
        case .waiting:
            DocumentCheckDropZone(choose: { store.choose() })
        case .checking(let count):
            VStack(spacing: 12) {
                ProgressView().controlSize(.regular)
                Text(count == 1 ? "Checking\u{2026}" : "Checking \(count) items\u{2026}")
                    .font(LoopTheme.bodyFont).foregroundStyle(LoopLook.ink2)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        case .failed(let message):
            DocumentCheckDropZone(choose: { store.choose() }, note: message)
        case .done:
            if let report = store.shown {
                ScrollView {
                    // A report opens on what happened to the file when anything did, and
                    // each file starts afresh, not on the tab the last one was left on.
                    DocumentCheckReportView(report: report, tab: report.activity.isEmpty ? .general : .activity)
                        .environment(\.documentCheckServer, store.serverURL)
                        .id(report.id)
                        .padding(24).frame(maxWidth: 860, alignment: .leading)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            } else {
                DocumentCheckTable(store: store)
            }
        }
    }
}

/// Where a file or folder is dropped before anything is checked.
struct DocumentCheckDropZone: View {
    let choose: () -> Void
    var note: String?

    var body: some View {
        VStack(spacing: 14) {
            Image(systemName: "doc.text.magnifyingglass").font(.system(size: 38, weight: .light)).foregroundStyle(LoopLook.sky)
            Text("Drop a document or a folder here").font(LoopLook.font(17, .semibold)).foregroundStyle(LoopLook.ink)
            Text("Lasso reports how much of it each AI, the author and unrecorded text hold, from the record it carries and what the file says of itself. Nothing is sent anywhere.")
                .font(LoopTheme.bodyFont).foregroundStyle(LoopLook.ink2).multilineTextAlignment(.center).frame(maxWidth: 440)
            if let note {
                Text(note).font(LoopTheme.captionFont).foregroundStyle(LoopTheme.warning).multilineTextAlignment(.center).frame(maxWidth: 440)
            }
            Button("Choose a Document\u{2026}", action: choose).modifier(LoopNativeButton(prominent: true))
        }
        .padding(32)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(RoundedRectangle(cornerRadius: 16, style: .continuous)
            .strokeBorder(LoopLook.line, style: StrokeStyle(lineWidth: 1.5, dash: [6, 5])).padding(18))
    }
}

/// The list on the page's own near black, with no grey stripes running down
/// past its last row.
struct DocumentCheckTableGround: ViewModifier {
    func body(content: Content) -> some View {
        if #available(macOS 14.0, *) {
            content.scrollContentBackground(.hidden).alternatingRowBackgrounds(.disabled)
        } else {
            content.scrollContentBackground(.hidden)
        }
    }
}

/// Several files, one row each, sorted by any column; a row opens its file's report.
struct DocumentCheckTable: View {
    @ObservedObject var store: DocumentCheckStore

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(store.result?.tableNote ?? "").font(LoopTheme.captionFont).foregroundStyle(LoopLook.ink3)
                Spacer()
                Button("Show Report") { store.open(store.selection) }
                    .modifier(LoopNativeButton(prominent: false)).disabled(store.selection.isEmpty)
            }
            .padding(.horizontal, 16).padding(.vertical, 10)
            Table(store.rows, selection: $store.selection, sortOrder: $store.sortOrder) {
                TableColumn("Document", value: \.name) { report in
                    VStack(alignment: .leading, spacing: 1) {
                        Text(report.name).font(LoopTheme.bodyFont).lineLimit(1).truncationMode(.middle)
                        if !report.supported || report.isMissing {
                            Text(report.summary).font(LoopLook.font(11)).foregroundStyle(LoopLook.ink3).lineLimit(1)
                        }
                    }
                }
                TableColumn("Signed by", value: \.signerName) { report in
                    Text(report.signerName).foregroundStyle(report.signer.state == .invalid ? LoopTheme.warning : LoopLook.ink2)
                }
                .width(min: 90, ideal: 120)
                TableColumn("AI", value: \.aiShare) { report in share(report.aiShare, report) }.width(min: 56, ideal: 70)
                TableColumn("No record", value: \.noRecordShare) { report in share(report.noRecordShare, report) }.width(min: 70, ideal: 84)
                TableColumn("Pasted blocks", value: \.pastedBlocks) { report in
                    Text(report.supported ? "\(report.pastedBlocks)" : "\u{2013}").monospacedDigit().foregroundStyle(LoopLook.ink2)
                }
                .width(min: 80, ideal: 96)
                TableColumn("Shares") { report in
                    DocumentCheckBar(shares: report.shares, track: LoopLook.line, height: 8)
                }
                .width(min: 90, ideal: 160)
            }
            .contextMenu(forSelectionType: DocumentCheckReport.ID.self) { ids in
                Button("Show Report") { store.open(ids) }.disabled(ids.isEmpty)
            } primaryAction: { ids in
                store.open(ids)
            }
            .modifier(DocumentCheckTableGround())
        }
    }

    private func share(_ value: Double, _ report: DocumentCheckReport) -> some View {
        Text(report.supported && !report.isMissing ? DocumentCheckReport.percent(value) : "\u{2013}")
            .monospacedDigit().foregroundStyle(LoopLook.ink2)
    }
}
