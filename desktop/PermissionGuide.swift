import Foundation

/// What Lasso says about the permission that lets it see typing and write into
/// other apps. macOS has renamed its Settings page twice since macOS 26, and from
/// 27.3 it can limit an app to chosen apps, which leaves Lasso unable to start.
struct PermissionGuide {
    let version: OperatingSystemVersion

    static var current: PermissionGuide { PermissionGuide(version: ProcessInfo.processInfo.operatingSystemVersion) }

    /// The panel's line while the permission is missing.
    static let missing = "Lasso needs permission to see your typing."
    static let title = "Let Lasso Work in Every App"

    /// From macOS 27.3 the person chooses between a list of apps and the whole Mac.
    var offersChosenApps: Bool { isAtLeast(27, 3) }

    /// The page under System Settings → Privacy & Security that lists Lasso.
    var settingsPage: String {
        if isAtLeast(27, 3) { return "System & App Protection Override" }
        return isAtLeast(27, 0) ? "Device Control and Data Access" : "Accessibility"
    }

    var menuTitle: String {
        isAtLeast(27, 0) ? "Allow Lasso in System Settings\u{2026}" : "Allow Accessibility\u{2026}"
    }

    var turnOn: String { "Turn on Lasso under \(location), then enable this again." }

    /// For someone who allowed an earlier build, whose approval no longer counts.
    var staleApproval: String {
        """
        macOS is not letting Lasso see your typing. Approval for an earlier build may no longer apply.

        Open \(location), remove the old Lasso entry with \u{201C}\u{2212}\u{201D}, then add the current app with \u{201C}+\u{201D} and allow it.
        """
    }

    /// Shown before macOS's own warnings, from 27.3.
    var explanation: String {
        """
        Lasso reads the words around your cursor, notices when you press Tab, and writes what you accept. Suggestions are worked out on this Mac. macOS asks you to allow this once, and its warnings cover everything the permission could allow, so allow it only if you trust Lasso.

        When macOS asks, choose Override System Protections. If you pick Choose Apps instead, suggestions won\u{2019}t start.

        If Lasso is already limited to certain apps, open \(location), remove it with \u{201C}\u{2212}\u{201D}, then add it again with \u{201C}+\u{201D}.
        """
    }

    private var location: String { "Privacy & Security \u{2192} \(settingsPage)" }

    private func isAtLeast(_ major: Int, _ minor: Int) -> Bool {
        (version.majorVersion, version.minorVersion) >= (major, minor)
    }
}
