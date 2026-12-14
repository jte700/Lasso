// Lasso's hook in the AI coding tools on this Mac, set up by itself: at each
// launch the app runs its own `lasso hooks sync`, which adds the hook to
// Claude Code, Codex, Gemini CLI, Antigravity, Cursor and Copilot CLI where
// they are installed and lack it (a tool installed since included), and
// points it at this copy of Lasso when the app has moved. Switched off in
// Settings, the hooks are taken out again. Only a copy of Lasso that stays
// where it is does this, never one opened from its disk image.

import Foundation

enum AIToolHooks {
    static let defaultsKey = "RecordAICodingTools"

    /// Opt-in: off until explicitly enabled in Settings.
    static var isOn: Bool {
        get { UserDefaults.standard.object(forKey: defaultsKey) as? Bool ?? false }
        set {
            UserDefaults.standard.set(newValue, forKey: defaultsKey)
            apply()
        }
    }

    /// What the bundled command is asked to do for the switch's position.
    static func arguments(on: Bool) -> [String] { ["hooks", on ? "sync" : "remove"] }

    /// Runs the bundled `lasso hooks sync` (or `remove`, when switched off) off the main thread.
    static func apply(on: Bool = isOn, launcher: String? = TerminalCommand.launcher, completion: ((String) -> Void)? = nil) {
        guard let launcher else { completion?("This copy of Lasso cannot set up hooks from where it is."); return }
        DispatchQueue.global(qos: .utility).async {
            let process = Process()
            process.executableURL = URL(fileURLWithPath: launcher)
            process.arguments = arguments(on: on)
            let output = Pipe()
            process.standardOutput = output
            process.standardError = output
            var said = ""
            do {
                try process.run()
                said = String(decoding: output.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
                process.waitUntilExit()
            } catch {
                said = "Lasso could not run its hook setup: \(error.localizedDescription)"
            }
            if process.terminationStatus != 0 || said.contains("not valid JSON") { NSLog("Lasso's AI tool hooks: %@", said) }
            DispatchQueue.main.async { completion?(said) }
        }
    }
}
