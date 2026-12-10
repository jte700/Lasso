// The panel a click on a file pins over the Network's top left: what depends
// on that file. The documents that quote values from it come first, since a
// change to the file reaches them, then the files it quotes from, each
// value with whether it still holds ("18,400 → 19,250" where it changed),
// then files related in other ways. A row picks that file in turn; Open
// brings the chosen file in from the right, as a click did before.

import SwiftUI

struct LoopNetworkImpactPanel: View {
    @ObservedObject var store: LoopStore
    let impact: LoopImpact
    /// Pins another file, or opens one the network leaves off.
    let pick: (String) -> Void
    let open: () -> Void
    let close: () -> Void

    /// Values listed under each file; the rest are counted.
    private static let valuesShown = 3

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            header
            LoopLook.line.frame(height: 1)
            // As tall as what it lists, scrolling only once that is taller than the room it has.
            ViewThatFits(in: .vertical) {
                content
                ScrollView { content }
            }
        }
        .frame(width: 360)
        .loopNetworkNote()
        .transition(.opacity.combined(with: .offset(x: -8)))
    }

    // MARK: Parts

    private var content: some View {
        VStack(alignment: .leading, spacing: 16) {
            if impact.isEmpty {
                Text("Nothing quotes a value from this file, and it quotes none. Values you Tab in from it show up here.")
                    .font(LoopLook.font(12.5)).foregroundStyle(LoopLook.ink3)
                    .fixedSize(horizontal: false, vertical: true)
            }
            section("Quoted in", summary: impact.quotedSummary, rows: impact.quotedIn)
            section("Quotes from", summary: impact.quotesSummary, rows: impact.quotes)
            related
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var header: some View {
        let source = store.source(impact.fileId)
        return HStack(alignment: .top, spacing: 11) {
            LoopFileIcon(url: nil, fileExtension: source?.fileExtension ?? "", size: 26)
            VStack(alignment: .leading, spacing: 3) {
                Text(source?.name ?? "File").font(LoopLook.font(14, .medium)).foregroundStyle(LoopLook.ink)
                    .lineLimit(1).truncationMode(.middle)
                Text(place(of: impact.fileId)).font(LoopLook.font(12.5)).foregroundStyle(LoopLook.ink3)
                    .lineLimit(1).truncationMode(.middle)
            }
            Spacer(minLength: 6)
            Button("Open", action: open)
                .buttonStyle(.plain)
                .font(LoopLook.font(12.5, .medium)).foregroundStyle(LoopLook.ink)
                .padding(.horizontal, 11).frame(height: 26)
                .background(Capsule().fill(LoopLook.lift))
                .help("Open this file\u{2019}s details")
            Button(action: close) {
                Image(systemName: "xmark").font(.system(size: 10.5, weight: .bold)).foregroundStyle(LoopLook.ink3)
                    .frame(width: 26, height: 26).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help("Close")
            .accessibilityLabel("Close")
        }
        .padding(14)
    }

    @ViewBuilder
    private func section(_ title: String, summary: String?, rows: [LoopImpactRow]) -> some View {
        if !rows.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                Text(title.uppercased()).font(LoopLook.font(11, .semibold)).foregroundColor(LoopLook.ink3)
                    .loopTracking(0.06, size: 11)
                if let summary {
                    Text(summary).font(LoopLook.font(12.5)).foregroundStyle(LoopLook.ink2)
                }
                ForEach(rows, id: \.otherId) { row in self.row(row) }
            }
        }
    }

    private func row(_ row: LoopImpactRow) -> some View {
        let source = store.source(row.otherId)
        return Button { pick(row.otherId) } label: {
            LoopHover { hovering in
                VStack(alignment: .leading, spacing: 5) {
                    HStack(spacing: 8) {
                        LoopFileIcon(url: nil, fileExtension: source?.fileExtension ?? "", size: 16)
                        Text(source?.name ?? "Removed file").font(LoopLook.font(13, .medium)).foregroundStyle(LoopLook.ink)
                            .lineLimit(1).truncationMode(.middle)
                        Spacer(minLength: 6)
                        if row.health.isProblem { LoopLinkHealthBadge(health: row.health) }
                    }
                    if source?.directoryId != store.source(impact.fileId)?.directoryId {
                        Text("in " + place(of: row.otherId)).font(LoopLook.font(12)).foregroundStyle(LoopLook.sky.opacity(0.85))
                            .lineLimit(1).truncationMode(.middle)
                    }
                    ForEach(row.links.prefix(Self.valuesShown), id: \.id) { link in value(link) }
                    if row.linkCount > min(row.links.count, Self.valuesShown) {
                        let more = row.linkCount - min(row.links.count, Self.valuesShown)
                        Text("and \(more) more value\(more == 1 ? "" : "s")").font(LoopLook.font(12)).foregroundStyle(LoopLook.ink3)
                    }
                }
                .padding(.horizontal, 10).padding(.vertical, 8)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .fill(hovering ? LoopLook.lift : LoopLook.panel.opacity(0.6)))
                .contentShape(Rectangle())
            }
        }
        .buttonStyle(.plain)
        .help("Show what depends on \(source?.name ?? "this file")")
    }

    private func value(_ link: LoopEdgeLink) -> some View {
        let tint = LoopNetworkScene.color(for: link.health)
        return VStack(alignment: .leading, spacing: 2) {
            HStack(alignment: .firstTextBaseline, spacing: 7) {
                Circle().fill(tint ?? LoopLook.ink3).frame(width: 5, height: 5)
                Text(link.valueWords).font(LoopLook.font(12.5)).foregroundStyle(tint ?? LoopLook.ink2)
                    .lineLimit(1).truncationMode(.middle)
            }
            if link.health == .missing || link.health == .unverified, let issue = link.issue, !issue.isEmpty {
                Text(issue).font(LoopLook.font(11.5)).foregroundStyle(LoopLook.ink3)
                    .lineLimit(2).fixedSize(horizontal: false, vertical: true)
                    .padding(.leading, 12)
            }
        }
    }

    @ViewBuilder
    private var related: some View {
        if !impact.related.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                Text("ALSO RELATED").font(LoopLook.font(11, .semibold)).foregroundColor(LoopLook.ink3)
                    .loopTracking(0.06, size: 11)
                ForEach(impact.related, id: \.otherId) { file in
                    Button { pick(file.otherId) } label: {
                        HStack(spacing: 7) {
                            Text(store.source(file.otherId)?.name ?? "Removed file").foregroundStyle(LoopLook.ink2)
                                .lineLimit(1).truncationMode(.middle)
                            Text(file.kinds.map(Self.kindWord).joined(separator: " \u{00B7} ")).foregroundStyle(LoopLook.ink3)
                                .lineLimit(1)
                        }
                        .font(LoopLook.font(12.5))
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }

    // MARK: Words

    /// "Finance › Reports".
    private func place(of fileId: String) -> String {
        guard let source = store.source(fileId) else { return "" }
        return store.directoryName(source.directoryId) + (source.folder.isEmpty ? "" : " \u{203A} " + source.folder)
    }

    private static func kindWord(_ kind: String) -> String {
        switch kind {
        case "used-in": return "suggested while writing"
        case "mention": return "names"
        case "same-name": return "same name"
        default: return "connected"
        }
    }
}

/// A link state in its colour, in a small capsule.
struct LoopLinkHealthBadge: View {
    let health: LoopLinkHealth

    var body: some View {
        let tint = LoopNetworkScene.color(for: health) ?? LoopLook.ink3
        Text(health.word)
            .font(LoopLook.font(11, .medium)).foregroundStyle(tint)
            .padding(.horizontal, 7).frame(height: 19)
            .background(Capsule().fill(tint.opacity(0.14)))
            .overlay(Capsule().strokeBorder(tint.opacity(0.35), lineWidth: 1))
            .fixedSize()
    }
}
