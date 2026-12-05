// The review cards in The Loop's sidebar and the card that grows out of
// its side. A review's own button sits under every file it holds, in the
// review's colour, so files of one review in different folders read as one;
// a folder or directory that is closed shows those colours as dots. While the
// pointer rests on a review's button, a card grows out from the sidebar's
// edge beside it (after the risk card of a code review tool) laying out the
// review's files as a tree with lines, each with what changed in it, and
// below who suggested it, who is asked to look at it, and its priority.

import Cocoa
import SwiftUI

/// A review's colour, by its place among its directory's reviews.
enum LoopReviewColors {
    static let all: [Color] = [
        LoopLook.rgb(0x8EC5F4), LoopLook.rgb(0xF472B6), LoopLook.rgb(0xA3E635),
        LoopLook.rgb(0xC4B5FD), LoopLook.rgb(0x2DD4BF), LoopLook.rgb(0xFB923C),
    ]

    static func color(_ index: Int) -> Color { all[index % all.count] }
}

/// Which review's card is out beside the sidebar, and where its button sits.
final class LoopReviewPeek: ObservableObject {
    struct Shown: Equatable {
        let mark: LoopReviewMark
        /// The button's frame in the window, in `space`.
        let anchor: CGRect
    }

    /// The window's coordinate space, in which buttons report where they sit.
    static let space = "loop-window"

    @Published private(set) var shown: Shown?
    private var closing: DispatchWorkItem?

    func show(_ mark: LoopReviewMark, at anchor: CGRect) {
        closing?.cancel()
        let next = Shown(mark: mark, anchor: anchor)
        guard shown != next else { return }
        withAnimation(.spring(response: 0.34, dampingFraction: 0.84)) { shown = next }
    }

    /// The pointer moved from the button onto the card: keep it out.
    func stay() { closing?.cancel() }

    /// The pointer left: put the card away in a moment, unless it comes back.
    func leave() {
        closing?.cancel()
        let work = DispatchWorkItem { [weak self] in
            withAnimation(.easeOut(duration: 0.16)) { self?.shown = nil }
        }
        closing = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.22, execute: work)
    }

    func close() {
        closing?.cancel()
        shown = nil
    }

    /// Where the pointer is in The Loop's window, from its top left, as `space` measures.
    static func pointer() -> CGPoint? {
        let screen = NSEvent.mouseLocation
        guard let window = NSApp.windows.first(where: { $0.title == Loop.title && $0.isVisible }) ?? NSApp.keyWindow,
              let content = window.contentView else { return nil }
        let point = content.convert(window.convertPoint(fromScreen: screen), from: nil)
        return CGPoint(x: point.x, y: content.isFlipped ? point.y : content.bounds.height - point.y)
    }
}

/// A review's button under a file it holds, as the review's own: a check in
/// the review's colour, the faces of those asked, its title and a chevron, on
/// a wash of its colour. A click opens the review; resting on it brings out its card.
struct LoopReviewChip: View {
    @ObservedObject var model: LoopReviewModel
    let mark: LoopReviewMark
    let peek: LoopReviewPeek
    let open: () -> Void
    @State private var hovering = false

    private var title: some View {
        Text(mark.title).font(LoopTreeStyle.font(12.5))
            .foregroundStyle(hovering ? LoopTreeStyle.ink : LoopTreeStyle.restInk)
            .lineLimit(1).truncationMode(.tail)
    }

