// The terminal pane beside The Loop's page: the lasso shell's screen drawn
// cell by cell in a monospaced face (a terminal shows code, so it is the one
// place The Loop uses one), half blocks drawn as exact rectangles so the
// mascot stays crisp, the caret as a bar. Keys go to the shell as a terminal
// sends them; ⌘V pastes, a file dropped on it types its path (the shell runs
// whence or log on it), the scroll wheel looks back, and a drag selects text
// for ⌘C. The pane's head says what it is and closes it.

import Cocoa
import SwiftUI

/// The pane: a head with its name and buttons, and the terminal.
struct LoopTerminalPane: View {
    let session: LoopTerminalSession
    let close: () -> Void

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                MascotMarkShape().fill(LoopLook.sky).frame(width: 15, height: 15)
                Text("lasso").font(LoopTreeStyle.font(13, .semibold)).foregroundStyle(LoopTheme.ink)
                Text("Terminal").font(LoopTreeStyle.font(12.5)).foregroundStyle(LoopTheme.tertiaryInk)
                Spacer(minLength: 4)
                Button(action: close) {
                    LoopLucideIcon(icon: .x, size: 14, color: LoopTheme.secondaryInk)
                }
                .buttonStyle(LoopSidebarToolStyle())
                .help("Close the terminal (\u{2303}`)")
                .accessibilityLabel("Close Terminal")
            }
            .padding(.leading, 14)
            .padding(.trailing, 8)
            .frame(height: LoopTheme.titlebarHeight)
            .background(LoopWindowDragArea())
            LoopTerminalRepresentable(session: session)
                .padding(.leading, 10)
                .padding(.bottom, 8)
        }
        .background(LoopTheme.surface)
    }
}

struct LoopTerminalRepresentable: NSViewRepresentable {
    let session: LoopTerminalSession

    func makeNSView(context: Context) -> LoopTerminalNSView { LoopTerminalNSView(session: session) }
    func updateNSView(_ view: LoopTerminalNSView, context: Context) {}
}

final class LoopTerminalNSView: NSView {
    let session: LoopTerminalSession
    private var font = NSFont.monospacedSystemFont(ofSize: 12.5, weight: .regular)
    private var boldFont = NSFont.monospacedSystemFont(ofSize: 12.5, weight: .semibold)
    private var cell = CGSize(width: 7.5, height: 16)
    /// How many rows above the screen the view is showing; 0 follows the shell.
    private var lookBack = 0
    /// A selection, from one cell to another, counted in all rows (history, then screen).
    private var selection: (start: (row: Int, column: Int), end: (row: Int, column: Int))?
    private var redraw: DispatchWorkItem?
    /// A size waiting to settle before the shell is told of it.
    private var pendingSize: DispatchWorkItem?
    /// Waits for a window made ahead of time, and not yet shown, to come on screen.
    private var shownObserver: NSObjectProtocol?

    static let ground = NSColor(srgbRed: 0x0B / 255, green: 0x0B / 255, blue: 0x0A / 255, alpha: 1)
    static let ink = NSColor(srgbRed: 0xF1 / 255, green: 0xEA / 255, blue: 0xCB / 255, alpha: 1)
    static let caret = NSColor(srgbRed: 0x8E / 255, green: 0xC5 / 255, blue: 0xF4 / 255, alpha: 1)

    init(session: LoopTerminalSession) {
        self.session = session
        super.init(frame: .zero)
        wantsLayer = true
        layer?.backgroundColor = Self.ground.cgColor
        measure()
        registerForDraggedTypes([.fileURL])
        session.changed = { [weak self] in self?.screenChanged() }
    }

    required init?(coder: NSCoder) { nil }

    override var isFlipped: Bool { true }
    override var acceptsFirstResponder: Bool { true }

    private func measure() {
        let glyph = ("M" as NSString).size(withAttributes: [.font: font])
        cell = CGSize(width: ceil(glyph.width * 100) / 100, height: ceil(font.ascender - font.descender + 3))
    }

    /// The screen's size in cells for this view's size.
    private var grid: (columns: Int, rows: Int) {
        (max(20, Int((bounds.width - 4) / cell.width)), max(4, Int((bounds.height - 4) / cell.height)))
    }

    override func setFrameSize(_ newSize: NSSize) {
        super.setFrameSize(newSize)
        needsDisplay = true
        settleSize()
    }

