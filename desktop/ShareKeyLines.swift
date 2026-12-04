// Lines of a file that look like they hold a key, password or token, as
// Lasso's server found them (src/sharing/key-lines.js), and the warning the
// share card and the share editor show for them. A warning only: the file
// can still be shared whole.

import Foundation

struct ShareKeyLine: Equatable {
    /// 1-based, as an editor numbers it.
    let line: Int
    /// "API key", "access key", "private key", "password", "token" or "secret".
    let kind: String

    /// The server's `keyLines`: [{ line, kind }].
    static func list(_ value: Any?) -> [ShareKeyLine] {
        (value as? [[String: Any]] ?? []).compactMap { entry in
            guard let line = (entry["line"] as? NSNumber)?.intValue, line > 0 else { return nil }
            return ShareKeyLine(line: line, kind: entry["kind"] as? String ?? "secret")
        }
    }
}

enum ShareKeyWarning {
    /// Line numbers named before the rest are counted.
    private static let namedLines = 3

    /// "Line 12 looks like it holds an API key.", "Lines 2 and 7 look like they
    /// hold passwords.", "Lines 2, 7, 9 and 4 more look like they hold keys or
    /// passwords.", or nil when there are none.
    static func text(_ lines: [ShareKeyLine]) -> String? {
        guard let first = lines.first else { return nil }
        if lines.count == 1 { return "Line \(first.line) looks like it holds \(article(first.kind)) \(first.kind)." }
        let kinds = Set(lines.map(\.kind))
        let what = kinds.count == 1 ? plural(first.kind) : "keys or passwords"
        return "Lines \(numbers(lines.map(\.line))) look like they hold \(what)."
    }

    /// The lines no mask covers, for a file whose sections are its lines one for one (section = line - 1).
    static func uncovered(_ lines: [ShareKeyLine], coveredSections: Set<Int>) -> [ShareKeyLine] {
        lines.filter { !coveredSections.contains($0.line - 1) }
    }

    private static func numbers(_ lines: [Int]) -> String {
        let named = lines.prefix(namedLines).map(String.init)
        let rest = lines.count - named.count
        if rest > 0 { return named.joined(separator: ", ") + " and \(rest) more" }
        return named.dropLast().joined(separator: ", ") + " and " + named.last!
    }

    private static func article(_ kind: String) -> String {
        ["a", "e", "i", "o", "u"].contains(kind.prefix(1).lowercased()) ? "an" : "a"
    }

    private static func plural(_ kind: String) -> String { kind + "s" }
}
