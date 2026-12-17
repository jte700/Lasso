// The pages of Settings. Home lists the sections; each opens its page, and
// AI Record and General open smaller pages of their own. Every row is a few
// words: what a choice does in full is its hover help.

import Cocoa
import SwiftUI

/// The page for a place in Settings.
struct SettingsPageView: View {
    let page: SettingsPage
    @ObservedObject var model: SettingsModel

    var body: some View {
        switch page {
        case .home: SettingsHomePage(model: model)
        case .profile: SettingsProfilePage()
        case .general: SettingsGeneralPage(model: model)
        case .tabInserts: SettingsTabInsertsPage(model: model)
        case .apps: SettingsAppsPage(model: model)
        case .aiRecord: SettingsAIRecordPage(model: model)
        case .wordDocuments: SettingsWordDocumentsPage(model: model)
        case .unrecorded: SettingsUnrecordedPage(model: model)
        case .shortcuts: SettingsShortcutsPage(model: model)
        case .shortcutSection(let title): SettingsShortcutSectionPage(title: title)
        case .advanced: SettingsAdvancedPage(model: model)
        }
    }
}

// MARK: Home

struct SettingsHomePage: View {
    @ObservedObject var model: SettingsModel

    var body: some View {
        SettingsPageBody(page: .home) {
            // A start-up problem needs the person, so it waits at the top until it is fixed.
            if model.startState != .on {
                SettingsGroup(footer: LaunchHelper.note(for: model.startState)) {
                    SettingsInfoRow(title: "Lasso can\u{2019}t start at login") {
                        Button("Fix\u{2026}", action: model.openLoginItems)
                            .buttonStyle(LoopPageButtonStyle(height: 28))
                    }
                }
            }
            SettingsGroup {
                SettingsLink(title: LoopReviewWords.myName, action: { model.open(.profile) }) {
                    LoopFaceView(face: .you(LoopReviewWords.myName), size: SettingsStyle.tileSize)
                }
                .help("Your picture, shown wherever Lasso shows you")
            }
            SettingsGroup {
                link(.general, tile: SettingsTile(icon: .settings, fill: LoopLook.lift, ink: LoopLook.ink))
                SettingsDivider.afterTile
                link(.apps, value: model.appsSummary,
                     tile: SettingsTile(icon: .layoutGrid, fill: LoopLook.skySoft, ink: LoopLook.onSky))
                SettingsDivider.afterTile
                link(.aiRecord, value: aiRecordValue,
                     tile: SettingsTile(icon: .sparkles, fill: LoopLook.ropeSoft, ink: LoopLook.onInk))
                SettingsDivider.afterTile
                link(.shortcuts, tile: SettingsTile(icon: .command, fill: LoopLook.sageSoft, ink: LoopLook.forest))
            }
            SettingsGroup {
                link(.advanced, tile: SettingsTile(icon: .slidersHorizontal, fill: LoopLook.lift, ink: LoopLook.ink))
            }
        }
    }

    private func link(_ page: SettingsPage, value: String = "", tile: SettingsTile) -> some View {
        SettingsLink(title: page.title, value: value, action: { model.open(page) }) { tile }
    }

    private var aiRecordValue: String {
        if model.aiRecord?.recordOnly == true { return "Record Only" }
        return model.marksAIText ? "On" : "Off"
    }
}

// MARK: General

struct SettingsGeneralPage: View {
    @ObservedObject var model: SettingsModel

    var body: some View {
        SettingsPageBody(page: .general) {
            SettingsGroup {
                SettingsInfoRow(title: "Appearance") {
                    LoopSegments(selection: model.appearanceChoice, options: AppearancePreference.allCases.map {
                        LoopSegments<AppearancePreference>.Option(value: $0, title: $0.shortTitle)
                    })
                }
                SettingsDivider()
                SettingsLink("Tab Inserts", value: model.insertion.title) { model.open(.tabInserts) }
                    .help(model.insertion.explanation)
            }
            SettingsGroup(footer: "For folders without a colour of their own.") {
                SettingsInfoRow(title: "Default Folder Colour") { SettingsSwatches(model: model) }
            }
            SettingsGroup(footer: "Short cards that show a feature the first time it would help.") {
                SettingsInfoRow(title: "Feature Tips") {
                    Button("Show Again") { FeatureTipController.shared.showAgain() }
                        .buttonStyle(LoopPageButtonStyle(height: 28))
                }
            }
        }
    }
}

