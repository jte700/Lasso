// The screen of The Loop's terminal: what the lasso shell writes (text,
// cursor moves, clears, colours) read into a grid of cells the size of the
// pane, with the rows that scroll off kept above it. It understands what the
// CLI writes, as test/fixtures/screen.js does, and the little more a
// terminal needs around it: wrapping at the edge, scrolling at the foot, the
// cursor hidden and shown, bracketed paste, a held redraw, and narrowing as
// Terminal.app does. Widths follow the CLI's own rule (src/cli/style.js).

import Foundation

/// A colour a cell's text or ground is painted in.
enum LoopTerminalColor: Equatable {
    case rgb(UInt8, UInt8, UInt8)
    /// One of the 256 numbered colours.
    case palette(UInt8)
}

struct LoopTerminalStyle: Equatable {
    var foreground: LoopTerminalColor?
    var background: LoopTerminalColor?
    var bold = false
    var dim = false
    var italic = false
    var underline = false
    var strike = false
    var inverse = false
}

struct LoopTerminalCell: Equatable {
    /// What the cell shows: one character with any marks that join it; empty
    /// for the second half of a wide character.
    var text: String
    var style: LoopTerminalStyle
    /// Whether it is the first half of a character two columns wide.
    var wide = false

    static let blank = LoopTerminalCell(text: " ", style: LoopTerminalStyle())
}

final class LoopTerminalScreen {
    private(set) var columns: Int
    private(set) var rows: Int
    /// The rows that have scrolled off the top, oldest first.
    private(set) var history: [[LoopTerminalCell]] = []
    /// The rows on screen, exactly `rows` of them.
    private(set) var screen: [[LoopTerminalCell]]
    /// The caret, within the screen.
    private(set) var cursor = (row: 0, column: 0)
    private(set) var cursorShown = true
    /// Whether the shell asked for pastes to be marked as pastes.
    private(set) var bracketedPaste = false
    /// Whether the shell is in the middle of a redraw it asked to be shown whole.
    private(set) var holding = false
    /// What the screen asks to be written back to the shell, such as where the caret is.
    var reply: (String) -> Void = { _ in }

    static let historyLimit = 5000

    private var style = LoopTerminalStyle()
    /// At the last column, the next character goes on the row below.
    private var pendingWrap = false
    private var saved = (row: 0, column: 0)
    private var bytes = Data()
    private var sequence = ""
    private enum State { case text, escape, csi, osc, oscEscape }
    private var state = State.text

    init(columns: Int = 80, rows: Int = 24) {
        self.columns = max(1, columns)
        self.rows = max(1, rows)
        screen = Array(repeating: [], count: max(1, rows))
    }

    // MARK: Reading what the shell writes

    func feed(_ data: Data) {
        bytes.append(data)
        // A character's bytes may straddle two reads; keep an unfinished one for the next.
        var end = bytes.count
        for back in 1...min(3, bytes.count) {
            let byte = bytes[bytes.count - back]
            if byte & 0xC0 == 0x80 { continue }
            let needed = byte >= 0xF0 ? 4 : byte >= 0xE0 ? 3 : byte >= 0xC0 ? 2 : 1
            if needed > back { end = bytes.count - back }
            break
        }
        let text = String(decoding: bytes.prefix(end), as: UTF8.self)
        bytes = Data(bytes.suffix(from: bytes.startIndex + end))
        feed(text)
    }

    func feed(_ text: String) {
        for scalar in text.unicodeScalars { take(scalar) }
    }

    private func take(_ scalar: Unicode.Scalar) {
        switch state {
        case .text:
            switch scalar.value {
            case 0x1B: state = .escape; sequence = ""
            case 0x0A, 0x0B, 0x0C: lineFeed()
            case 0x0D: pendingWrap = false; cursor.column = 0
            case 0x08: pendingWrap = false; cursor.column = max(0, cursor.column - 1)
            case 0x09: pendingWrap = false; cursor.column = min(columns - 1, (cursor.column / 8 + 1) * 8)
            case 0..<0x20, 0x7F: break
            default: put(scalar)
            }
        case .escape:
            switch scalar {
            case "[": state = .csi; sequence = ""
            case "]": state = .osc
            case "7": saved = cursor; state = .text
            case "8": cursor = saved; pendingWrap = false; state = .text
            case "M": reverseIndex(); state = .text
            case "c": reset(); state = .text
            default: state = .text
            }
        case .csi:
            if (0x40...0x7E).contains(scalar.value) {
                control(sequence, final: Character(scalar))
                state = .text
            } else {
                sequence.unicodeScalars.append(scalar)
                if sequence.count > 64 { state = .text }
            }
        case .osc:
            if scalar.value == 0x07 { state = .text } else if scalar.value == 0x1B { state = .oscEscape }
        case .oscEscape:
            state = scalar == "\\" ? .text : .osc
        }
    }

    // MARK: Writing characters

