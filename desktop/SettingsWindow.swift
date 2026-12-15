// Lasso Settings, opened with Command-Comma or Settings… in the status panel.
//
// One list of sections, as iOS Settings is laid out: each row opens a page,
// and some pages open pages of their own; a back button (or ⌘[ or Escape)
// returns. It is drawn in The Loop's dark look, whatever the Mac is set to:
// the pieces in SettingsLook.swift, the values in SettingsModel.swift, the
// pages in SettingsPanes.swift and ShortcutsPane.swift.

import Cocoa
import Combine
import SwiftUI

/// The pages of Settings. Home lists the sections; the rest open from it.
enum SettingsPage: Hashable {
    case home, profile, general, tabInserts, apps, aiRecord, wordDocuments, unrecorded, shortcuts, advanced
    case shortcutSection(String)

    var title: String {
        switch self {
        case .home: return "Settings"
        case .profile: return "Profile"
        case .general: return "General"
        case .tabInserts: return "Tab Inserts"
        case .apps: return "Apps"
        case .aiRecord: return "AI Record"
        case .wordDocuments: return "Word Documents"
        case .unrecorded: return "Text With No Record"
        case .shortcuts: return "Shortcuts"
        case .advanced: return "Advanced"
        case .shortcutSection(let title): return title
        }
    }

    /// The pages from Home down to this one, for opening Settings straight to it.
    var trail: [SettingsPage] {
        switch self {
        case .home: return []
        case .tabInserts: return [.general, self]
        case .wordDocuments, .unrecorded: return [.aiRecord, self]
        case .shortcutSection: return [.shortcuts, self]
        default: return [self]
        }
    }
}

struct SettingsActions {
    /// "Lasso 1.0.0 · Server: …", shown under Advanced.
    let version: () -> String
    /// Called after any change, so the status panel can show the new state.
    let didChange: () -> Void
}

final class SettingsWindowController: NSWindowController, NSWindowDelegate {
    let model: SettingsModel
    private var titles: AnyCancellable?

    /// Runs when the window closes, so the app can leave the Dock again.
    var onClose: (() -> Void)?

    private static let frameName = "LassoSettingsPages"

    init(actions: SettingsActions) {
        model = SettingsModel(actions: actions)
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: SettingsStyle.width, height: SettingsStyle.height),
                              styleMask: [.titled, .closable, .miniaturizable, .fullSizeContentView],
                              backing: .buffered, defer: false)
        window.titlebarAppearsTransparent = true
        window.titleVisibility = .hidden
        window.backgroundColor = LoopLook.nsPage
        // No appearance of its own: the window follows the app's, which the
        // Appearance choice sets (AppearancePreference.apply).
        window.isReleasedWhenClosed = false
        // An empty unified toolbar sets the window's buttons level with the
        // page's title, as The Loop's are.
        let toolbar = NSToolbar(identifier: "LassoSettings")
        toolbar.allowsUserCustomization = false
        toolbar.displayMode = .iconOnly
        window.toolbar = toolbar
        window.toolbarStyle = .unified
        super.init(window: window)
        window.delegate = self
        window.contentView = NSHostingView(rootView: SettingsRoot(model: model))
        window.setContentSize(NSSize(width: SettingsStyle.width, height: SettingsStyle.height))
        window.setFrameAutosaveName(Self.frameName)
        // Hidden, but the Window menu and VoiceOver read it.
        titles = model.$path.sink { [weak window] path in window?.title = (path.last ?? .home).title }
        model.refresh()
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    /// Reads the current values, for example after the status panel changed one.
    /// A closed window reads them when it opens again.
    func refresh() {
        guard window?.isVisible == true else { return }
        model.refresh()
    }

    /// Opens Settings where it was left, or on the page given.
    func show(page: SettingsPage? = nil) {
        model.refresh()
        if let page { model.show(page) }
        // The first time, center the window; after that, reopen where people left it.
        if let window, !window.isVisible, !window.setFrameUsingName(Self.frameName) { window.center() }
        NSApp.activate(ignoringOtherApps: true)
        showWindow(nil)
        window?.makeKeyAndOrderFront(nil)
    }

    func windowWillClose(_ notification: Notification) { onClose?() }
}

