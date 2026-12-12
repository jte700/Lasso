// What Settings shows and changes, and which of its pages is open. Every
// value is read again when Settings opens or the status panel changes one.

import Cocoa
import SwiftUI
import UniformTypeIdentifiers

/// An app with a switch on the Apps page.
struct SettingsApp: Identifiable, Equatable {
    let id: String
    let name: String
    let icon: NSImage
    let allowed: Bool

    /// Names and icons come from the installed app; one since removed shows its identifier.
    static func resolve(_ bundleID: String, allowed: Bool) -> SettingsApp {
        let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleID)
        let name = url.map { FileManager.default.displayName(atPath: $0.path) }
            .map { $0.hasSuffix(".app") ? String($0.dropLast(4)) : $0 } ?? bundleID
        let icon = url.map { NSWorkspace.shared.icon(forFile: $0.path) }
            ?? NSImage(systemSymbolName: "app.dashed", accessibilityDescription: nil) ?? NSImage()
        return SettingsApp(id: bundleID, name: name, icon: icon, allowed: allowed)
    }
}

/// What every page shows, read again whenever Settings opens or the panel changes something,
/// and which page is open.
final class SettingsModel: ObservableObject {
    /// The pages opened from Home, the last one showing.
    @Published private(set) var path: [SettingsPage] = []
    /// Whether the latest move went deeper, so pages slide the right way.
    @Published private(set) var goingDeeper = true
    @Published private(set) var appearance = AppearancePreference.current()
    @Published private(set) var folderColor = DirectoryColorPreferences.defaultColor()
    @Published private(set) var insertion = InsertionMode.current
    @Published private(set) var marksAIText = AIProvenancePreferences.showsMarks
    @Published private(set) var remembersAICopies = AIProvenancePreferences.remembersCopies
    @Published private(set) var recordsCodingTools = AIToolHooks.isOn
    /// The AI record's choices, kept by the server; nil until it answers.
    @Published private(set) var aiRecord: AIRecordSettings?
    /// The name as typed, sent once typing pauses.
    @Published var aiRecordName = ""
    private var pendingName: DispatchWorkItem?
    @Published private(set) var startState = LaunchHelper.State.on
    /// Nil in a build without the command.
    @Published private(set) var terminalCommand: TerminalCommand.State?
    @Published private(set) var version = ""
    @Published private(set) var apps: [SettingsApp] = []

    private let actions: SettingsActions
    private let suggestionApps: SettingsAppStore

    init(actions: SettingsActions, suggestionApps: SettingsAppStore = SuggestionApps.shared) {
        self.actions = actions
        self.suggestionApps = suggestionApps
    }

    func refresh() {
        appearance = AppearancePreference.current()
        folderColor = DirectoryColorPreferences.defaultColor()
        insertion = InsertionMode.current
        marksAIText = AIProvenancePreferences.showsMarks
        remembersAICopies = AIProvenancePreferences.remembersCopies
        recordsCodingTools = AIToolHooks.isOn
        reloadAIRecord()
        startState = LaunchHelper.state
        terminalCommand = TerminalCommand.launcher.map { TerminalCommand.state(launcher: $0) }
        version = actions.version()
        reloadApps()
    }

    func reloadAIRecord() {
        guard let serverURL = AIAuthorshipHighlighter.shared.serverURL else { return }
        AIRecordSettings.exchange(serverURL: serverURL) { [weak self] settings in
            guard let self, let settings else { return }
            self.aiRecord = settings
            RecordOnlyMode.set(settings.recordOnly)
            if self.pendingName == nil { self.aiRecordName = settings.name }
        }
    }

    private func changeAIRecord(_ changes: [String: Any]) {
        guard let serverURL = AIAuthorshipHighlighter.shared.serverURL else { return }
        AIRecordSettings.exchange(serverURL: serverURL, changes: changes) { [weak self] settings in
            if let settings { self?.aiRecord = settings }
        }
    }

    var carriesAIRecordChoice: Binding<Bool> {
        Binding(get: { self.aiRecord?.carry ?? true }, set: { value in
            self.aiRecord?.carry = value
            self.changeAIRecord(["carry": value])
        })
    }

    var includesPromptsChoice: Binding<Bool> {
        Binding(get: { self.aiRecord?.includePrompts ?? false }, set: { value in
            self.aiRecord?.includePrompts = value
            self.changeAIRecord(["includePrompts": value])
        })
    }

    var recordOnlyChoice: Binding<Bool> {
        Binding(get: { self.aiRecord?.recordOnly ?? RecordOnlyMode.isOn }, set: { value in
            self.aiRecord?.recordOnly = value
            RecordOnlyMode.set(value)
            self.changeAIRecord(["recordOnly": value])
        })
    }

    /// A switch for one kind of mark for text no AI record explains, kept by the server under `key`.
    func unrecordedChoice(_ key: WritableKeyPath<AIRecordSettings, Bool>, _ name: String) -> Binding<Bool> {
        Binding(get: { self.aiRecord?[keyPath: key] ?? true }, set: { value in
            self.aiRecord?[keyPath: key] = value
            self.changeAIRecord([name: value])
        })
    }