    var body: some View {
        let color = LoopReviewColors.color(mark.colorIndex)
        Button(action: open) {
            HStack(spacing: 6) {
                LoopLucideIcon(icon: .circleCheck, size: 13, color: color).environment(\.loopIconStroke, 2.2)
                // Deep in the tree the faces give way before the title does.
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 6) {
                        LoopFaceStack(faces: LoopReviewCue.faces(model, mark: mark), size: 15, limit: 3, step: 0.8)
                        title.fixedSize()
                    }
                    title
                }
                Spacer(minLength: 4)
                LoopLucideIcon(icon: .chevronRight, size: 12, color: LoopTreeStyle.toolInk).environment(\.loopIconStroke, 2.2)
            }
            .padding(.horizontal, 8)
            .frame(height: 28)
            .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(color.opacity(hovering ? 0.17 : 0.1)))
            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous)
                .strokeBorder(color.opacity(hovering ? 0.6 : 0.34), lineWidth: 1))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .animation(.easeOut(duration: 0.12), value: hovering)
        .onHover { inside in
            hovering = inside
            if inside, let pointer = LoopReviewPeek.pointer() {
                // The button is 28 points tall; the pointer is somewhere on it.
                peek.show(mark, at: CGRect(x: pointer.x, y: pointer.y - 14, width: 0, height: 28))
            } else if !inside {
                peek.leave()
            }
        }
        .help("Open \(mark.title)")
        .accessibilityLabel("\(mark.title), \(mark.fileCount == 1 ? "1 file" : "\(mark.fileCount) files") to review")
    }
}

/// The colours of the reviews inside a closed directory or folder, as small dots.
struct LoopReviewDots: View {
    let marks: [LoopReviewMark]

    var body: some View {
        if !marks.isEmpty {
            HStack(spacing: 3) {
                ForEach(marks) { mark in
                    Circle().fill(LoopReviewColors.color(mark.colorIndex)).frame(width: 6, height: 6)
                }
            }
            .help(marks.count == 1 ? "\(marks[0].title) waits inside" : "\(marks.map(\.title).joined(separator: ", ")) wait inside")
        }
    }
}

// MARK: The card beside the sidebar

/// Where the card goes: out from the sidebar's edge, level with the button the pointer rests on.
struct LoopReviewPeekLayer: View {
    @ObservedObject var store: LoopStore
    @ObservedObject var peek: LoopReviewPeek
    /// Where the sidebar ends, in the window.
    let edge: CGFloat
    let open: (LoopReviewMark) -> Void
    /// The card's height once laid out, to keep it inside the window.
    @State private var height: CGFloat = 0

    var body: some View {
        GeometryReader { window in
            if let shown = peek.shown {
                LoopReviewPeekCard(store: store, reviews: store.reviews, mark: shown.mark, peek: peek, open: open)
                    .id(shown.mark.id)
                    .background(GeometryReader { card in
                        Color.clear
                            .onAppear { height = card.size.height }
                            .onChange(of: card.size.height) { height = $0 }
                    })
                    // Its title level with the button, unless that would run it off the window's foot.
                    .offset(x: edge + 6, y: max(10, min(shown.anchor.minY - 12, window.size.height - height - 12)))
                    .transition(.asymmetric(
                        insertion: .modifier(active: LoopPeekGrow(progress: 0), identity: LoopPeekGrow(progress: 1)),
                        removal: .opacity))
            }
        }
        .allowsHitTesting(peek.shown != nil)
    }
}

/// The card growing out from the sidebar's side: from a sliver at the edge to its full width.
private struct LoopPeekGrow: ViewModifier {
    let progress: CGFloat

    func body(content: Content) -> some View {
        content
            .scaleEffect(x: 0.55 + 0.45 * progress, y: 0.92 + 0.08 * progress, anchor: .leading)
            .offset(x: -10 * (1 - progress))
            .opacity(Double(progress))
    }
}

/// A review's card: its title in its colour, its files as a tree with lines
/// (folders, then each file with what last changed in it, by whom and when),
/// and below a line, who is asked to look and since when.
struct LoopReviewPeekCard: View {
    @ObservedObject var store: LoopStore
    @ObservedObject var reviews: LoopReviewModel
    let mark: LoopReviewMark
    let peek: LoopReviewPeek
    let open: (LoopReviewMark) -> Void

    static let width: CGFloat = 344
    /// Each level of the tree sits this much further in.
    static let indent: CGFloat = 17
    /// Where the line from the title runs down, under its icon's centre.
    static let trunk: CGFloat = 8

