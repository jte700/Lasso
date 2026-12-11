// A drawing or model in a review, shown with its live visual preview (plan,
// property tables, or 3D model) above the parts a note or edit can be left on:
// each value the file states (a parcel's area, a room's floor area, a label,
// a part's name) with what it reads now. Hovering a part offers Suggest edit
// and +; double-clicking opens Suggest edit directly. Accepting a suggested
// change writes it into the file, and both the preview and list reload at once.

import AppKit
import SwiftUI

/// Precomputed list of parts, pre-lowercased search text, and grouped threads so
/// scrolling, hovering, opening a composer, or typing a filter never re-walks or
/// re-lowercases thousands of CAD properties on every redraw.
struct LoopReviewPartsIndex {
    struct Entry: Identifiable {
        let part: LoopReviewFileView.Part
        let haystack: String
        let changed: Bool
        var id: String { part.objectId }
    }

    let stamp: String
    let ordered: [Entry]
    let threadsByObject: [String: [LoopReviewThread]]

    static let empty = LoopReviewPartsIndex(stamp: "", ordered: [], threadsByObject: [:])

    static func stamp(for file: LoopReviewFileView) -> String {
        let spots = file.spots?.count ?? 0
        let values = file.values?.count ?? 0
        let threadSummary = file.threads.map { "\($0.id):\($0.state):\($0.comments.count)" }.joined(separator: ",")
        return "\(file.path)|\(file.contentHash ?? "")|\(spots)|\(values)|\(threadSummary)"
    }

    static func build(from file: LoopReviewFileView) -> LoopReviewPartsIndex {
        let stamp = Self.stamp(for: file)
        var byObject: [String: [LoopReviewThread]] = [:]
        var noted = Set<String>()
        for thread in file.threads {
            if let oid = thread.position?.objectId {
                byObject[oid, default: []].append(thread)
                noted.insert(oid)
            }
        }
        let changed = Set((file.values ?? []).compactMap(\.objectId))
        let raw = file.spots ?? []
        let concrete = raw.filter { $0.spot != nil || noted.contains($0.objectId) }
        let parts = concrete.isEmpty ? raw : concrete
        // Noted and changed values first, then those a suggestion can change, then those that take notes only.
        let priority = noted.union(changed)
        var first: [Entry] = []
        var editable: [Entry] = []
        var noteOnly: [Entry] = []
        for part in parts {
            let haystack = [part.label, part.value, part.place].compactMap { $0 }.joined(separator: " ").lowercased()
            let entry = Entry(part: part, haystack: haystack, changed: changed.contains(part.objectId))
            if priority.contains(part.objectId) { first.append(entry) }
            else if part.editable == false { noteOnly.append(entry) }
            else { editable.append(entry) }
        }
        return LoopReviewPartsIndex(stamp: stamp, ordered: first + editable + noteOnly, threadsByObject: byObject)
    }

    func matching(_ filter: String) -> [Entry] {
        let words = filter.lowercased().split(whereSeparator: \.isWhitespace)
        guard !words.isEmpty else { return ordered }
        return ordered.filter { entry in words.allSatisfy { entry.haystack.contains($0) } }
    }
}

struct LoopReviewPartsBody: View {
    @ObservedObject var model: LoopReviewModel
    let store: LoopStore
    let file: LoopReviewFileView
    var source: LoopSource? = nil
    @Binding var composing: LoopReviewPlace?
    let send: (LoopReviewPlace, String, String?) -> Void

    @State private var filter = ""
    /// Parts shown initially and added per "Show more" step, so 3,000+ IFC properties never flood the scroll view at once.
    private static let initialShown = 60
    private static let pageStep = 100

    @State private var limit = initialShown
    @State private var showPreview = true
    @State private var index: LoopReviewPartsIndex = .empty
    @State private var filtered: [LoopReviewPartsIndex.Entry] = []

    private var composingObjectId: String? { composing?.anchor["objectId"] as? String }
    private var fileStamp: String { LoopReviewPartsIndex.stamp(for: file) }

