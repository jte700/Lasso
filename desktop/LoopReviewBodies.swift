// A file's changes in a review, drawn the way its kind reads best, each with
// a + to comment on any line, cell or passage, and the conversations pinned
// there:
//   text and code   numbered lines, added ones tinted lime and removed ones
//                   terracotta; code in a code face, prose in the system face
//   workbooks, CSV  a small grid of the rows around each change, with the
//                   sheet's column letters and row numbers, each column as
//                   wide as what it holds; a changed cell
//                   shows what it was above what it is, a recalculated formula
//                   cell is marked ƒ, added and removed rows are tinted
//   Word, PDF, deck the passages and values that changed, before above after

import AppKit
import SwiftUI

/// The conversations at one place, the composer when it is open there, and
/// the AI writer at work when it was asked there.
struct LoopReviewPinned: View {
    @ObservedObject var model: LoopReviewModel
    let store: LoopStore
    let file: LoopReviewFileView
    let threads: [LoopReviewThread]
    let place: LoopReviewPlace?
    @Binding var composing: LoopReviewPlace?
    let send: (LoopReviewPlace, String, String?) -> Void

    var body: some View {
        VStack(spacing: 0) {
            ForEach(threads) { thread in
                LoopReviewThreadView(model: model, store: store, file: file, thread: thread)
                    .transition(.opacity.combined(with: .move(edge: .top)))
            }
            if let place, model.asking.contains(place.key) {
                LoopReviewWorking(words: file.writable ? "ChatGPT is making the change\u{2026}" : "ChatGPT is writing a suggestion\u{2026}")
                    .background(LoopLook.panel)
            }
            // The open composer's own place: it may carry words highlighted in this one.
            if let place, let open = composing, open == place {
                LoopReviewComposer(place: open, code: file.code, canSuggest: open.suggestable && open.anchor["kind"] as? String != "file",
                                    suggestFirst: open.suggestFirst || LoopReviewPinned.suggestsFirst(open, in: file),
                                    send: { send(open, $0, $1) },
                                    cancel: { withAnimation(.spring(response: 0.4, dampingFraction: 0.88)) { composing = nil } })
                    .id("\(open.key)|\(open.current ?? "")|\(open.suggestFirst)")
                    .background(LoopLook.panel)
                    .overlay(alignment: .top) { LoopLook.line2.frame(height: 1) }
                    .transition(.opacity.combined(with: .move(edge: .top)))
            }
        }
    }

    /// A composer opens ready to suggest a change for highlighted words, and for a value or cell of a file Lasso writes.
    static func suggestsFirst(_ place: LoopReviewPlace, in file: LoopReviewFileView) -> Bool {
        guard place.suggestable else { return false }
        if place.whole != nil { return true }
        let kind = place.anchor["kind"] as? String
        return file.writable && place.current != nil && (kind == "value" || kind == "cell")
    }
}

/// The + that opens a comment at a line or cell: pale on hover, sky while writing there.
struct LoopReviewPlus: View {
    let active: Bool
    var size: CGFloat = 18
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: "plus").font(.system(size: size * 0.55, weight: .bold))
                .foregroundStyle(active ? LoopLook.onSky : LoopLook.sky)
                .frame(width: size, height: size)
                .background(RoundedRectangle(cornerRadius: 5, style: .continuous).fill(active ? LoopLook.sky : LoopLook.sky.opacity(0.22)))
        }
        .buttonStyle(.plain)
        .help("Comment here, or start with \\ to ask ChatGPT")
        .transition(.scale(scale: 0.6).combined(with: .opacity))
    }
}

// MARK: Lines

struct LoopReviewLinesBody: View {
    @ObservedObject var model: LoopReviewModel
    let store: LoopStore
    let file: LoopReviewFileView
    let lines: LoopReviewFileView.Lines
    @Binding var composing: LoopReviewPlace?
    let send: (LoopReviewPlace, String, String?) -> Void