    /// The pane's size reaches the screen and the shell only once it has
    /// settled: a pane being laid out or sliding in passes through sizes the
    /// shell should never see, since narrowing the screen re-wraps every row on it.
    private func settleSize() {
        pendingSize?.cancel()
        let work = DispatchWorkItem { [weak self] in
            guard let self, self.window != nil, self.bounds.width > 40, self.bounds.height > 40 else { return }
            let size = self.grid
            self.session.resize(columns: size.columns, rows: size.rows)
        }
        pendingSize = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15, execute: work)
    }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        stopWaitingToShow()
        guard let window else { return }
        // The Loop's window is built ahead of time, hidden, when Lasso starts;
        // the shell starts only once the window is seen.
        guard window.isVisible else {
            shownObserver = NotificationCenter.default.addObserver(
                forName: NSWindow.didChangeOcclusionStateNotification, object: window, queue: .main
            ) { [weak self] _ in
                guard let self, let window = self.window, window.occlusionState.contains(.visible) else { return }
                self.stopWaitingToShow()
                self.startShown()
            }
            return
        }
        startShown()
    }

    private func stopWaitingToShow() {
        if let shownObserver { NotificationCenter.default.removeObserver(shownObserver) }
        shownObserver = nil
    }

    deinit { stopWaitingToShow() }

    /// Starts the shell at the pane's size and takes the keyboard.
    private func startShown() {
        DispatchQueue.main.async { [weak self] in
            guard let self, self.bounds.width > 40 else { return }
            let size = self.grid
            self.session.startIfNew(columns: size.columns, rows: size.rows)
            self.window?.makeFirstResponder(self)
        }
    }

    /// The shell wrote: draw again, unless it is in the middle of a redraw it asked to be shown whole.
    private func screenChanged() {
        lookBack = 0
        redraw?.cancel()
        if session.screen.holding {
            // Shown anyway if the shell never says it has finished.
            let work = DispatchWorkItem { [weak self] in self?.needsDisplay = true }
            redraw = work
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.08, execute: work)
        } else {
            needsDisplay = true
        }
    }

    // MARK: Drawing

    override func draw(_ dirtyRect: NSRect) {
        Self.ground.setFill()
        bounds.fill()
        let screen = session.screen
        let all = screen.allRows
        let top = max(0, all.count - screen.rows - lookBack)
        let visible = Array(all[top..<min(all.count, top + screen.rows)])
        for (index, row) in visible.enumerated() {
            let y = 2 + CGFloat(index) * cell.height
            drawRow(row, at: y, absolute: top + index)
        }
        let caretRow = screen.history.count + screen.cursor.row - top
        if screen.cursorShown, lookBack == 0, caretRow >= 0, caretRow < screen.rows {
            let lit = window?.isKeyWindow == true && window?.firstResponder === self
            (lit ? Self.caret : Self.caret.withAlphaComponent(0.45)).setFill()
            NSRect(x: 2 + CGFloat(screen.cursor.column) * cell.width, y: 2 + CGFloat(caretRow) * cell.height + 1,
                   width: 2, height: cell.height - 2).fill()
        }
    }

    private func drawRow(_ row: [LoopTerminalCell], at y: CGFloat, absolute: Int) {
        var column = 0
        for item in row {
            let x = 2 + CGFloat(column) * cell.width
            let width = cell.width * (item.wide ? 2 : 1)
            var foreground = Self.color(item.style.foreground) ?? Self.ink
            var background = Self.color(item.style.background)
            if item.style.inverse { (foreground, background) = (background ?? Self.ground, foreground) }
            if isSelected(row: absolute, column: column) { background = Self.caret.withAlphaComponent(0.35) }
            if let background {
                background.setFill()
                snapped(NSRect(x: x, y: y, width: width, height: cell.height)).fill()
            }
            if item.style.dim { foreground = foreground.withAlphaComponent(0.55) }
            if !item.text.isEmpty, item.text != " " {
                drawGlyph(item, at: CGPoint(x: x, y: y), color: foreground)
            }
            column += 1
        }
    }

    /// A character: half and whole blocks as rectangles that meet the next row exactly; anything else as text.
    private func drawGlyph(_ item: LoopTerminalCell, at origin: CGPoint, color: NSColor) {
        let rect = NSRect(x: origin.x, y: origin.y, width: cell.width, height: cell.height)
        switch item.text {
        case "\u{2588}": color.setFill(); snapped(rect).fill()
        case "\u{2580}": color.setFill(); snapped(NSRect(x: rect.minX, y: rect.minY, width: rect.width, height: rect.height / 2)).fill()
        case "\u{2584}": color.setFill(); snapped(NSRect(x: rect.minX, y: rect.midY, width: rect.width, height: rect.height / 2)).fill()
        case "\u{258C}": color.setFill(); snapped(NSRect(x: rect.minX, y: rect.minY, width: rect.width / 2, height: rect.height)).fill()
        case "\u{2590}": color.setFill(); snapped(NSRect(x: rect.midX, y: rect.minY, width: rect.width / 2, height: rect.height)).fill()
        default:
            var face = item.style.bold ? boldFont : font
            if item.style.italic { face = NSFontManager.shared.convert(face, toHaveTrait: .italicFontMask) }
            var attributes: [NSAttributedString.Key: Any] = [.font: face, .foregroundColor: color]
            if item.style.underline { attributes[.underlineStyle] = NSUnderlineStyle.single.rawValue }
            if item.style.strike { attributes[.strikethroughStyle] = NSUnderlineStyle.single.rawValue }
            (item.text as NSString).draw(at: CGPoint(x: origin.x, y: origin.y + 1.5), withAttributes: attributes)
        }
    }

    /// A rectangle with its edges on whole screen pixels, so cells side by side meet with no seam between them.
    private func snapped(_ rect: NSRect) -> NSRect {
        backingAlignedRect(rect, options: .alignAllEdgesNearest)
    }

    /// The 16 named colours, tuned for a near-black ground, then the 6-level cube and the greys.
    static func color(_ color: LoopTerminalColor?) -> NSColor? {
        guard let color else { return nil }
        let rgb = { (r: Int, g: Int, b: Int) in
            NSColor(srgbRed: CGFloat(r) / 255, green: CGFloat(g) / 255, blue: CGFloat(b) / 255, alpha: 1)
        }
        switch color {
        case .rgb(let r, let g, let b):
            return rgb(Int(r), Int(g), Int(b))
        case .palette(let index):
            let named = [(0x1E, 0x1E, 0x1C), (0xE0, 0x6C, 0x6C), (0x8F, 0xD1, 0x7F), (0xE8, 0xC2, 0x6A), (0x8E, 0xC5, 0xF4),
                         (0xC4, 0x9C, 0xF2), (0x7F, 0xD4, 0xD0), (0xD9, 0xD5, 0xC8), (0x6B, 0x6A, 0x66), (0xF2, 0x8B, 0x8B),
                         (0xA8, 0xE6, 0x97), (0xF5, 0xD5, 0x84), (0xB0, 0xD8, 0xFA), (0xD7, 0xB6, 0xF7), (0x9E, 0xE6, 0xE2),
                         (0xF6, 0xF4, 0xEC)]
            let value = Int(index)
            if value < 16 { return rgb(named[value].0, named[value].1, named[value].2) }
            if value < 232 {
                let cube = value - 16, level = [0, 95, 135, 175, 215, 255]
                return rgb(level[cube / 36], level[(cube / 6) % 6], level[cube % 6])
            }
            let grey = 8 + (value - 232) * 10
            return rgb(grey, grey, grey)
        }
    }

    // MARK: Keys

    override func keyDown(with event: NSEvent) {
        let modifiers = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
        if modifiers.contains(.command) {
            // Paste, copy and select all here even where no Edit menu passes them on.
            switch event.charactersIgnoringModifiers?.lowercased() {
            case "v": paste(nil)
            case "c": copy(nil)
            case "a": selectAll(nil)
            default: super.keyDown(with: event)
            }
            return
        }
        if !session.running {
            // After the shell ends, Return starts a new one on a clean screen.
            if event.keyCode == 36 { let size = grid; session.restart(columns: size.columns, rows: size.rows) }
            return
        }
        lookBack = 0
        selection = nil
        if let sent = Self.sequence(for: event) { session.send(sent) }
    }

    /// What a terminal sends for a key: arrows and the like as escape codes, Control with a letter as its control character.
    static func sequence(for event: NSEvent) -> String? {
        let modifiers = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
        let option = modifiers.contains(.option)
        switch event.keyCode {
        case 126: return option ? "\u{1B}[1;3A" : "\u{1B}[A"
        case 125: return option ? "\u{1B}[1;3B" : "\u{1B}[B"
        case 124: return option ? "\u{1B}[1;3C" : "\u{1B}[C"
        case 123: return option ? "\u{1B}[1;3D" : "\u{1B}[D"
        case 115: return "\u{1B}[H"
        case 119: return "\u{1B}[F"
        case 116: return "\u{1B}[5~"
        case 121: return "\u{1B}[6~"
        case 117: return "\u{1B}[3~"
        case 36, 76: return "\r"
        case 48: return modifiers.contains(.shift) ? "\u{1B}[Z" : "\t"
        case 51: return option ? "\u{1B}\u{7F}" : "\u{7F}"
        case 53: return "\u{1B}"
        default: break
        }
        if modifiers.contains(.control), let key = event.charactersIgnoringModifiers?.lowercased().unicodeScalars.first {
            if (0x61...0x7A).contains(key.value) { return String(UnicodeScalar(UInt8(key.value - 0x60))) }
            switch key {
            case "[": return "\u{1B}"
            case " ", "@": return "\u{0}"
            default: break
            }
        }
        return event.characters
    }

    @objc func paste(_ sender: Any?) {
        guard session.running, let text = NSPasteboard.general.string(forType: .string) else { return }
        session.paste(text)
    }

    @objc func copy(_ sender: Any?) {
        guard let text = selectedText(), !text.isEmpty else { return }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
    }

    override func selectAll(_ sender: Any?) {
        let all = session.screen.allRows
        selection = ((0, 0), (max(0, all.count - 1), session.screen.columns))
        needsDisplay = true
    }

    // MARK: Pointer

    override func mouseDown(with event: NSEvent) {
        window?.makeFirstResponder(self)
        let place = cellAt(event)
        selection = (place, place)
        needsDisplay = true
    }

    override func mouseDragged(with event: NSEvent) {
        guard let start = selection?.start else { return }
        selection = (start, cellAt(event))
        needsDisplay = true
    }

    override func mouseUp(with event: NSEvent) {
        if let selection, selection.start == selection.end { self.selection = nil; needsDisplay = true }
    }

    override func scrollWheel(with event: NSEvent) {
        let screen = session.screen
        let step = Int((event.scrollingDeltaY / (event.hasPreciseScrollingDeltas ? cell.height : 1)).rounded())
        guard step != 0 else { return }
        lookBack = max(0, min(screen.history.count, lookBack + step))
        needsDisplay = true
    }

    /// The cell under the pointer, counted in all rows.
    private func cellAt(_ event: NSEvent) -> (row: Int, column: Int) {
        let point = convert(event.locationInWindow, from: nil)
        let screen = session.screen
        let top = max(0, screen.allRows.count - screen.rows - lookBack)
        let row = top + max(0, min(screen.rows - 1, Int((point.y - 2) / cell.height)))
        let column = max(0, min(screen.columns, Int(((point.x - 2) / cell.width).rounded())))
        return (row, column)
    }

    private func ordered() -> (start: (row: Int, column: Int), end: (row: Int, column: Int))? {
        guard let selection else { return nil }
        let (a, b) = (selection.start, selection.end)
        return (a.row, a.column) <= (b.row, b.column) ? (a, b) : (b, a)
    }

    private func isSelected(row: Int, column: Int) -> Bool {
        guard let range = ordered() else { return false }
        if row < range.start.row || row > range.end.row { return false }
        if row == range.start.row && column < range.start.column { return false }
        if row == range.end.row && column >= range.end.column { return false }
        return true
    }

    private func selectedText() -> String? {
        guard let range = ordered() else { return nil }
        let all = session.screen.allRows
        var lines: [String] = []
        for row in range.start.row...min(range.end.row, all.count - 1) {
            let cells = all[row]
            let from = row == range.start.row ? range.start.column : 0
            let to = row == range.end.row ? min(range.end.column, cells.count) : cells.count
            let text = from < to ? cells[from..<to].map(\.text).joined() : ""
            lines.append(String(text.reversed().drop(while: { $0 == " " }).reversed()))
        }
        return lines.joined(separator: "\n")
    }

    // MARK: Files dropped on it

    override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
        session.running && sender.draggingPasteboard.canReadObject(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true])
            ? .copy : []
    }

    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        guard let urls = sender.draggingPasteboard.readObjects(forClasses: [NSURL.self],
                                                               options: [.urlReadingFileURLsOnly: true]) as? [URL],
              !urls.isEmpty else { return false }
        // Each path quoted for the shell, as Terminal.app types a dropped file.
        session.paste(urls.map { "'" + $0.path.replacingOccurrences(of: "'", with: "'\\''") + "'" }.joined(separator: " "))
        window?.makeFirstResponder(self)
        return true
    }
}