    var body: some View {
        let color = LoopReviewColors.color(mark.colorIndex)
        let rows = LoopReviewTree.rows(mark.paths)
        let sources = Dictionary(store.sources(in: mark.directoryId).map { ($0.path, $0) }, uniquingKeysWith: { first, _ in first })
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                LoopLucideIcon(icon: .circleCheck, size: 16, color: color).environment(\.loopIconStroke, 2.1)
                Text(mark.title).font(LoopTreeStyle.font(14.5, .semibold)).foregroundStyle(LoopTreeStyle.ink)
                    .lineLimit(1).truncationMode(.tail)
                Text(store.directoryName(mark.directoryId)).font(LoopTreeStyle.font(12.5)).foregroundStyle(LoopTreeStyle.dimInk)
                    .lineLimit(1)
                Spacer(minLength: 0)
            }
            .frame(height: 22)
            ForEach(rows) { row in
                treeRow(row, source: sources[row.path])
            }
            if mark.fileCount > mark.paths.count {
                Text("+\(mark.fileCount - mark.paths.count) more")
                    .font(LoopTreeStyle.font(12)).foregroundStyle(LoopTreeStyle.dimInk)
                    .padding(.leading, Self.trunk + Self.indent).padding(.top, 4)
            }
            LoopTreeStyle.hairline.frame(height: 1).padding(.vertical, 10)
            footer
        }
        .padding(.horizontal, 14)
        .padding(.top, 12)
        .padding(.bottom, 12)
        .frame(width: Self.width, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Color(white: 0.13)))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Color.white.opacity(0.12), lineWidth: 1))
        .shadow(color: .black.opacity(0.45), radius: 22, y: 10)
        .contentShape(Rectangle())
        .onHover { inside in if inside { peek.stay() } else { peek.leave() } }
        .onTapGesture {
            peek.close()
            open(mark)
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(mark.title)
    }

    /// One row of the tree: lines from the folders above, the item's icon and
    /// name, and for a file, what last changed in it below.
    private func treeRow(_ row: LoopReviewTree.Row, source: LoopSource?) -> some View {
        let lead = Self.trunk + CGFloat(row.depth + 1) * Self.indent
        let change = source.flatMap { store.activity.files[$0.id] }
        return HStack(alignment: .top, spacing: 7) {
            Group {
                if row.isFolder {
                    LoopLucideIcon(icon: .folder, size: 14, color: LoopTreeStyle.secondaryInk)
                } else {
                    LoopFileIcon(url: nil, fileExtension: (row.name as NSString).pathExtension.lowercased(), size: 15)
                }
            }
            .frame(width: 16, height: 20)
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(row.name).font(LoopTreeStyle.font(13, row.isFolder ? .regular : .medium))
                        .foregroundStyle(row.isFolder ? LoopTreeStyle.secondaryInk : LoopTreeStyle.ink)
                        .lineLimit(1).truncationMode(.middle)
                    if !row.isFolder {
                        Text(change.map { LoopChangeLog.status($0).title } ?? "To review")
                            .font(LoopTreeStyle.font(12)).foregroundStyle(LoopTreeStyle.dimInk).lineLimit(1)
                    }
                }
                .frame(minHeight: 20)
                if !row.isFolder, let change, let directory = store.directory(mark.directoryId) {
                    // What changed, unless it only repeats the word beside the name; then who and when.
                    let detail = LoopDirectoryPreview.detail(change, in: directory)
                    let said = detail.lowercased() == LoopChangeLog.status(change).title.lowercased() ? nil : detail
                    Text(([said, LoopFace(change).name, LoopSidebarActivity.age(change.at)] as [String?]).compactMap { $0 }
                        .joined(separator: " \u{00B7} "))
                        .font(LoopTreeStyle.font(12)).foregroundStyle(LoopTreeStyle.secondaryInk)
                        .lineLimit(2).fixedSize(horizontal: false, vertical: true)
                }
            }
            Spacer(minLength: 0)
        }
        .padding(.leading, lead)
        .padding(.vertical, 3)
        .background(alignment: .topLeading) {
            LoopPeekBranch(depth: row.depth, isLast: row.isLast, continues: row.continues,
                           trunk: Self.trunk, indent: Self.indent)
        }
    }

    /// Below the tree: who suggested the review and when, with its priority;
    /// then who is asked to look at it. For a folder's own review, who edited
    /// since it was last approved.
    @ViewBuilder
    private var footer: some View {
        let reviewers = LoopReviewCue.faces(reviews, mark: mark)
        switch mark.kind {
        case .edits:
            HStack(spacing: 8) {
                if !reviewers.isEmpty { LoopFaceStack(faces: reviewers, size: 20, limit: 4, step: 0.78) }
                Text(reviewers.isEmpty ? "Edited since last approved" : "Edited by \(Self.names(reviewers))")
                    .font(LoopTreeStyle.font(13)).foregroundStyle(LoopTreeStyle.restInk).lineLimit(1)
                Spacer(minLength: 0)
            }
        case .request:
            VStack(alignment: .leading, spacing: 9) {
                HStack(spacing: 8) {
                    if let asker = mark.requestedBy {
                        LoopFaceView(face: LoopFace(asker), size: 20)
                        // The name keeps its room; the words after it give way first.
                        Text(asker.shownName).font(LoopTreeStyle.font(13, .medium)).foregroundStyle(LoopTreeStyle.ink)
                            .lineLimit(1).layoutPriority(1)
                    }
                    Text(mark.requestedBy == nil ? "Suggested" : mark.at.map { "suggested \(LoopSidebarActivity.age($0)) ago" } ?? "suggested")
                        .font(LoopTreeStyle.font(12.5)).foregroundStyle(LoopTreeStyle.dimInk).lineLimit(1)
                    Spacer(minLength: 6)
                    if let priority = mark.priority { LoopPriorityPill(priority: priority).scaleEffect(0.9, anchor: .trailing) }
                }
                if !reviewers.isEmpty {
                    HStack(spacing: 8) {
                        Text("For").font(LoopTreeStyle.font(12)).foregroundStyle(LoopTreeStyle.dimInk)
                        LoopFaceStack(faces: reviewers, size: 18, limit: 4, step: 0.78)
                        Text(Self.names(reviewers)).font(LoopTreeStyle.font(12.5)).foregroundStyle(LoopTreeStyle.secondaryInk)
                            .lineLimit(1)
                        Spacer(minLength: 0)
                    }
                }
            }
        }
    }

    /// "Teo, Adel" or "Teo, Adel +2".
    private static func names(_ faces: [LoopFace]) -> String {
        let names = faces.map(\.name)
        return names.prefix(2).joined(separator: ", ") + (names.count > 2 ? " +\(names.count - 2)" : "")
    }
}