    var body: some View {
        let threadsByLine = Dictionary(grouping: file.threads.filter { $0.position?.line != nil }, by: { $0.position!.line! })
        LazyVStack(spacing: 0) {
            ForEach(Array(lines.hunks.enumerated()), id: \.offset) { hunkIndex, hunk in
                header(hunk)
                // Keys unique across the file: offsets alone, repeated in each block, left a block's first line undrawn.
                ForEach(hunk.lines.indices.map { "\(hunkIndex).\($0)" }, id: \.self) { key in
                    let line = hunk.lines[Int(key.split(separator: ".")[1])!]
                    let place = self.place(line)
                    let editPlace = place.map { p -> LoopReviewPlace in var copy = p; copy.suggestFirst = true; return copy }
                    LoopReviewLineRow(line: line, code: file.code, writable: file.writable,
                                       flashed: line.after.map { model.flashed == LoopReviewModel.flashKey(file.path, line: $0) } ?? false,
                                       composing: place != nil && composing == place,
                                       suggestEdit: editPlace.map { target in { withAnimation(.spring(response: 0.4, dampingFraction: 0.88)) { composing = target } } },
                                       comment: place.map { place in { withAnimation(.spring(response: 0.4, dampingFraction: 0.88)) { composing = place } } })
                    if let after = line.after {
                        let here = threadsByLine[after] ?? []
                        if !here.isEmpty || (place != nil && composing == place) {
                            LoopReviewPinned(model: model, store: store, file: file,
                                              threads: here, place: place,
                                              composing: $composing, send: send)
                        }
                    }
                }
            }
            if lines.truncated {
                Text("Only the start of these changes is shown.").font(LoopReviewStyle.font(12)).foregroundStyle(LoopLook.ink3)
                    .padding(.horizontal, LoopReviewStyle.inset).frame(maxWidth: .infinity, minHeight: 34, alignment: .leading)
            }
        }
    }

    private func place(_ line: LoopReviewFileView.Line) -> LoopReviewPlace? {
        guard let after = line.after else { return nil }
        return LoopReviewPlace(path: file.path, anchor: ["kind": "line", "line": after, "text": line.text], label: "Line \(after)", current: line.text)
    }

    /// "@@ -1,7 +1,8 @@" for code, as a diff writes it; "Lines 1–8" for prose.
    private func header(_ hunk: LoopReviewFileView.Hunk) -> some View {
        let before = hunk.lines.compactMap(\.before)
        let after = hunk.lines.compactMap(\.after)
        let text: String
        if file.code {
            text = "@@ -\(before.first ?? 0),\(before.count) +\(after.first ?? 0),\(after.count) @@"
        } else if let first = after.first, let last = after.last {
            text = first == last ? "Line \(first)" : "Lines \(first)\u{2013}\(last)"
        } else {
            text = "Removed lines"
        }
        return Text(text)
            .font(file.code ? .system(size: 11.5, design: .monospaced) : LoopReviewStyle.font(12))
            .foregroundStyle(LoopLook.ink3)
            .padding(.horizontal, 16).frame(maxWidth: .infinity, minHeight: 28, alignment: .leading)
            .background(LoopLook.raise.opacity(0.4))
    }
}

struct LoopReviewLineRow: View {
    let line: LoopReviewFileView.Line
    let code: Bool
    var writable: Bool = false
    let flashed: Bool
    let composing: Bool
    var suggestEdit: (() -> Void)? = nil
    let comment: (() -> Void)?

    var body: some View {
        LoopHover { hovering in
            HStack(alignment: .firstTextBaseline, spacing: 0) {
                HStack(spacing: 4) {
                    Text(line.after.map(String.init) ?? line.before.map(String.init) ?? "")
                        .font(.system(size: 11, design: .monospaced)).foregroundStyle(LoopLook.ink3)
                        .frame(width: 34, alignment: .trailing)
                    ZStack {
                        if let comment, hovering || composing { LoopReviewPlus(active: composing, size: 16, action: comment) }
                    }
                    .frame(width: 18)
                    .animation(.spring(response: 0.25, dampingFraction: 0.8), value: hovering)
                }
                .frame(width: 62, alignment: .trailing)
                Text(line.kind == "add" ? "+" : line.kind == "remove" ? "\u{2212}" : " ")
                    .font(.system(size: 12, design: .monospaced))
                    .foregroundStyle(line.kind == "add" ? LoopLook.lime : line.kind == "remove" ? LoopLook.terracottaSoft : LoopLook.ink3)
                    .frame(width: 18)
                Text(line.text.isEmpty ? " " : line.text)
                    .font(code ? .system(size: 12, design: .monospaced) : LoopReviewStyle.font(13))
                    .foregroundStyle(line.kind == "remove" ? LoopLook.ink2 : LoopLook.ink)
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.trailing, writable && hovering && !composing && suggestEdit != nil ? 8 : 16)
                if writable, let suggestEdit, hovering, !composing {
                    Button(action: suggestEdit) {
                        HStack(spacing: 4) {
                            Image(systemName: "pencil").font(.system(size: 10, weight: .semibold))
                            Text("Suggest edit").font(LoopReviewStyle.font(11.5, .medium))
                        }
                        .foregroundStyle(LoopLook.onSky)
                        .padding(.horizontal, 8).frame(height: 22)
                        .background(Capsule().fill(LoopLook.sky))
                        .contentShape(Capsule())
                    }
                    .buttonStyle(.plain)
                    .padding(.trailing, 14)
                    .transition(.opacity.combined(with: .scale(scale: 0.92)))
                }
            }
            .padding(.vertical, 3)
            .frame(minHeight: code ? 22 : 24)
            .background(background)
            .animation(.easeOut(duration: 0.2), value: composing)
            .contextMenu {
                if writable, let suggestEdit { Button("Suggest edit", action: suggestEdit) }
                if let comment { Button("Comment on line", action: comment) }
            }
        }
    }

    private var background: Color {
        if flashed { return LoopLook.lime.opacity(0.32) }
        if composing { return LoopLook.sky.opacity(0.14) }
        switch line.kind {
        case "add": return LoopLook.lime.opacity(0.075)
        case "remove": return LoopLook.terracotta.opacity(0.12)
        default: return .clear
        }
    }
}

