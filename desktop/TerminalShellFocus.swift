// Whether a lasso shell has the keyboard in the app in front. The shell
// draws Lasso's suggestions in its own terminal, in a peek panel under its
// prompt (src/cli/peek.js), so the card stays out of a terminal it runs in.
//
// The shell keeps an empty file named by its process id in
// <temporary folder>/lasso-shell-focus while its terminal is focused
// (src/cli/shell-focus.js), and removes it when the terminal reports focus
// lost or the shell leaves. A note counts only while its process lives and
// runs inside the app in front, so a terminal that never reports focus still
// gets the card back once another app is in front.

import Foundation
import Darwin

enum TerminalShellFocus {
    static var folder: URL {
        URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("lasso-shell-focus", isDirectory: true)
    }

    /// Whether a lasso shell running inside the app with process `front` has said its terminal is focused.
    static func holdsKeyboard(in front: pid_t, folder: URL = TerminalShellFocus.folder) -> Bool {
        guard let names = try? FileManager.default.contentsOfDirectory(atPath: folder.path), !names.isEmpty else { return false }
        var holds = false
        for name in names {
            guard let shell = pid_t(name), shell > 1 else { continue }
            guard isRunning(shell) else {
                // A shell that was killed leaves its note behind.
                try? FileManager.default.removeItem(at: folder.appendingPathComponent(name))
                continue
            }
            if !holds && runs(shell, inside: front) { holds = true }
        }
        return holds
    }

    /// Whether `process` is `app` or runs under it: a terminal app, or its helper that holds the pseudo-terminal.
    static func runs(_ process: pid_t, inside app: pid_t, parent: (pid_t) -> pid_t? = TerminalShellFocus.parent) -> Bool {
        var current = process
        for _ in 0..<64 {
            if current == app { return true }
            guard let next = parent(current), next > 1, next != current else { return false }
            current = next
        }
        return false
    }

    static func isRunning(_ process: pid_t) -> Bool {
        kill(process, 0) == 0 || errno == EPERM
    }

    static func parent(of process: pid_t) -> pid_t? {
        var info = kinfo_proc()
        var size = MemoryLayout<kinfo_proc>.stride
        var name: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, process]
        guard sysctl(&name, u_int(name.count), &info, &size, nil, 0) == 0, size > 0 else { return nil }
        return info.kp_eproc.e_ppid
    }
}