    var body: some View {
        let entries = index.stamp == fileStamp ? filtered : []
        let visible = entries.prefix(limit)
        let activeId = composingObjectId
        VStack(spacing: 0) {
            if let source, showPreview {
                LoopReviewCADPreview(store: store, source: source, version: file.contentHash ?? "")
            }
            header(total: index.ordered.count, shownCount: entries.count)
            LazyVStack(spacing: 0) {
                ForEach(visible) { entry in
                    let part = entry.part
                    let isComposing = activeId == part.objectId
                    LoopReviewPartRow(
                        part: part,
                        writable: file.writable && part.editable != false,
                        noteOnly: file.writable && part.editable == false,
                        changed: entry.changed,
                        composing: isComposing,
                        suggestEdit: { openComposer(for: part, suggestFirst: true) },
                        comment: { openComposer(for: part, suggestFirst: false) }
                    )
                    .equatable()
                    let here = index.threadsByObject[part.objectId] ?? []
                    if !here.isEmpty || isComposing {
                        LoopReviewPinned(model: model, store: store, file: file, threads: here,
                                         place: place(part, suggestFirst: false),
                                         composing: $composing, send: send)
                    }
                }
                if entries.count > limit {
                    let remaining = entries.count - limit
                    let step = min(Self.pageStep, remaining)
                    HStack(spacing: 16) {
                        Button("Show \(step.formatted()) more (\(remaining.formatted()) left)") {
                            limit += Self.pageStep
                        }
                        .buttonStyle(.plain).font(LoopLook.font(12.5, .medium)).foregroundStyle(LoopLook.sky)
                        if remaining <= 250 {
                            Button("Show all \(entries.count.formatted())") { limit = entries.count }
                                .buttonStyle(.plain).font(LoopLook.font(12.5)).foregroundStyle(LoopLook.ink3)
                        }
                        Spacer(minLength: 0)
                    }
                    .padding(.horizontal, 32).frame(maxWidth: .infinity, minHeight: 40, alignment: .leading)
                }
            }
        }
        .onAppear { rebuildIndex() }
        .onChange(of: fileStamp) { _ in rebuildIndex() }
        .onChange(of: filter) { query in
            limit = Self.initialShown
            filtered = index.matching(query)
        }
    }

    private func rebuildIndex() {
        let built = LoopReviewPartsIndex.build(from: file)
        index = built
        filtered = built.matching(filter)
    }

    private func openComposer(for part: LoopReviewFileView.Part, suggestFirst: Bool) {
        let target = place(part, suggestFirst: suggestFirst)
        withAnimation(.spring(response: 0.35, dampingFraction: 0.88)) { composing = target }
    }

    private func header(total: Int, shownCount: Int) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline, spacing: 12) {
                Text(file.writable ? "Double-click a value, or choose Suggest edit, to change it. Accepting writes it into the file. Values worked out from the geometry take notes only."
                     : "Leave a note on a value.")
                    .font(LoopLook.font(13)).foregroundStyle(LoopLook.ink3)
                Spacer(minLength: 8)
                if source != nil {
                    Button {
                        withAnimation(.spring(response: 0.35, dampingFraction: 0.86)) { showPreview.toggle() }
                    } label: {
                        HStack(spacing: 5) {
                            Image(systemName: showPreview ? "eye.slash" : "eye").font(.system(size: 11))
                            Text(showPreview ? "Hide preview" : "Show preview").font(LoopLook.font(12.5))
                        }
                        .foregroundStyle(LoopLook.ink2)
                        .padding(.horizontal, 10).frame(height: 26)
                        .background(Capsule().fill(LoopLook.raise.opacity(0.8)))
                    }
                    .buttonStyle(.plain)
                }
            }
            HStack(spacing: 10) {
                HStack(spacing: 8) {
                    Image(systemName: "magnifyingglass").font(.system(size: 11)).foregroundStyle(LoopLook.ink3)
                    TextField("Find a value", text: $filter).textFieldStyle(.plain).font(LoopLook.font(13))
                    if !filter.isEmpty {
                        Button { filter = "" } label: {
                            Image(systemName: "xmark.circle.fill").font(.system(size: 11)).foregroundStyle(LoopLook.ink3)
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(.horizontal, 10).frame(height: 28)
                .background(LoopLook.raise.opacity(0.6), in: RoundedRectangle(cornerRadius: 7, style: .continuous))
                .frame(maxWidth: 320)
                if total > 0 {
                    Text(filter.isEmpty ? "\(total.formatted()) values" : "\(shownCount.formatted()) of \(total.formatted())")
                        .font(LoopLook.font(12)).foregroundStyle(LoopLook.ink3).monospacedDigit()
                }
            }
        }
        .padding(.horizontal, 28).padding(.vertical, 14)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func place(_ part: LoopReviewFileView.Part, suggestFirst: Bool) -> LoopReviewPlace {
        var anchor: [String: Any] = ["kind": "value", "objectId": part.objectId]
        if let place = part.place { anchor["place"] = place }
        if let label = part.label { anchor["label"] = label }
        if let value = part.value { anchor["value"] = value }
        var p = LoopReviewPlace(path: file.path, anchor: anchor, label: part.label ?? part.place, current: part.value)
        p.suggestable = part.editable != false
        p.suggestFirst = suggestFirst && p.suggestable
        return p
    }
}

/// Live CAD / drawing / 3D model preview above the editable parts list, kept outside LazyVStack
/// so scrolling through measurements never tears down or re-fetches the model.
private struct LoopReviewCADPreview: View {
    let store: LoopStore
    let source: LoopSource
    let version: String
    @State private var url: Result<URL, Error>?
    @State private var citedCell: LoopCellPlace?

    var body: some View {
        Group {
            switch url {
            case .none:
                ProgressView().controlSize(.small).frame(maxWidth: .infinity, maxHeight: .infinity)
            case .failure(let error):
                Text(error.localizedDescription).font(LoopLook.font(13)).foregroundStyle(LoopLook.ink3)
                    .multilineTextAlignment(.center).padding(20).frame(maxWidth: .infinity, maxHeight: .infinity)
            case .success(let resolved):
                LoopFileViewer(store: store, source: source, url: resolved, citedCell: $citedCell)
                    .id(version)
            }
        }
        .frame(maxWidth: .infinity).frame(height: 360)
        .background(LoopLook.raise.opacity(0.4))
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(LoopLook.line2))
        .padding(.horizontal, 20).padding(.top, 16)
        .task(id: version) { store.resolveFile(source) { url = $0 } }
    }
}

