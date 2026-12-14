// The lasso shell running behind The Loop's terminal pane: the command the
// app carries (Contents/Resources/bin/lasso, the app's own Node) started in a
// pseudo-terminal the pane's size, what it writes read into the pane's
// screen (LoopTerminalScreen.swift), and what the person types written back.
// A new size is set on the terminal and the shell told with SIGWINCH, as a
// terminal app does; the shell redraws itself. It starts the first time the
// pane shows and keeps running while Lasso does, the pane or the window
// closed or not, so showing the pane again finds the same shell. It ends when
// Lasso quits; once the person leaves it, Return starts a new one on a clean
// screen, and nothing else does.

import Darwin
import Foundation

final class LoopTerminalSession {
    let screen = LoopTerminalScreen()
    /// Called on the main thread each time the screen changes.
    var changed: () -> Void = {}
    private(set) var running = false
    /// Whether a shell has been started at all, so showing the pane again never starts another.
    private(set) var begun = false
    /// How the shell last ended, while it is not running.
    private(set) var ended: Int32?

    private var master: Int32 = -1
    private var process: Process?
    private var reader: DispatchSourceRead?

    init() {
        screen.reply = { [weak self] text in self?.send(text) }
    }

    /// The command to run: the app's own, or (in non-release dev builds) `LOOP_TERMINAL_COMMAND`.
    static func command() -> URL? {
        #if !LASSO_RELEASE
        if let named = ProcessInfo.processInfo.environment["LOOP_TERMINAL_COMMAND"], !named.isEmpty {
            return URL(fileURLWithPath: named)
        }
        #endif
        guard let carried = Bundle.main.resourceURL?.appendingPathComponent("bin/lasso"),
              FileManager.default.isExecutableFile(atPath: carried.path) else { return nil }
        return carried
    }

    /// The pane is showing: the first time, the shell starts; after that nothing does (the pane's size follows once it settles).
    func startIfNew(columns: Int, rows: Int) {
        guard !begun else { return }
        start(columns: columns, rows: rows)
    }

    /// The person asked for a new shell after the last one ended: it starts on a clean screen.
    func restart(columns: Int, rows: Int) {
        guard !running else { return }
        screen.beginAfresh()
        start(columns: columns, rows: rows)
    }

    /// Starts the shell in a terminal of this size; nothing if it is already running.
    func start(columns: Int, rows: Int) {
        guard !running else { return }
        begun = true
        screen.resize(columns: columns, rows: rows)
        guard let command = Self.command() else {
            say("The lasso command is not in this copy of Lasso.")
            return
        }
        var master: Int32 = -1, slave: Int32 = -1
        var size = winsize(ws_row: UInt16(clamping: rows), ws_col: UInt16(clamping: columns), ws_xpixel: 0, ws_ypixel: 0)
        guard openpty(&master, &slave, nil, nil, &size) == 0 else {
            say("Couldn\u{2019}t open a terminal: \(String(cString: strerror(errno))).")
            return
        }
        let terminal = FileHandle(fileDescriptor: slave, closeOnDealloc: true)
        let process = Process()
        process.executableURL = command
        process.currentDirectoryURL = FileManager.default.homeDirectoryForCurrentUser
        var environment = ProcessInfo.processInfo.environment
        environment["TERM"] = "xterm-256color"
        environment["COLORTERM"] = "truecolor"
        environment["TERM_PROGRAM"] = "Lasso"
        environment["LANG"] = environment["LANG"] ?? "en_US.UTF-8"
        environment.removeValue(forKey: "NO_COLOR")
        process.environment = environment
        process.standardInput = terminal
        process.standardOutput = terminal
        process.standardError = terminal
        process.terminationHandler = { [weak self] finished in
            DispatchQueue.main.async { self?.finish(finished.terminationStatus) }
        }
        do {
            try process.run()
        } catch {
            close(master)
            say("Couldn\u{2019}t start the lasso shell: \(error.localizedDescription)")
            return
        }
        // The shell holds the terminal's other end now; this one only reads and writes through the master.
        try? terminal.close()
        self.master = master
        self.process = process
        running = true
        ended = nil
        let reader = DispatchSource.makeReadSource(fileDescriptor: master, queue: .global(qos: .userInteractive))
        reader.setEventHandler { [weak self] in
            var buffer = [UInt8](repeating: 0, count: 16_384)
            let count = read(master, &buffer, buffer.count)
            guard count > 0 else {
                reader.cancel()
                return
            }
            let data = Data(buffer.prefix(count))
            DispatchQueue.main.async {
                guard let self else { return }
                self.screen.feed(data)
                self.changed()
            }
        }
        reader.setCancelHandler { close(master) }
        reader.resume()
        self.reader = reader
        changed()
    }

    /// Writes what the person typed or pasted to the shell.
    func send(_ text: String) {
        guard running, master >= 0 else { return }
        var bytes = Array(text.utf8)
        var offset = 0
        while offset < bytes.count {
            let written = bytes.withUnsafeMutableBytes { buffer in
                write(master, buffer.baseAddress! + offset, buffer.count - offset)
            }
            if written <= 0 { break }
            offset += written
        }
    }

    /// Pasted text, marked as a paste when the shell asked for that.
    func paste(_ text: String) {
        send(screen.bracketedPaste ? "\u{1B}[200~\(text)\u{1B}[201~" : text)
    }

    /// The pane changed size: the screen follows, and the shell is told so it can redraw.
    func resize(columns: Int, rows: Int) {
        guard columns != screen.columns || rows != screen.rows else { return }
        screen.resize(columns: columns, rows: rows)
        if running, master >= 0, let process {
            var size = winsize(ws_row: UInt16(clamping: rows), ws_col: UInt16(clamping: columns), ws_xpixel: 0, ws_ypixel: 0)
            _ = ioctl(master, TIOCSWINSZ, &size)
            kill(process.processIdentifier, SIGWINCH)
        }
        changed()
    }

    /// Ends the shell, as closing a terminal window does; Lasso does when it quits.
    func stop() {
        guard running, let process else { return }
        kill(process.processIdentifier, SIGHUP)
        reader?.cancel()
        reader = nil
    }

    private func finish(_ status: Int32) {
        running = false
        ended = status
        reader?.cancel()
        reader = nil
        master = -1
        process = nil
        say("The lasso shell ended. Press Return to start it again.")
    }

    /// A line of the pane's own, in grey, below what the shell wrote.
    private func say(_ words: String) {
        screen.moveBelowContent()
        screen.feed("\u{1B}[0m\u{1B}[2m\(words)\u{1B}[0m\r\n")
        changed()
    }
}