    var aiRecordNameChoice: Binding<String> {
        Binding(get: { self.aiRecordName }, set: { value in
            self.aiRecordName = value
            self.pendingName?.cancel()
            let send = DispatchWorkItem { [weak self] in
                self?.pendingName = nil
                self?.changeAIRecord(["name": value])
            }
            self.pendingName = send
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.8, execute: send)
        })
    }

    var appsSummary: String {
        SuggestionAppsSummary.value(count: apps.count, off: apps.filter { !$0.allowed }.count)
    }

    func reloadApps() {
        let listed = suggestionApps.listed.map { app($0, allowed: suggestionApps.allows($0)) }
            .sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
        if listed != apps { apps = listed }
    }

    /// Names and icons found once per app, since the panel asks Settings to refresh often.
    private var resolved: [String: SettingsApp] = [:]

    private func app(_ bundleID: String, allowed: Bool) -> SettingsApp {
        let found = resolved[bundleID] ?? SettingsApp.resolve(bundleID, allowed: allowed)
        resolved[bundleID] = found
        return SettingsApp(id: bundleID, name: found.name, icon: found.icon, allowed: allowed)
    }

    // MARK: Pages

    var page: SettingsPage { path.last ?? .home }

    func open(_ page: SettingsPage) {
        move(deeper: true) { $0 + [page] }
    }

    func back() {
        guard !path.isEmpty else { return }
        move(deeper: false) { Array($0.dropLast()) }
    }

    /// Shows a page straight from Home, as when Settings opens on one.
    func show(_ page: SettingsPage) {
        goingDeeper = true
        path = page.trail
    }

    /// The direction is set a turn before the page changes, so the page leaving
    /// is drawn sliding the same way as the one arriving.
    private func move(deeper: Bool, _ change: @escaping ([SettingsPage]) -> [SettingsPage]) {
        goingDeeper = deeper
        DispatchQueue.main.async {
            withAnimation(SettingsStyle.push) { self.path = change(self.path) }
        }
    }

    // MARK: Changes

    var appearanceChoice: Binding<AppearancePreference> {
        Binding(get: { self.appearance }, set: { value in
            AppearancePreference.set(value)
            self.changed()
        })
    }

    var folderColorChoice: Binding<DirectoryToggleColor> {
        Binding(get: { self.folderColor }, set: { value in
            DirectoryColorPreferences.setDefault(value)
            self.changed()
        })
    }

    var insertionChoice: Binding<InsertionMode> {
        Binding(get: { self.insertion }, set: { value in
            InsertionMode.set(value)
            self.changed()
        })
    }

    var marksAITextChoice: Binding<Bool> {
        Binding(get: { self.marksAIText }, set: { value in
            AIProvenancePreferences.showsMarks = value
            self.changed()
        })
    }

    var remembersAICopiesChoice: Binding<Bool> {
        Binding(get: { self.remembersAICopies }, set: { value in
            AIProvenancePreferences.remembersCopies = value
            self.changed()
        })
    }

    var recordsCodingToolsChoice: Binding<Bool> {
        Binding(get: { self.recordsCodingTools }, set: { value in
            AIToolHooks.isOn = value
            self.changed()
        })
    }

    func allowsSuggestions(in app: SettingsApp) -> Binding<Bool> {
        Binding(get: { self.apps.first { $0.id == app.id }?.allowed ?? true }, set: { allowed in
            self.suggestionApps.setAllowed(allowed, for: app.id)
            if allowed { HostAccessibilityMode.shared.forget(bundleIdentifier: app.id) }
            self.reloadApps()
        })
    }

    /// An app added by hand is added to be switched off: that is why people add one.
    func addSwitchedOff(_ bundleID: String) {
        suggestionApps.setAllowed(false, for: bundleID)
        reloadApps()
    }

    /// Running apps people could switch off, leaving out those already listed.
    var runningApps: [SettingsApp] {
        let listed = Set(apps.map(\.id))
        let own = Bundle.main.bundleIdentifier
        let candidates = NSWorkspace.shared.runningApplications.filter { app in
            app.activationPolicy == .regular && app.bundleIdentifier.map { !listed.contains($0) && $0 != own } == true
        }
        return candidates.compactMap { $0.bundleIdentifier }
            .map { app($0, allowed: true) }
            .sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }

    func chooseApp() {
        let panel = NSOpenPanel()
        panel.title = "Choose an App"
        panel.prompt = "Add"
        panel.directoryURL = URL(fileURLWithPath: "/Applications")
        panel.allowedContentTypes = [.application]
        panel.allowsMultipleSelection = true
        guard panel.runModal() == .OK else { return }
        for url in panel.urls {
            if let id = Bundle(url: url)?.bundleIdentifier { addSwitchedOff(id) }
        }
    }

    func openLoginItems() { LaunchHelper.openSettings() }

    func installTerminalCommand() {
        _ = TerminalCommand.install()
        refresh()
    }

    func removeTerminalCommand() {
        TerminalCommand.remove()
        refresh()
    }

    private func changed() {
        actions.didChange()
        refresh()
    }
}

/// The part of `SuggestionApps` the Apps page uses, so it can be checked on its own.
protocol SettingsAppStore {
    var listed: [String] { get }
    func allows(_ bundleID: String) -> Bool
    func setAllowed(_ allowed: Bool, for bundleID: String)
}

extension SuggestionApps: SettingsAppStore {}