private extension AppearancePreference {
    var shortTitle: String { self == .system ? "Auto" : title }
}

/// Lasso's folder colours as dots, the chosen one ringed.
private struct SettingsSwatches: View {
    @ObservedObject var model: SettingsModel

    var body: some View {
        HStack(spacing: 8) {
            ForEach(DirectoryToggleColor.choices(including: model.folderColor, DirectoryColorPreferences.lastCustom()),
                    id: \.self) { option in
                let chosen = option == model.folderColor
                Button { model.folderColorChoice.wrappedValue = option } label: {
                    Circle().fill(Color(nsColor: option.color))
                        .frame(width: SettingsStyle.swatchSize, height: SettingsStyle.swatchSize)
                        .padding(3)
                        .overlay(Circle().strokeBorder(chosen ? LoopLook.ink : .clear, lineWidth: 1.5))
                        .contentShape(Circle())
                }
                .buttonStyle(.plain)
                .help(option.title)
                .accessibilityLabel(option.title)
                .accessibilityAddTraits(chosen ? .isSelected : [])
            }
        }
    }
}

struct SettingsTabInsertsPage: View {
    @ObservedObject var model: SettingsModel

    var body: some View {
        SettingsPageBody(page: .tabInserts) {
            SettingsGroup(footer: model.insertion.explanation) {
                ForEach(Array(InsertionMode.allCases.enumerated()), id: \.element) { index, mode in
                    if index > 0 { SettingsDivider() }
                    SettingsCheckRow(title: mode.title, checked: model.insertion == mode) {
                        model.insertionChoice.wrappedValue = mode
                    }
                }
            }
        }
    }
}

// MARK: Apps

struct SettingsAppsPage: View {
    @ObservedObject var model: SettingsModel

    var body: some View {
        SettingsPageBody(page: .apps) {
            SettingsGroup(header: "Suggest while typing in",
                          footer: "Switched off, Lasso stays quiet there and reads nothing.") {
                if model.apps.isEmpty {
                    Text("Apps you type in show up here.")
                        .font(SettingsStyle.valueFont)
                        .foregroundStyle(LoopLook.ink3)
                        .padding(.horizontal, SettingsStyle.rowPadding)
                        .frame(maxWidth: .infinity, minHeight: SettingsStyle.rowHeight, alignment: .leading)
                }
                ForEach(Array(model.apps.enumerated()), id: \.element.id) { index, app in
                    if index > 0 { SettingsDivider.afterIcon }
                    SettingsSwitchRow(title: app.name, isOn: model.allowsSuggestions(in: app), help: app.id) {
                        Image(nsImage: app.icon).resizable().interpolation(.high)
                            .frame(width: SettingsStyle.appIconSize, height: SettingsStyle.appIconSize)
                    }
                }
            }
            SettingsGroup { SettingsAddApp(model: model) }
        }
        .onAppear(perform: model.reloadApps)
    }
}

/// Switches suggestions off in an app not typed in yet: one that is open, or one chosen from Applications.
private struct SettingsAddApp: View {
    @ObservedObject var model: SettingsModel

    var body: some View {
        Menu {
            let running = model.runningApps
            if !running.isEmpty {
                Section("Open Apps") {
                    ForEach(running) { app in
                        Button { model.addSwitchedOff(app.id) } label: {
                            Label { Text(app.name) } icon: { Image(nsImage: Self.menuIcon(app.icon)) }
                        }
                    }
                }
                Divider()
            }
            Button("Choose\u{2026}") { model.chooseApp() }
        } label: {
            SettingsRowLayout(title: "Add App\u{2026}") {
                Image(systemName: "plus").font(.system(size: 13, weight: .semibold)).foregroundStyle(LoopLook.sky)
                    .frame(width: SettingsStyle.appIconSize)
            } trailing: { EmptyView() }
        }
        .modifier(SettingsMenuRowStyle())
        .menuIndicator(.hidden)
        .help("Switch suggestions off in an app you haven\u{2019}t typed in yet.")
    }