// MARK: Sheets

struct LoopReviewSheetBody: View {
    @ObservedObject var model: LoopReviewModel
    let store: LoopStore
    let file: LoopReviewFileView
    let grid: LoopReviewFileView.Grid
    @Binding var composing: LoopReviewPlace?
    let send: (LoopReviewPlace, String, String?) -> Void
    @State private var width: CGFloat = 900

    private static let gutter: CGFloat = 40

    var body: some View {
        let threadsByRow = Dictionary(grouping: file.threads.filter { $0.position?.row != nil }, by: { thread -> String in
            let row = thread.position!.row!
            return grid.csv ? "\(row)" : "\(thread.position?.sheet ?? "")\u{0}\(row)"
        })
        ScrollView(.horizontal, showsIndicators: true) {
            // A plain stack: a lazy one inside a sideways scroll left rows undrawn, and the grid is short.
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(grid.sheets.enumerated()), id: \.offset) { _, sheet in
                    if !grid.csv {
                        HStack(spacing: 8) {
                            Image(systemName: "tablecells").font(.system(size: 11.5)).foregroundStyle(LoopLook.ink3)
                            Text(sheet.name).font(LoopReviewStyle.font(12, .medium)).foregroundStyle(LoopLook.ink2)
                        }
                        .padding(.horizontal, 16).frame(maxWidth: .infinity, minHeight: 28, alignment: .leading)
                        .background(LoopLook.raise.opacity(0.4))
                    }
                    ForEach(Array(sheet.hunks.enumerated()), id: \.offset) { index, hunk in
                        if index > 0 { gap }
                        let widths = columnWidths(hunk)
                        letters(hunk, widths)
                        if let heading = hunk.heading {
                            LoopReviewSheetRow(file: file, sheet: sheet.name, csv: grid.csv, number: heading.number, kind: "heading",
                                                cells: heading.cells.map { LoopReviewFileView.Cell(value: $0) }, columns: hunk.columns,
                                                widths: widths, model: model, composing: $composing)
                            gap
                        }
                        ForEach(Array(hunk.rows.enumerated()), id: \.offset) { _, row in
                            LoopReviewSheetRow(file: file, sheet: sheet.name, csv: grid.csv, number: row.number, kind: row.kind,
                                                cells: row.cells, columns: hunk.columns, widths: widths, model: model, composing: $composing)
                            let rowKey = grid.csv ? "\(row.number)" : "\(sheet.name)\u{0}\(row.number)"
                            let here = threadsByRow[rowKey] ?? []
                            let open = composing.flatMap { place in
                                (place.anchor["row"] as? Int) == row.number && (grid.csv || (place.anchor["sheet"] as? String) == sheet.name) ? place : nil
                            }
                            let targetPlace = open ?? askedPlace(sheet.name, row.number)
                            if !here.isEmpty || targetPlace != nil {
                                LoopReviewPinned(model: model, store: store, file: file, threads: here, place: targetPlace,
                                                  composing: $composing, send: send)
                            }
                        }
                    }
                }
                if grid.truncated {
                    Text("Only the first of these changes are shown.").font(LoopReviewStyle.font(12)).foregroundStyle(LoopLook.ink3)
                        .padding(.horizontal, LoopReviewStyle.inset).frame(maxWidth: .infinity, minHeight: 34, alignment: .leading)
                }
            }
            .frame(minWidth: max(320, width), alignment: .leading)
        }
        .background(GeometryReader { proxy in Color.clear.preference(key: LoopReviewWidthKey.self, value: proxy.size.width) })
        .onPreferenceChange(LoopReviewWidthKey.self) { width = $0 }
    }

    /// A place in this row the AI writer is at work on, so its line shows under the row.
    private func askedPlace(_ sheet: String, _ row: Int) -> LoopReviewPlace? {
        let prefix = "\(file.path)|cell|"
        for key in model.asking where key.hasPrefix(prefix) {
            let parts = key.dropFirst(prefix.count).split(separator: "|", omittingEmptySubsequences: false).map(String.init)
            guard parts.count >= 3, parts[1] == "\(row)", let column = Int(parts[2]) else { continue }
            return place(sheet: grid.csv ? file.path : sheet, row: row, column: column, value: nil)
        }
        return nil
    }

    func place(sheet: String, row: Int, column: Int, value: String?) -> LoopReviewPlace {
        LoopReviewSheetRow.place(file: file, sheet: sheet, csv: grid.csv, row: row, column: column, value: value)
    }

    /// Each column as wide as the widest thing it shows, with room for the + to comment, within limits, so
    /// a sheet of short values stays a small grid rather than stretching across the review.
    private func columnWidths(_ hunk: LoopReviewFileView.SheetHunk) -> [CGFloat] {
        hunk.columns.indices.map { index in
            var widest = Self.measure(hunk.columns[index].letter, size: 11)
            if let heading = hunk.heading, index < heading.cells.count {
                widest = max(widest, Self.measure(heading.cells[index], size: 12, weight: .medium))
            }
            for row in hunk.rows where index < row.cells.count {
                let cell = row.cells[index]
                widest = max(widest, Self.measure(cell.value.isEmpty && cell.changed == true ? "empty" : cell.value, size: 13))
                if let before = cell.before { widest = max(widest, Self.measure(before.isEmpty ? "empty" : before, size: 11)) }
            }
            return min(index == 0 ? 280 : 220, max(56, ceil(widest) + 18 + 18))
        }
    }

    private static func measure(_ text: String, size: CGFloat, weight: NSFont.Weight = .regular) -> CGFloat {
        (text as NSString).size(withAttributes: [.font: NSFont.systemFont(ofSize: size, weight: weight)]).width
    }

    private func letters(_ hunk: LoopReviewFileView.SheetHunk, _ widths: [CGFloat]) -> some View {
        HStack(spacing: 0) {
            Color.clear.frame(width: Self.gutter)
            ForEach(Array(hunk.columns.enumerated()), id: \.offset) { index, column in
                let skipped = index > 0 && column.index != hunk.columns[index - 1].index + 1
                Text(skipped ? "\u{22EF} \(column.letter)" : column.letter).font(LoopReviewStyle.font(11, .medium)).foregroundStyle(LoopLook.ink3)
                    .frame(width: widths[index], height: 22)
                    .overlay(Rectangle().strokeBorder(LoopLook.line2, lineWidth: 0.5))
            }
            Spacer(minLength: 0)
        }
        .background(LoopLook.raise.opacity(0.3))
    }

    private var gap: some View {
        Text("\u{22EF}").font(LoopReviewStyle.font(12)).foregroundStyle(LoopLook.ink3)
            .padding(.leading, 18).frame(maxWidth: .infinity, minHeight: 18, alignment: .leading)
    }
}