/// The lines beside a row of a review's tree: one down from each folder above
/// that has more below, and an elbow curving into the row from its own folder's line.
private struct LoopPeekBranch: View {
    let depth: Int
    let isLast: Bool
    let continues: [Bool]
    let trunk: CGFloat
    let indent: CGFloat

    var body: some View {
        GeometryReader { geometry in
            let height = geometry.size.height
            let mid: CGFloat = 13
            let radius: CGFloat = 6
            Path { path in
                // The lines of folders further up that go on past this row.
                for (level, goesOn) in continues.enumerated() where goesOn {
                    let x = trunk + CGFloat(level) * indent
                    path.move(to: CGPoint(x: x, y: 0))
                    path.addLine(to: CGPoint(x: x, y: height))
                }
                // This row's own line: down to its elbow, curving in, and on down if more follow.
                let x = trunk + CGFloat(depth) * indent
                path.move(to: CGPoint(x: x, y: 0))
                path.addLine(to: CGPoint(x: x, y: mid - radius))
                path.addQuadCurve(to: CGPoint(x: x + radius, y: mid), control: CGPoint(x: x, y: mid))
                path.addLine(to: CGPoint(x: x + indent - 4, y: mid))
                if !isLast {
                    path.move(to: CGPoint(x: x, y: mid - radius))
                    path.addLine(to: CGPoint(x: x, y: height))
                }
            }
            .stroke(Color.white.opacity(0.2), style: StrokeStyle(lineWidth: 1, lineCap: .round))
        }
        .allowsHitTesting(false)
    }
}