    /// Menus draw images at their own size; a full app icon would be huge.
    private static func menuIcon(_ icon: NSImage) -> NSImage {
        let size = NSSize(width: 16, height: 16)
        return NSImage(size: size, flipped: false) { rect in
            icon.draw(in: rect)
            return true
        }
    }
}

/// A menu drawn as a row, lit like the others. macOS 13 keeps the borderless pop-up.
private struct SettingsMenuRowStyle: ViewModifier {
    func body(content: Content) -> some View {
        if #available(macOS 14, *) {
            content.menuStyle(.button).buttonStyle(SettingsRowButtonStyle())
        } else {
            content.menuStyle(.borderlessButton)
        }
    }
}

// MARK: AI Record

struct SettingsAIRecordPage: View {
    @ObservedObject var model: SettingsModel

    var body: some View {
        SettingsPageBody(page: .aiRecord) {
            SettingsGroup(header: "Mark in other apps") {
                SettingsSwitchRow("AI-Written Text", isOn: model.marksAITextChoice,
                                  help: "Brackets in each AI\u{2019}s colour around what ChatGPT, Claude and others wrote, from Lasso\u{2019}s records. Hover one to see who wrote it and why.")
                SettingsDivider()
                SettingsSwitchRow("Copies From AI Apps", isOn: model.remembersAICopiesChoice,
                                  help: "Text copied in an AI\u{2019}s app or website is marked where you paste it. Copies from other apps are never read.")
                SettingsDivider()
                SettingsSwitchRow("AI Coding Tools", isOn: model.recordsCodingToolsChoice,
                                  help: "Lasso adds its hook to Claude Code, Codex, Gemini CLI, Antigravity, Cursor and Copilot CLI, so what they write into your folders is recorded. Codex runs it once you trust it with /hooks. Off takes the hooks out.")
            }
            if let record = model.aiRecord {
                SettingsGroup {
                    SettingsLink("Word Documents", value: record.carry ? "On" : "Off") { model.open(.wordDocuments) }
                    SettingsDivider()
                    SettingsLink("Text With No Record", value: unrecordedValue(record)) { model.open(.unrecorded) }
                }
                SettingsGroup(footer: "Record AI writing, with no suggestions.") {
                    SettingsSwitchRow("Record Only", isOn: model.recordOnlyChoice,
                                      help: "Lasso keeps recording what ChatGPT, Claude and others write and signs your Word documents, but suggests nothing and indexes nothing for suggestions.")
                }
            }
        }
    }

    private func unrecordedValue(_ record: AIRecordSettings) -> String {
        let on = [record.unverified, record.pastedAtOnce, record.chatgptLinks].filter { $0 }.count
        switch on {
        case 0: return "Off"
        case 3: return "All On"
        default: return "\(on) On"
        }
    }
}

struct SettingsWordDocumentsPage: View {
    @ObservedObject var model: SettingsModel

    var body: some View {
        let carries = model.aiRecord?.carry ?? true
        SettingsPageBody(page: .wordDocuments) {
            SettingsGroup(footer: "Signed into each Word file you close, so anyone with Lasso sees who wrote what.") {
                SettingsSwitchRow("Carry the AI Record", isOn: model.carriesAIRecordChoice,
                                  help: "Once you close a Word document with AI-written parts, Lasso writes which parts an AI wrote into the file, signed by your Lasso.")
                SettingsDivider()
                SettingsSwitchRow("Include Prompts", isOn: model.includesPromptsChoice,
                                  help: "Off, the record says which AI wrote each part but not what it was asked.")
                    .disabled(!carries)
            }
            SettingsGroup(footer: "Shown to the people you send documents to.") {
                SettingsInfoRow(title: "Signed As") {
                    TextField("Signed As", text: model.aiRecordNameChoice,
                              prompt: Text("Your name").foregroundColor(LoopLook.ink3))
                        .labelsHidden()
                        .textFieldStyle(.plain)
                        .font(SettingsStyle.valueFont)
                        .foregroundStyle(LoopLook.ink)
                        .multilineTextAlignment(.trailing)
                        .frame(maxWidth: 220)
                }
                .disabled(!carries)
            }
        }
    }
}