struct LoopReviewWidthKey: PreferenceKey {
    static var defaultValue: CGFloat = 900
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = nextValue() }
}

struct LoopReviewSheetRow: View {
    let file: LoopReviewFileView
    let sheet: String
    let csv: Bool
    let number: Int
    /// same, modified, added, removed, or heading for the sheet's column names.
    let kind: String
    let cells: [LoopReviewFileView.Cell]
    let columns: [LoopReviewFileView.Column]
    let widths: [CGFloat]
    @ObservedObject var model: LoopReviewModel
    @Binding var composing: LoopReviewPlace?

    static func place(file: LoopReviewFileView, sheet: String, csv: Bool, row: Int, column: Int, value: String?) -> LoopReviewPlace {
        var anchor: [String: Any] = ["kind": "cell", "sheet": sheet, "row": row, "column": column]
        if let value { anchor["value"] = value }
        let letter = LoopReviewSheetRow.letter(column)
        return LoopReviewPlace(path: file.path, anchor: anchor, label: csv ? "\(letter)\(row)" : "\(sheet)!\(letter)\(row)", current: value)
    }

    static func letter(_ index: Int) -> String {
        var letters = ""
        var number = index + 1
        while number > 0 {
            letters = String(UnicodeScalar(UInt8(65 + (number - 1) % 26))) + letters
            number = (number - 1) / 26
        }
        return letters
    }