    private func put(_ scalar: Unicode.Scalar) {
        let code = scalar.value
        if Self.zeroWidth(code) {
            // A mark joins the character before it, the first half of a wide one.
            var column = pendingWrap ? cursor.column : cursor.column - 1
            guard column >= 0, column < screen[cursor.row].count else { return }
            if screen[cursor.row][column].text.isEmpty, column > 0 { column -= 1 }
            screen[cursor.row][column].text.unicodeScalars.append(scalar)
            return
        }
        let width = Self.wide(code) ? 2 : 1
        if pendingWrap || cursor.column + width > columns {
            pendingWrap = false
            cursor.column = 0
            lineFeed()
        }
        fill(row: cursor.row, to: cursor.column + width)
        screen[cursor.row][cursor.column] = LoopTerminalCell(text: String(scalar), style: style, wide: width == 2)
        if width == 2 { screen[cursor.row][cursor.column + 1] = LoopTerminalCell(text: "", style: style) }
        if cursor.column + width >= columns {
            cursor.column = columns - 1
            pendingWrap = true
        } else {
            cursor.column += width
        }
    }

    private func fill(row: Int, to count: Int) {
        while screen[row].count < min(count, columns) { screen[row].append(.blank) }
    }

    private func lineFeed() {
        pendingWrap = false
        if cursor.row == rows - 1 {
            history.append(screen.removeFirst())
            screen.append([])
            if history.count > Self.historyLimit { history.removeFirst(history.count - Self.historyLimit) }
        } else {
            cursor.row += 1
        }
    }

    private func reverseIndex() {
        pendingWrap = false
        if cursor.row == 0 {
            screen.removeLast()
            screen.insert([], at: 0)
        } else {
            cursor.row -= 1
        }
    }

    private func reset() {
        style = LoopTerminalStyle()
        screen = Array(repeating: [], count: rows)
        cursor = (0, 0)
        cursorShown = true
        pendingWrap = false
    }

    // MARK: Control sequences

    private func control(_ body: String, final: Character) {
        let isPrivate = body.hasPrefix("?")
        let numbers = body.trimmingCharacters(in: CharacterSet(charactersIn: "?>= !\"#$%&'()*+,-./"))
            .split(separator: ";", omittingEmptySubsequences: false).map { Int($0) ?? 0 }
        let first = numbers.first ?? 0
        if isPrivate {
            let on = final == "h"
            guard on || final == "l" else { return }
            for mode in numbers {
                switch mode {
                case 25: cursorShown = on
                case 2004: bracketedPaste = on
                case 2026: holding = on
                default: break
                }
            }
            return
        }
        pendingWrap = false
        switch final {
        case "A": cursor.row = max(0, cursor.row - max(1, first))
        case "B", "e": cursor.row = min(rows - 1, cursor.row + max(1, first))
        case "C", "a": cursor.column = min(columns - 1, cursor.column + max(1, first))
        case "D": cursor.column = max(0, cursor.column - max(1, first))
        case "E": cursor.row = min(rows - 1, cursor.row + max(1, first)); cursor.column = 0
        case "F": cursor.row = max(0, cursor.row - max(1, first)); cursor.column = 0
        case "G", "`": cursor.column = max(0, min(columns - 1, max(1, first) - 1))
        case "d": cursor.row = max(0, min(rows - 1, max(1, first) - 1))
        case "H", "f":
            cursor.row = max(0, min(rows - 1, max(1, numbers.first ?? 1) - 1))
            cursor.column = max(0, min(columns - 1, max(1, numbers.count > 1 ? numbers[1] : 1) - 1))
        case "J": eraseScreen(first)
        case "K": eraseLine(first)
        case "X":
            let row = cursor.row
            fill(row: row, to: cursor.column + max(1, first))
            for column in cursor.column..<min(screen[row].count, cursor.column + max(1, first)) { screen[row][column] = .blank }
        case "m": select(numbers.isEmpty ? [0] : numbers)
        case "s": saved = cursor
        case "u": cursor = saved
        case "n" where first == 6: reply("\u{1B}[\(cursor.row + 1);\(cursor.column + 1)R")
        default: break
        }
    }

    private func eraseScreen(_ mode: Int) {
        switch mode {
        case 1:
            for row in 0..<cursor.row { screen[row] = [] }
            eraseLine(1)
        case 2:
            screen = Array(repeating: [], count: rows)
        case 3:
            screen = Array(repeating: [], count: rows)
            history = []
        default:
            eraseLine(0)
            for row in (cursor.row + 1)..<rows { screen[row] = [] }
        }
    }

    private func eraseLine(_ mode: Int) {
        let row = cursor.row
        switch mode {
        case 1:
            fill(row: row, to: cursor.column + 1)
            for column in 0...min(cursor.column, screen[row].count - 1) { screen[row][column] = .blank }
        case 2:
            screen[row] = []
        default:
            if cursor.column < screen[row].count { screen[row].removeSubrange(cursor.column...) }
        }
    }