struct SettingsUnrecordedPage: View {
    @ObservedObject var model: SettingsModel

    var body: some View {
        SettingsPageBody(page: .unrecorded) {
            SettingsGroup(footer: "Brackets for text no AI record explains.") {
                SettingsSwitchRow(title: "Added Without Lasso",
                                  isOn: model.unrecordedChoice(\.unverified, "unverified"),
                                  help: "Grey brackets around words added to a Word document on a computer with no Lasso running. Nothing recorded whether a person or an AI wrote them.") {
                    SettingsDot(color: Self.color(AIUnrecorded.unverifiedId))
                }
                SettingsDivider()
                SettingsSwitchRow(title: "Pasted All at Once",
                                  isOn: model.unrecordedChoice(\.pastedAtOnce, "pastedAtOnce"),
                                  help: "Amber brackets around a block of words that appeared between two saves faster than anyone types.") {
                    SettingsDot(color: Self.color(AIUnrecorded.pastedId))
                }
                SettingsDivider()
                SettingsSwitchRow(title: "Links ChatGPT Cited",
                                  isOn: model.unrecordedChoice(\.chatgptLinks, "chatgptLinks"),
                                  help: "ChatGPT adds utm_source=chatgpt.com to the links in its answers. A link that still carries it is bracketed in ChatGPT\u{2019}s colour.") {
                    SettingsDot(color: Self.color("chatgpt"))
                }
            }
        }
    }

    private static func color(_ key: String) -> Color {
        Color(nsColor: AIAgentStyle.known[key] ?? AIAgentStyle.other)
    }
}

// MARK: Advanced

struct SettingsAdvancedPage: View {
    @ObservedObject var model: SettingsModel

    var body: some View {
        SettingsPageBody(page: .advanced) {
            SettingsGroup {
                SettingsInfoRow(title: "Start at Login", help: LaunchHelper.note(for: model.startState)) {
                    if model.startState == .on {
                        Text("On").font(SettingsStyle.valueFont).foregroundStyle(LoopLook.ink3)
                    } else {
                        Button("Open Login Items\u{2026}", action: model.openLoginItems)
                            .buttonStyle(LoopPageButtonStyle(height: 28))
                    }
                }
                if let state = model.terminalCommand {
                    SettingsDivider()
                    SettingsInfoRow(title: "Terminal Command", help: TerminalCommand.note(for: state)) {
                        terminalControl(state)
                    }
                }
            }
            SettingsGroup {
                SettingsInfoRow(title: "Version") {
                    Text(model.version)
                        .font(SettingsStyle.valueFont)
                        .foregroundStyle(LoopLook.ink3)
                        .lineLimit(1)
                        .truncationMode(.middle)
                        .textSelection(.enabled)
                }
            }
        }
    }

    @ViewBuilder private func terminalControl(_ state: TerminalCommand.State) -> some View {
        switch state {
        case .installed:
            Button("Remove", action: model.removeTerminalCommand).buttonStyle(LoopPageButtonStyle(height: 28))
        case .absent(let needsPassword):
            Button(needsPassword ? "Install\u{2026}" : "Install", action: model.installTerminalCommand)
                .buttonStyle(LoopPageButtonStyle(height: 28))
        case .other:
            Text("In Use").font(SettingsStyle.valueFont).foregroundStyle(LoopLook.ink3)
        }
    }
}