    var body: some View {
        HStack(spacing: 0) {
            HStack(spacing: 3) {
                if kind == "added" || kind == "removed" {
                    Text(kind == "added" ? "+" : "\u{2212}").font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(kind == "added" ? LoopLook.lime : LoopLook.terracottaSoft)
                }
                Text("\(number)").font(LoopReviewStyle.font(11)).foregroundStyle(LoopLook.ink3)
            }
            .frame(width: 32, alignment: .trailing).padding(.trailing, 8)
            ForEach(Array(cells.enumerated()), id: \.offset) { index, cell in
                let column = columns[index].index
                let place = Self.place(file: file, sheet: csv ? file.path : sheet, csv: csv, row: number, column: column, value: cell.value)
                LoopReviewCellView(cell: cell, width: widths[index], rowKind: kind, label: index == 0,
                                    flashed: model.flashed == LoopReviewModel.flashKey(file.path, sheet: csv ? file.path : sheet, row: number, column: column),
                                    composing: composing == place,
                                    comment: kind == "removed" || kind == "heading" ? nil : {
                                        withAnimation(.spring(response: 0.4, dampingFraction: 0.88)) { composing = place }
                                    })
            }
            Spacer(minLength: 0)
        }
        .background(kind == "added" ? LoopLook.lime.opacity(0.06) : kind == "removed" ? LoopLook.terracotta.opacity(0.09)
                    : kind == "heading" ? LoopLook.raise.opacity(0.25) : .clear)
    }
}

struct LoopReviewCellView: View {
    let cell: LoopReviewFileView.Cell
    let width: CGFloat
    let rowKind: String
    /// The sheet's label column, read as words.
    let label: Bool
    let flashed: Bool
    let composing: Bool
    let comment: (() -> Void)?

    private var changed: Bool { cell.changed == true }
    private var recalculated: Bool { cell.recalculated == true }
    private var numeric: Bool { !label && Double(cell.value.replacingOccurrences(of: ",", with: "")) != nil }

    var body: some View {
        LoopHover { hovering in
            ZStack(alignment: .topTrailing) {
                VStack(alignment: numeric ? .trailing : .leading, spacing: 1) {
                    if changed {
                        Text(cell.before?.isEmpty == false ? cell.before! : "empty")
                            .font(LoopReviewStyle.font(11)).foregroundStyle(LoopLook.ink3)
                            .strikethrough(cell.before?.isEmpty == false, color: LoopLook.terracottaSoft)
                    }
                    Text(cell.value.isEmpty && changed ? "empty" : cell.value)
                        .font(LoopReviewStyle.font(rowKind == "heading" ? 12 : 13, rowKind == "heading" ? .medium : .regular))
                        .foregroundStyle(rowKind == "removed" || rowKind == "heading" ? LoopLook.ink2 : LoopLook.ink)
                        .strikethrough(rowKind == "removed", color: LoopLook.terracottaSoft)
                }
                .lineLimit(1).truncationMode(.tail)
                .padding(.horizontal, 9)
                .frame(width: width, alignment: numeric ? .trailing : .leading)
                .frame(maxHeight: .infinity)
                if recalculated {
                    Text("\u{0192}").font(LoopReviewStyle.font(10.5, .medium)).foregroundStyle(LoopLook.sky.opacity(0.8))
                        .padding(4).frame(maxWidth: .infinity, alignment: .topLeading)
                        .help("A formula: its value changed because the cells it works from did")
                }
                if let comment, hovering || composing {
                    LoopReviewPlus(active: composing, size: 15, action: comment).padding(3)
                }
            }
            .frame(width: width, height: changed ? 40 : 28)
            .background(background)
            .overlay(Rectangle().strokeBorder(composing ? LoopLook.sky : LoopLook.line2, lineWidth: composing ? 1.5 : 0.5))
            .contentShape(Rectangle())
            .onTapGesture(count: 2) { comment?() }
            .animation(.spring(response: 0.25, dampingFraction: 0.8), value: hovering)
        }
    }