/// Which parts a filter keeps, and their order: noted and changed parts first, then the file's own order.
enum LoopReviewPartsOrder {
    static func matching(_ parts: [LoopReviewFileView.Part], filter: String, first: Set<String>) -> [LoopReviewFileView.Part] {
        let words = filter.lowercased().split(whereSeparator: \.isWhitespace)
        let kept: [LoopReviewFileView.Part]
        if words.isEmpty {
            kept = parts
        } else {
            kept = parts.filter { part in
                let text = [part.label, part.value, part.place].compactMap { $0 }.joined(separator: " ").lowercased()
                return words.allSatisfy { text.contains($0) }
            }
        }
        guard !first.isEmpty else { return kept }
        return kept.filter { first.contains($0.objectId) } + kept.filter { !first.contains($0.objectId) }
    }
}

struct LoopReviewPartRow: View, Equatable {
    let part: LoopReviewFileView.Part
    var writable: Bool = false
    /// The file is written to, but this value is worked out from others: it takes notes only.
    var noteOnly: Bool = false
    let changed: Bool
    let composing: Bool
    let suggestEdit: () -> Void
    let comment: () -> Void

    static func == (lhs: LoopReviewPartRow, rhs: LoopReviewPartRow) -> Bool {
        lhs.part.objectId == rhs.part.objectId
            && lhs.part.label == rhs.part.label
            && lhs.part.place == rhs.part.place
            && lhs.part.value == rhs.part.value
            && lhs.writable == rhs.writable
            && lhs.noteOnly == rhs.noteOnly
            && lhs.changed == rhs.changed
            && lhs.composing == rhs.composing
    }

    var body: some View {
        LoopHover { hovering in
            HStack(alignment: .firstTextBaseline, spacing: 0) {
                ZStack {
                    if hovering || composing { LoopReviewPlus(active: composing, action: comment) }
                }
                .frame(width: 48, alignment: .center)
                Text(part.label ?? part.place ?? "").font(LoopLook.font(13.5)).foregroundStyle(LoopLook.ink2)
                    .lineLimit(1).truncationMode(.tail).frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.trailing, 12)
                if changed {
                    Text("Changed").font(LoopLook.font(12)).foregroundStyle(LoopLook.lime.opacity(0.85)).padding(.trailing, 10)
                }
                Text(part.value ?? "").font(LoopLook.font(14, .medium)).foregroundStyle(LoopLook.ink)
                    .lineLimit(1).truncationMode(.tail)
                    .padding(.trailing, writable || noteOnly ? 10 : 28)
                if noteOnly {
                    ZStack(alignment: .trailing) {
                        if hovering && !composing {
                            Text("Notes only").font(LoopLook.font(12)).foregroundStyle(LoopLook.ink3)
                                .help("Lasso works this value out from the file\u{2019}s geometry, so it can\u{2019}t write it. Leave a note, or change it in the file\u{2019}s own app.")
                        }
                    }
                    .frame(width: 106, alignment: .trailing)
                    .padding(.trailing, 20)
                }
                if writable {
                    ZStack(alignment: .trailing) {
                        if hovering && !composing {
                            Button(action: suggestEdit) {
                                HStack(spacing: 4) {
                                    Image(systemName: "pencil").font(.system(size: 10.5, weight: .semibold))
                                    Text("Suggest edit").font(LoopLook.font(12, .medium))
                                }
                                .foregroundStyle(LoopLook.onSky)
                                .padding(.horizontal, 9).frame(height: 24)
                                .background(Capsule().fill(LoopLook.sky))
                                .contentShape(Capsule())
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    .frame(width: 106, alignment: .trailing)
                    .padding(.trailing, 20)
                }
            }
            .padding(.vertical, 10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(composing ? LoopLook.sky.opacity(0.08) : hovering ? LoopLook.raise.opacity(0.35) : .clear)
            .overlay(alignment: .top) { LoopLook.line2.frame(height: 1) }
            .contentShape(Rectangle())
            .onTapGesture(count: 2, perform: writable ? suggestEdit : comment)
            .contextMenu {
                if writable { Button("Suggest edit", action: suggestEdit) }
                Button("Comment on value", action: comment)
                if let value = part.value, !value.isEmpty {
                    Divider()
                    Button("Copy value") {
                        NSPasteboard.general.clearContents()
                        NSPasteboard.general.setString(value, forType: .string)
                    }
                }
            }
        }
    }
}
