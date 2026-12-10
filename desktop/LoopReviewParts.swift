// A drawing or model in a review, as the parts a note can be left on: each
// value the file states (a parcel's area, a room's floor area, a label, a
// part's name) with what it reads now. A + beside a part starts a note on it;
// a suggested change that its file's writer takes is written into the file
// when accepted, and the list reads the file again. Parts with notes come
// first; a field narrows the rest by their words.

import SwiftUI

struct LoopReviewPartsBody: View {
    @ObservedObject var model: LoopReviewModel
    let store: LoopStore
    let file: LoopReviewFileView
    @Binding var composing: LoopReviewPlace?
    let send: (LoopReviewPlace, String, String?) -> Void

    @State private var filter = ""
    /// Parts shown before "Show all" is asked for.
    private static let shown = 60

    @State private var all = false

    private var parts: [LoopReviewFileView.Part] { file.spots ?? [] }

    var body: some View {
        let noted = Set(file.threads.compactMap { $0.position?.objectId })
        let changed = Set((file.values ?? []).compactMap(\.objectId))
        let matching = LoopReviewPartsOrder.matching(parts, filter: filter, first: noted.union(changed))
        LazyVStack(spacing: 0) {
            header
            ForEach(all ? matching : Array(matching.prefix(Self.shown))) { part in
                let place = place(part)
                LoopReviewPartRow(part: part, changed: changed.contains(part.objectId), composing: composing == place) {
                    withAnimation(.spring(response: 0.4, dampingFraction: 0.88)) { composing = place }
                }
                let here = file.threads.filter { $0.position?.objectId == part.objectId }
                if !here.isEmpty || composing == place {
                    LoopReviewPinned(model: model, store: store, file: file, threads: here, place: place,
                                     composing: $composing, send: send)
                }
            }
            if !all && matching.count > Self.shown {
                Button("Show all \(matching.count.formatted())") { all = true }
                    .buttonStyle(.plain).font(LoopLook.font(12.5)).foregroundStyle(LoopLook.sky)
                    .padding(.horizontal, 32).frame(maxWidth: .infinity, minHeight: 40, alignment: .leading)
            }
        }
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(file.writable ? "Leave a note on a value. Accepting a suggested change writes it into the file; values worked out from the geometry stay notes."
                 : "Leave a note on a value.")
                .font(LoopLook.font(13)).foregroundStyle(LoopLook.ink3)
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").font(.system(size: 11)).foregroundStyle(LoopLook.ink3)
                TextField("Find a value", text: $filter).textFieldStyle(.plain).font(LoopLook.font(13))
            }
            .padding(.horizontal, 10).frame(height: 28)
            .background(LoopLook.raise.opacity(0.6), in: RoundedRectangle(cornerRadius: 7, style: .continuous))
            .frame(maxWidth: 320)
        }
        .padding(.horizontal, 28).padding(.vertical, 14)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func place(_ part: LoopReviewFileView.Part) -> LoopReviewPlace {
        var anchor: [String: Any] = ["kind": "value", "objectId": part.objectId]
        if let place = part.place { anchor["place"] = place }
        if let label = part.label { anchor["label"] = label }
        if let value = part.value { anchor["value"] = value }
        return LoopReviewPlace(path: file.path, anchor: anchor, label: part.label ?? part.place, current: part.value)
    }
}

/// Which parts a filter keeps, and their order: noted and changed parts first, then the file's own order.
enum LoopReviewPartsOrder {
    static func matching(_ parts: [LoopReviewFileView.Part], filter: String, first: Set<String>) -> [LoopReviewFileView.Part] {
        let words = filter.lowercased().split(whereSeparator: \.isWhitespace)
        let kept = parts.filter { part in
            let text = [part.label, part.value, part.place].compactMap { $0 }.joined(separator: " ").lowercased()
            return words.allSatisfy { text.contains($0) }
        }
        return kept.filter { first.contains($0.objectId) } + kept.filter { !first.contains($0.objectId) }
    }
}

struct LoopReviewPartRow: View {
    let part: LoopReviewFileView.Part
    let changed: Bool
    let composing: Bool
    let comment: () -> Void

    var body: some View {
        LoopHover { hovering in
            HStack(alignment: .firstTextBaseline, spacing: 0) {
                ZStack {
                    if hovering || composing { LoopReviewPlus(active: composing, action: comment) }
                }
                .frame(width: 52, alignment: .center)
                .animation(.spring(response: 0.25, dampingFraction: 0.8), value: hovering)
                Text(part.label ?? part.place ?? "").font(LoopLook.font(13.5)).foregroundStyle(LoopLook.ink2)
                    .lineLimit(1).frame(maxWidth: .infinity, alignment: .leading)
                if changed { Text("Changed").font(LoopLook.font(12)).foregroundStyle(LoopLook.lime.opacity(0.85)).padding(.trailing, 10) }
                Text(part.value ?? "").font(LoopLook.font(14, .medium)).foregroundStyle(LoopLook.ink)
                    .textSelection(.enabled).lineLimit(2).padding(.trailing, 28)
            }
            .padding(.vertical, 10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(composing ? LoopLook.sky.opacity(0.08) : .clear)
            .overlay(alignment: .top) { LoopLook.line2.frame(height: 1) }
            .contentShape(Rectangle())
            .onTapGesture(count: 2, perform: comment)
        }
    }
}