    private var background: Color {
        if flashed { return LoopLook.lime.opacity(0.34) }
        if composing { return LoopLook.sky.opacity(0.12) }
        if changed && recalculated { return LoopLook.sky.opacity(0.07) }
        if changed { return LoopLook.lime.opacity(0.13) }
        return .clear
    }
}

// MARK: Passages and values

struct LoopReviewValuesBody: View {
    @ObservedObject var model: LoopReviewModel
    let store: LoopStore
    let file: LoopReviewFileView
    let values: [LoopReviewFileView.Value]
    @Binding var composing: LoopReviewPlace?
    let send: (LoopReviewPlace, String, String?) -> Void

    var body: some View {
        let threadsByValue = Dictionary(grouping: file.threads, by: { "\($0.position?.place ?? "")\u{0}\($0.position?.label ?? "")" })
        LazyVStack(spacing: 0) {
            ForEach(Array(values.enumerated()), id: \.offset) { _, value in
                let place = LoopReviewPlace(path: file.path, anchor: anchor(value), label: [value.place, value.label].compactMap { $0 }.joined(separator: " \u{00B7} "),
                                             current: value.after)
                LoopReviewValueRow(value: value, composing: composing == place) {
                    withAnimation(.spring(response: 0.4, dampingFraction: 0.88)) { composing = place }
                }
                let here = threadsByValue["\(value.place ?? "")\u{0}\(value.label ?? "")"] ?? []
                if !here.isEmpty || composing == place {
                    LoopReviewPinned(model: model, store: store, file: file,
                                      threads: here,
                                      place: place, composing: $composing, send: send)
                }
            }
            if file.valueCount > values.count {
                Text("And \((file.valueCount - values.count).formatted()) more.").font(LoopReviewStyle.font(12)).foregroundStyle(LoopLook.ink3)
                    .padding(.horizontal, LoopReviewStyle.inset).frame(maxWidth: .infinity, minHeight: 34, alignment: .leading)
            }
        }
    }

    private func anchor(_ value: LoopReviewFileView.Value) -> [String: Any] {
        var anchor: [String: Any] = ["kind": "value"]
        if let place = value.place { anchor["place"] = place }
        if let label = value.label { anchor["label"] = label }
        if let after = value.after { anchor["value"] = after }
        return anchor
    }
}

struct LoopReviewValueRow: View {
    let value: LoopReviewFileView.Value
    let composing: Bool
    let comment: () -> Void

    var body: some View {
        LoopHover { hovering in
            HStack(alignment: .top, spacing: 0) {
                ZStack {
                    if value.after != nil && (hovering || composing) { LoopReviewPlus(active: composing, action: comment) }
                }
                .frame(width: 40, alignment: .center).padding(.top, 1)
                .animation(.spring(response: 0.25, dampingFraction: 0.8), value: hovering)
                VStack(alignment: .leading, spacing: 6) {
                    HStack(spacing: 8) {
                        if let place = value.place { Text(place).font(LoopReviewStyle.font(12, .medium)).foregroundStyle(LoopLook.ink2) }
                        // A passage is labelled by its own words, which the lines below already show.
                        if let label = value.label, label != value.after, label != value.before {
                            Text(label).font(LoopReviewStyle.font(12)).foregroundStyle(LoopLook.ink3).lineLimit(1)
                        }
                        if value.recalculated == true { Text("Recalculated").font(LoopReviewStyle.font(11.5)).foregroundStyle(LoopLook.sky.opacity(0.8)) }
                    }
                    if let before = value.before { passage(before, mark: "\u{2212}", tint: LoopLook.terracotta.opacity(0.13), sign: LoopLook.terracottaSoft) }
                    if let after = value.after { passage(after, mark: "+", tint: LoopLook.lime.opacity(0.09), sign: LoopLook.lime) }
                }
                .padding(.trailing, 16)
            }
            .padding(.vertical, 10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(composing ? LoopLook.sky.opacity(0.08) : .clear)
            .overlay(alignment: .top) { LoopReviewStyle.edge.frame(height: 1) }
        }
    }

    private func passage(_ text: String, mark: String, tint: Color, sign: Color) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text(mark).foregroundStyle(sign).frame(width: 10)
            Text(text).foregroundStyle(LoopLook.ink).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .font(LoopReviewStyle.font(13))
        .padding(.horizontal, 10).padding(.vertical, 5)
        .background(RoundedRectangle(cornerRadius: 7, style: .continuous).fill(tint))
    }
}
