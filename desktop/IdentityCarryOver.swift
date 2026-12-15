import Cocoa

/// Lasso's bundle identifier was com.jte700.lasso until 2026-12-14. macOS keeps
/// an app's settings under its identifier, so the first launch as ca.mylasso.app
/// would otherwise start with none of them. Permissions such as Accessibility
/// belong to the identifier too, and only the person can give those again.
enum IdentityCarryOver {
    static let oldApp = "com.jte700.lasso"
    static let oldLauncher = "com.jte700.lasso.launcher"
    static let doneKey = "IdentitySettingsCarriedOver"
    /// Whether the old app had been allowed Accessibility, which the new one has not.
    private static let leftBehind: Set<String> = ["AssistWasTrusted"]

    /// Copies the old identifier's settings once. One already made under the
    /// new identifier wins, and the old ones stay where they were.
    static func settings(from old: String = oldApp, to defaults: UserDefaults = .standard,
                         named new: String? = Bundle.main.bundleIdentifier) {
        guard let new, new != old, !defaults.bool(forKey: doneKey) else { return }
        // Only what was chosen under the new identifier counts as already made, not macOS's own defaults.
        let made = defaults.persistentDomain(forName: new) ?? [:]
        for (key, value) in defaults.persistentDomain(forName: old) ?? [:]
        where made[key] == nil && !leftBehind.contains(key) && !key.hasPrefix("com.apple.") {
            defaults.set(value, forKey: key)
        }
        defaults.set(true, forKey: doneKey)
    }

    /// The old app's launcher stays running after an update. It never sees the
    /// new Lasso as running, so it would keep ⌘L from every other app.
    static func quitOldLauncher() {
        guard Bundle.main.bundleIdentifier != oldApp else { return }
        for launcher in NSRunningApplication.runningApplications(withBundleIdentifier: oldLauncher) where !launcher.terminate() {
            NSLog("Lasso could not quit its old launcher (%d)", launcher.processIdentifier)
        }
    }
}