// MARK: Pages and the bar above them

struct SettingsRoot: View {
    @ObservedObject var model: SettingsModel

    var body: some View {
        // The bar is drawn over the pages, not above them: a page's scroll view
        // reaches up under the title bar on macOS 26, and would take its clicks.
        ZStack(alignment: .top) {
            ZStack(alignment: .top) {
                SettingsPageView(page: model.page, model: model)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
                    .background(LoopLook.page)
                    .id(model.page)
                    .zIndex(Double(model.path.count))
                    .transition(model.goingDeeper ? .settingsDeeper : .settingsShallower)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .clipped()
            .padding(.top, SettingsNavBar.height)
            SettingsNavBar(model: model)
                .background(LoopLook.page)
                .zIndex(1)
        }
        .background(LoopLook.page)
        .background(SettingsBackKeys(back: model.back))
        .modifier(SettingsNoFocusRings())
        .ignoresSafeArea()
    }
}

/// Rows and capsules light under the pointer instead; the system's ring, drawn
/// round a capsule button's square frame, would show past its rounded ends.
private struct SettingsNoFocusRings: ViewModifier {
    func body(content: Content) -> some View {
        if #available(macOS 14.0, *) { content.focusEffectDisabled() } else { content }
    }
}

/// The way back, level with the window's buttons. Each page carries its own large title.
private struct SettingsNavBar: View {
    @ObservedObject var model: SettingsModel
    static let height: CGFloat = 52

    var body: some View {
        HStack {
            if let parent = parentTitle {
                Button(action: model.back) {
                    HStack(spacing: 4) {
                        Image(systemName: "chevron.left").font(.system(size: 12.5, weight: .semibold))
                        Text(parent).font(LoopLook.font(13.5, .medium)).lineLimit(1)
                    }
                }
                .buttonStyle(SettingsBackButtonStyle())
                .help("Back (\u{2318}[)")
                .id(parent)
                .transition(.opacity)
            }
            Spacer(minLength: 0)
        }
        .padding(.leading, LoopGlass.windowButtonsWidth)
        .padding(.trailing, SettingsStyle.margin)
        .frame(height: Self.height)
        .background(LoopWindowDragArea())
    }

    private var parentTitle: String? {
        guard !model.path.isEmpty else { return nil }
        return model.path.count > 1 ? model.path[model.path.count - 2].title : SettingsPage.home.title
    }
}

private struct SettingsBackButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        LoopHover { hovering in
            configuration.label
                .foregroundStyle(hovering ? LoopLook.ink : LoopLook.ink2)
                .padding(.horizontal, 8)
                .frame(height: 28)
                .background(Capsule().fill(configuration.isPressed ? SettingsStyle.rowPress
                                           : hovering ? SettingsStyle.rowHover : .clear))
                .contentShape(Capsule())
        }
    }
}

/// ⌘[ and Escape go back a page.
private struct SettingsBackKeys: View {
    let back: () -> Void

    var body: some View {
        ZStack {
            Button("Back", action: back).keyboardShortcut("[", modifiers: .command)
            Button("Back", action: back).keyboardShortcut(.cancelAction)
        }
        .opacity(0)
        .frame(width: 0, height: 0)
        .accessibilityHidden(true)
    }
}

/// How far a page under another sits off to the left, as in iOS.
private struct SettingsSlide: ViewModifier {
    let offset: CGFloat
    let opacity: Double

    func body(content: Content) -> some View {
        content.offset(x: offset).opacity(opacity)
    }
}

private extension AnyTransition {
    static let settingsUnder = AnyTransition.modifier(active: SettingsSlide(offset: -110, opacity: 0),
                                                      identity: SettingsSlide(offset: 0, opacity: 1))
    /// A page opening slides in from the right over the one it came from.
    static let settingsDeeper = AnyTransition.asymmetric(insertion: .move(edge: .trailing), removal: settingsUnder)
    /// Going back, the page slides away to the right and the one under it returns.
    static let settingsShallower = AnyTransition.asymmetric(insertion: settingsUnder, removal: .move(edge: .trailing))
}
