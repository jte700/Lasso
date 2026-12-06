// ⌥Tab held down: the switcher's pill grows into a list of the switched-on
// folders and apps, All first, so one can be picked at a glance instead of
// rolling through them. The arrows move the highlight, Return or a click keeps
// the folder, Escape leaves the choice as it was. Past ten folders it lists
// the five used most (SourceScope.listIndexes) and says so at its foot.

import Cocoa
import SwiftUI

/// One row of the list: an entry, by its index in the scope's entries.
struct ScopeListRow: Equatable, Identifiable {
    let index: Int
    let entry: SourceScopeEntry
    /// Suggestions come from this one now.
    let isChosen: Bool

    var id: Int { index }
}

/// What the list shows: its rows, the one highlighted, optional live filter query, and a note.
struct ScopeList: Equatable {
    let rows: [ScopeListRow]
    /// The highlighted row, as a position in `rows`.
    var highlighted: Int
    let note: String?
    var query: String = ""
    var totalFolders: Int = 0

    /// The highlight `steps` rows on, going round past either end.
    func moved(by steps: Int) -> ScopeList {
        guard !rows.isEmpty else { return self }
        var next = self
        next.highlighted = ((highlighted + steps) % rows.count + rows.count) % rows.count
        return next
    }

    /// Hint shown when a workspace holds more than ten folders.
    static func trimmedNote(shown: Int, of total: Int) -> String {
        "Type to filter \(total.formatted()) folders, or scroll."
    }
}

struct ScopeListView: View {
    let list: ScopeList
    /// A row clicked, by its position.
    let pick: (Int) -> Void
    /// The pointer over a row, by its position.
    let hover: (Int) -> Void

    static let width: CGFloat = 310
    static let rowHeight: CGFloat = 30
    static let headerHeight: CGFloat = 30
    static let filterHeight: CGFloat = 28
    static let noteHeight: CGFloat = 26
    static let maxVisibleRows: Int = 10
    static let inset: CGFloat = 6
    static let cornerRadius: CGFloat = 16

    static func showsFilter(totalFolders: Int, query: String) -> Bool {
        totalFolders > SourceScope.fullListLimit || !query.isEmpty
    }

    /// The list's bounded height, scrolling cleanly once rows exceed `maxVisibleRows`.
    static func height(rows: Int, hasNote: Bool, hasFilter: Bool = false) -> CGFloat {
        let visible = max(1, min(rows, maxVisibleRows))
        return headerHeight + (hasFilter ? filterHeight + 4 : 0)
            + CGFloat(visible) * rowHeight + inset * 2 + (hasNote ? noteHeight : 0)
    }

    var body: some View {
        let hasFilter = Self.showsFilter(totalFolders: list.totalFolders, query: list.query)
        let listHeight = CGFloat(max(1, min(list.rows.count, Self.maxVisibleRows))) * Self.rowHeight
        VStack(alignment: .leading, spacing: 0) {
            Text(ScopeSwitcherRow.folders.label)
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(.secondary)
                .padding(.horizontal, 12)
                .frame(height: Self.headerHeight, alignment: .bottomLeading)
            if hasFilter {
                HStack(spacing: 6) {
                    Image(systemName: "magnifyingglass")
                        .font(.system(size: 11))
                        .foregroundStyle(.tertiary)
                    Text(list.query.isEmpty ? "Type to filter\u{2026}" : list.query)
                        .font(.system(size: 12))
                        .foregroundStyle(list.query.isEmpty ? .tertiary : .primary)
                        .lineLimit(1)
                    Spacer(minLength: 0)
                    if !list.query.isEmpty {
                        Text("\(list.rows.count)")
                            .font(.system(size: 11).monospacedDigit())
                            .foregroundStyle(.tertiary)
                    }
                }
                .padding(.horizontal, 10)
                .frame(height: Self.filterHeight)
                .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(Color.primary.opacity(0.06)))
                .padding(.horizontal, 6)
                .padding(.top, 4)
            }
            if list.rows.isEmpty {
                Text("No matching folders")
                    .font(.system(size: 12))
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 12)
                    .frame(height: Self.rowHeight, alignment: .leading)
            } else {
                ScrollViewReader { proxy in
                    ScrollView {
                        LazyVStack(alignment: .leading, spacing: 0) {
                            ForEach(Array(list.rows.enumerated()), id: \.element.id) { position, row in
                                ScopeListRowView(row: row, highlighted: position == list.highlighted)
                                    .id(position)
                                    .contentShape(Rectangle())
                                    .onTapGesture { pick(position) }
                                    .onHover { inside in if inside { hover(position) } }
                            }
                        }
                    }
                    .frame(height: listHeight)
                    .onChange(of: list.highlighted) { target in
                        withAnimation(.easeOut(duration: 0.12)) { proxy.scrollTo(target, anchor: .center) }
                    }
                }
            }
            if let note = list.note {
                Text(note)
                    .font(.system(size: 11))
                    .foregroundStyle(.tertiary)
                    .lineLimit(1)
                    .padding(.horizontal, 12)
                    .frame(height: Self.noteHeight, alignment: .leading)
            }
        }
        .padding(Self.inset)
        .frame(width: Self.width, height: Self.height(rows: list.rows.count, hasNote: list.note != nil, hasFilter: hasFilter), alignment: .topLeading)
        .modifier(ScopeSwitcherSurface(shape: RoundedRectangle(cornerRadius: Self.cornerRadius, style: .continuous)))
        .animation(.spring(response: 0.22, dampingFraction: 0.86), value: list.highlighted)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(ScopeSwitcherRow.folders.label)
    }
}

private struct ScopeListRowView: View {
    let row: ScopeListRow
    let highlighted: Bool

    var body: some View {
        HStack(spacing: ScopeSwitcherView.symbolGap) {
            ScopeEntryLabel(entry: row.entry)
            Spacer(minLength: 8)
            Image(systemName: "checkmark")
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(.secondary)
                .opacity(row.isChosen ? 1 : 0)
                .frame(width: 14)
        }
        .padding(.horizontal, 10)
        .frame(height: ScopeListView.rowHeight)
        .background(
            RoundedRectangle(cornerRadius: 9, style: .continuous)
                .fill(Color.primary.opacity(highlighted ? 0.1 : 0)))
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(highlighted ? .isSelected : [])
    }
}

/// The panel's content: the pill, or the list it grows into while ⌥Tab is held.
struct ScopeSwitcherRoot: View {
    @ObservedObject var model: ScopeSwitcherModel
    let margin: CGFloat
    let pick: (Int) -> Void
    let hover: (Int) -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ZStack(alignment: .topLeading) {
            if let list = model.list {
                ScopeListView(list: list, pick: pick, hover: hover)
                    .transition(grow)
            } else {
                ScopeSwitcherView(model: model)
                    .transition(.opacity)
            }
        }
        .padding(margin)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .animation(reduceMotion ? .easeOut(duration: 0.15) : .spring(response: 0.3, dampingFraction: 0.82),
                   value: model.list == nil)
    }

    /// The list grows out of the pill's corner by the caret.
    private var grow: AnyTransition {
        reduceMotion ? .opacity : .opacity.combined(with: .scale(scale: 0.92, anchor: .topLeading))
    }
}

/// Clicks reach the list on the first press, though the panel never becomes key.
final class ScopeSwitcherHostingView<Content: View>: NSHostingView<Content> {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}
