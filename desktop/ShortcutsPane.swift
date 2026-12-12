// The Shortcuts pages of Settings. The keys most people need are listed on
// the page itself; the rest are grouped under More, a page per group, so the
// list never runs past a screen.

import SwiftUI

enum SettingsShortcuts {
    /// Read once: the list ships inside Lasso.app and does not change while it runs.
    static let loaded = Result { try ShortcutCatalog.loadBundled().macSections }

    static func section(_ title: String) -> ShortcutCatalog.MacSection? {
        (try? loaded.get())?.first { $0.title == title }
    }
}

struct SettingsShortcutsPage: View {
    @ObservedObject var model: SettingsModel

    var body: some View {
        SettingsPageBody(page: .shortcuts) {
            switch SettingsShortcuts.loaded {
            case .success(let sections): list(sections)
            case .failure(let error): SettingsShortcutsUnreadable(error: error)
            }
        }
    }

    @ViewBuilder private func list(_ sections: [ShortcutCatalog.MacSection]) -> some View {
        ForEach(sections.filter { !$0.advanced }, id: \.title) { section in
            SettingsGroup(header: section.title) { SettingsShortcutRows(section: section) }
                .help(section.note ?? "")
        }
        let more = sections.filter(\.advanced)
        if !more.isEmpty {
            SettingsGroup(header: "More") {
                ForEach(Array(more.enumerated()), id: \.element.title) { index, section in
                    if index > 0 { SettingsDivider() }
                    SettingsLink(section.title, value: "\(section.rows.count)") {
                        model.open(.shortcutSection(section.title))
                    }
                }
            }
        }
    }
}

/// One group of shortcuts on a page of its own, with where they work below.
struct SettingsShortcutSectionPage: View {
    let title: String

    var body: some View {
        SettingsPageBody(page: .shortcutSection(title)) {
            if let section = SettingsShortcuts.section(title) {
                SettingsGroup(footer: section.note) { SettingsShortcutRows(section: section) }
            }
        }
    }
}

/// What each shortcut does, its keys at the row's end.
private struct SettingsShortcutRows: View {
    let section: ShortcutCatalog.MacSection

    var body: some View {
        ForEach(Array(section.rows.enumerated()), id: \.element.action) { index, row in
            if index > 0 { SettingsDivider() }
            SettingsInfoRow(title: row.action, lines: 3) { SettingsKeys(keys: row.keys) }
        }
    }
}

private struct SettingsShortcutsUnreadable: View {
    let error: Error

    var body: some View {
        SettingsGroup(footer: "Installing Lasso again restores it.") {
            SettingsInfoRow(title: "Lasso couldn\u{2019}t read its shortcuts.") { EmptyView() }
        }
        .onAppear { NSLog("Lasso could not read its keyboard shortcuts: %@", error.localizedDescription) }
    }
}