    private func select(_ codes: [Int]) {
        var index = 0
        while index < codes.count {
            let code = codes[index]
            switch code {
            case 0: style = LoopTerminalStyle()
            case 1: style.bold = true
            case 2: style.dim = true
            case 3: style.italic = true
            case 4: style.underline = true
            case 7: style.inverse = true
            case 9: style.strike = true
            case 22: style.bold = false; style.dim = false
            case 23: style.italic = false
            case 24: style.underline = false
            case 27: style.inverse = false
            case 29: style.strike = false
            case 30...37: style.foreground = .palette(UInt8(code - 30))
            case 39: style.foreground = nil
            case 40...47: style.background = .palette(UInt8(code - 40))
            case 49: style.background = nil
            case 90...97: style.foreground = .palette(UInt8(code - 90 + 8))
            case 100...107: style.background = .palette(UInt8(code - 100 + 8))
            case 38, 48:
                var color: LoopTerminalColor?
                if index + 1 < codes.count, codes[index + 1] == 2, index + 4 < codes.count {
                    color = .rgb(UInt8(clamping: codes[index + 2]), UInt8(clamping: codes[index + 3]), UInt8(clamping: codes[index + 4]))
                    index += 4
                } else if index + 1 < codes.count, codes[index + 1] == 5, index + 2 < codes.count {
                    color = .palette(UInt8(clamping: codes[index + 2]))
                    index += 2
                }
                if code == 38 { style.foreground = color } else { style.background = color }
            default: break
            }
            index += 1
        }
    }

    // MARK: Size

    /// Narrows or widens the screen as Terminal.app does: a row wider than the
    /// new width is wrapped onto the rows under it, the caret moving with its
    /// text, and rows that no longer fit go up into the history.
    func resize(columns newColumns: Int, rows newRows: Int) {
        let newColumns = max(1, newColumns), newRows = max(1, newRows)
        guard newColumns != columns || newRows != rows else { return }
        var lines: [[LoopTerminalCell]] = []
        var caret = (row: 0, column: 0)
        for (index, row) in screen.enumerated() {
            if index == cursor.row {
                caret = (lines.count + cursor.column / newColumns, cursor.column % newColumns)
            }
            if row.count <= newColumns {
                lines.append(row)
            } else {
                stride(from: 0, to: row.count, by: newColumns).forEach { start in
                    lines.append(Array(row[start..<min(row.count, start + newColumns)]))
                }
            }
        }
        // Blank rows below the caret are dropped first, so the caret's row stays in view.
        while lines.count > caret.row + 1, lines.last?.isEmpty == true, lines.count > newRows { lines.removeLast() }
        if lines.count > newRows {
            let off = lines.count - newRows
            history.append(contentsOf: lines.prefix(off))
            lines.removeFirst(off)
            caret.row -= off
        }
        while lines.count < newRows { lines.append([]) }
        screen = lines
        columns = newColumns
        rows = newRows
        cursor = (max(0, min(newRows - 1, caret.row)), max(0, min(newColumns - 1, caret.column)))
        pendingWrap = false
        if history.count > Self.historyLimit { history.removeFirst(history.count - Self.historyLimit) }
    }

    // MARK: Reading the screen

    /// The screen's rows as plain text, trailing spaces removed.
    func lines() -> [String] {
        screen.map { row in
            let text = row.map(\.text).joined()
            return String(text.reversed().drop(while: { $0 == " " }).reversed())
        }
    }

    /// Every row, history first, then the screen.
    var allRows: [[LoopTerminalCell]] { history + screen }

    /// The last row of the screen with anything drawn in it, or -1 when it is empty.
    private var lastUsedRow: Int {
        screen.lastIndex { row in row.contains { ($0.text != " " && !$0.text.isEmpty) || $0.style.background != nil } } ?? -1
    }

    /// A new shell starts on a clean screen: what the last one left goes up
    /// into the rows above, and the modes it set are cleared.
    func beginAfresh() {
        history.append(contentsOf: screen.prefix(lastUsedRow + 1))
        if history.count > Self.historyLimit { history.removeFirst(history.count - Self.historyLimit) }
        reset()
        saved = (0, 0)
        bracketedPaste = false
        holding = false
    }

    /// Puts the caret at the start of the row below everything drawn, so a
    /// line of the pane's own never lands inside what the shell left, such as its prompt box.
    func moveBelowContent() {
        let below = lastUsedRow + 1
        style = LoopTerminalStyle()
        if below < rows {
            pendingWrap = false
            cursor = (below, 0)
        } else {
            cursor = (rows - 1, 0)
            lineFeed()
        }
    }

    // MARK: Widths, as the CLI counts them

    /// CJK, Hangul, full-width forms and most emoji take two columns.
    static func wide(_ code: UInt32) -> Bool {
        (0x1100...0x115F).contains(code) || ((0x2E80...0xA4CF).contains(code) && code != 0x303F)
            || (0xAC00...0xD7A3).contains(code) || (0xF900...0xFAFF).contains(code) || (0xFE30...0xFE4F).contains(code)
            || (0xFF00...0xFF60).contains(code) || (0xFFE0...0xFFE6).contains(code)
            || (0x1F300...0x1F64F).contains(code) || (0x1F900...0x1F9FF).contains(code) || (0x20000...0x3FFFD).contains(code)
    }

    static func zeroWidth(_ code: UInt32) -> Bool {
        (0x300...0x36F).contains(code) || code == 0x200D || (0xFE00...0xFE0F).contains(code)
    }
}
