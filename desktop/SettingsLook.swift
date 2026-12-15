// The pieces Settings is drawn with, in The Loop's look (LoopLook.swift):
// rows grouped on soft panels over the near-black page, Figtree words, an
// iOS-style chevron on rows that open a page, and the status panel's spring
// switch. Long explanations live in each row's hover help, not under it.

import Cocoa
import SwiftUI

enum SettingsStyle {
    static let width: CGFloat = 480
    static let height: CGFloat = 600
    /// How far groups sit in from the window's sides.
    static let margin: CGFloat = 20
    static let rowHeight: CGFloat = 44
    static let rowPadding: CGFloat = 14
    static let groupRadius: CGFloat = 12
    static let groupGap: CGFloat = 22
    static let tileSize: CGFloat = 26
    static let appIconSize: CGFloat = 22
    static let swatchSize: CGFloat = 18

    static let groupFill = LoopLook.panel
    static let groupEdge = LoopLook.line2
    static let rowHover = LoopLook.adaptive(dark: 0xF6F4EC, light: 0x161614, alpha: 0.045)
    static let rowPress = LoopLook.adaptive(dark: 0xF6F4EC, light: 0x161614, alpha: 0.08)

    static let titleFont = LoopLook.font(13.5, .medium)
    static let valueFont = LoopLook.font(13)
    static let noteFont = LoopLook.font(12)
    static let headerFont = LoopLook.font(12, .semibold)
    static let pageTitleSize: CGFloat = 26
    static let pageTitleFont = LoopLook.font(pageTitleSize, .semibold)
    static let keyFont = LoopLook.font(12, .medium)

    /// A page sliding in or out: quick, with no bounce.
    static let push = Animation.spring(response: 0.36, dampingFraction: 1)
}

// MARK: Groups

/// A page: its large title, then its groups one under another, scrolling when they run long.
struct SettingsPageBody<Content: View>: View {
    let page: SettingsPage
    @ViewBuilder var content: Content

    var body: some View {
        // No scroller: a legacy one would take its width from the groups on long pages.
        ScrollView(.vertical, showsIndicators: false) {
            VStack(alignment: .leading, spacing: SettingsStyle.groupGap) {
                Text(page.title)
                    .loopTracking(-0.02, size: SettingsStyle.pageTitleSize)
                    .font(SettingsStyle.pageTitleFont)
                    .foregroundStyle(LoopLook.ink)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 4)
                    .padding(.bottom, -6)
                    .accessibilityAddTraits(.isHeader)
                content
            }
            .padding(.horizontal, SettingsStyle.margin)
            .padding(.top, 2)
            .padding(.bottom, 28)
        }
    }
}

/// Rows on one rounded panel, with a small heading above and a line below when they need one.
struct SettingsGroup<Content: View>: View {
    var header: String? = nil
    var footer: String? = nil
    @ViewBuilder var content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            if let header {
                Text(header.uppercased())
                    .font(SettingsStyle.headerFont)
                    .tracking(0.4)
                    .foregroundStyle(LoopLook.ink3)
                    .padding(.horizontal, SettingsStyle.rowPadding)
            }
            VStack(spacing: 0) { content }
                .background(SettingsStyle.groupFill)
                .clipShape(RoundedRectangle(cornerRadius: SettingsStyle.groupRadius, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: SettingsStyle.groupRadius, style: .continuous)
                    .strokeBorder(SettingsStyle.groupEdge, lineWidth: 1))
            if let footer {
                Text(footer)
                    .font(SettingsStyle.noteFont)
                    .foregroundStyle(LoopLook.ink3)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, SettingsStyle.rowPadding)
            }
        }
    }
}

/// The hairline between two rows, starting where the rows' words do.
struct SettingsDivider: View {
    var inset: CGFloat = SettingsStyle.rowPadding

    var body: some View {
        LoopLook.line2.frame(height: 1).padding(.leading, inset)
    }
}

extension SettingsDivider {
    /// For rows that begin with a tile or an app's icon.
    static let afterTile = SettingsDivider(inset: SettingsStyle.rowPadding + SettingsStyle.tileSize + 12)
    static let afterIcon = SettingsDivider(inset: SettingsStyle.rowPadding + SettingsStyle.appIconSize + 12)
}

// MARK: Rows

/// A row's layout: what leads it, its title, and what sits at its end.
struct SettingsRowLayout<Leading: View, Trailing: View>: View {
    let title: String
    var dim = false
    /// Long titles, such as a shortcut's description, wrap onto more lines.
    var lines = 1
    @ViewBuilder var leading: Leading
    @ViewBuilder var trailing: Trailing

    var body: some View {
        HStack(spacing: 12) {
            leading
            Text(title)
                .font(SettingsStyle.titleFont)
                .foregroundStyle(dim ? LoopLook.ink3 : LoopLook.ink)
                .lineLimit(lines)
                .truncationMode(.middle)
                .fixedSize(horizontal: false, vertical: lines > 1)
                .padding(.vertical, lines > 1 ? 6 : 0)
                .layoutPriority(1)
            Spacer(minLength: 10)
            trailing
        }
        .padding(.horizontal, SettingsStyle.rowPadding)
        .frame(minHeight: SettingsStyle.rowHeight)
        .contentShape(Rectangle())
    }
}

/// A row that opens another page: its value in grey, then a chevron.
struct SettingsLink<Leading: View>: View {
    let title: String
    var value: String = ""
    let action: () -> Void
    @ViewBuilder var leading: Leading

    var body: some View {
        Button(action: action) {
            SettingsRowLayout(title: title) { leading } trailing: {
                HStack(spacing: 8) {
                    if !value.isEmpty {
                        Text(value).font(SettingsStyle.valueFont).foregroundStyle(LoopLook.ink3).lineLimit(1)
                    }
                    LoopLucideIcon(icon: .chevronRight, size: 13, color: LoopLook.ink3)
                }
            }
        }
        .buttonStyle(SettingsRowButtonStyle())
        .accessibilityLabel(value.isEmpty ? title : "\(title), \(value)")
    }
}

extension SettingsLink where Leading == EmptyView {
    init(_ title: String, value: String = "", action: @escaping () -> Void) {
        self.init(title: title, value: value, action: action) { EmptyView() }
    }
}

/// A row with a switch at its end; a click anywhere on the row flips it.
struct SettingsSwitchRow<Leading: View>: View {
    let title: String
    let isOn: Binding<Bool>
    var help: String? = nil
    @ViewBuilder var leading: Leading
    @Environment(\.isEnabled) private var isEnabled

    var body: some View {
        Button { isOn.wrappedValue.toggle() } label: {
            SettingsRowLayout(title: title, dim: !isEnabled) { leading } trailing: {
                SettingsSwitch(isOn: isOn)
                    .frame(width: SettingsSwitch.frame.width, height: SettingsSwitch.frame.height)
                    .allowsHitTesting(false)
            }
        }
        .buttonStyle(SettingsRowButtonStyle())
        .help(help ?? "")
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(title)
        .accessibilityValue(isOn.wrappedValue ? "On" : "Off")
        .accessibilityAddTraits(.isButton)
    }
}

extension SettingsSwitchRow where Leading == EmptyView {
    init(_ title: String, isOn: Binding<Bool>, help: String? = nil) {
        self.init(title: title, isOn: isOn, help: help) { EmptyView() }
    }
}

/// One choice of several, ticked when chosen.
struct SettingsCheckRow: View {
    let title: String
    let checked: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            SettingsRowLayout(title: title) { EmptyView() } trailing: {
                Image(systemName: "checkmark")
                    .font(.system(size: 12.5, weight: .semibold))
                    .foregroundStyle(LoopLook.sky)
                    .opacity(checked ? 1 : 0)
            }
        }
        .buttonStyle(SettingsRowButtonStyle())
        .accessibilityAddTraits(checked ? .isSelected : [])
    }
}

/// A row that only shows something: a title, and whatever sits at its end.
struct SettingsInfoRow<Trailing: View>: View {
    let title: String
    var help: String? = nil
    var lines = 1
    @ViewBuilder var trailing: Trailing

    var body: some View {
        SettingsRowLayout(title: title, lines: lines) { EmptyView() } trailing: { trailing }
            .help(help ?? "")
    }
}

/// A row lit under the pointer and darker while pressed, as rows in The Loop are.
struct SettingsRowButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        SettingsRowButtonBody(configuration: configuration)
    }
}

private struct SettingsRowButtonBody: View {
    let configuration: ButtonStyleConfiguration
    @Environment(\.isEnabled) private var isEnabled
    @State private var hovering = false

    var body: some View {
        configuration.label
            .background(configuration.isPressed ? SettingsStyle.rowPress
                        : hovering && isEnabled ? SettingsStyle.rowHover : .clear)
            .onHover { hovering = $0 }
    }
}

// MARK: Pieces

/// A rounded tile of colour with a Lucide icon on it, as iOS Settings leads its main rows.
struct SettingsTile: View {
    let icon: LoopLucide
    let fill: Color
    let ink: Color

    var body: some View {
        RoundedRectangle(cornerRadius: 7, style: .continuous)
            .fill(fill)
            .frame(width: SettingsStyle.tileSize, height: SettingsStyle.tileSize)
            .overlay(LoopLucideIcon(icon: icon, size: 15, color: ink))
            .environment(\.loopIconStroke, 2)
            .accessibilityHidden(true)
    }
}

/// A small dot of a bracket's colour, before the switch that shows those brackets.
struct SettingsDot: View {
    let color: Color

    var body: some View {
        Circle().fill(color).frame(width: 9, height: 9).accessibilityHidden(true)
    }
}

/// Keys as a keycap, the way the shortcut list shows them.
struct SettingsKeys: View {
    let keys: String

    var body: some View {
        Text(keys)
            .font(SettingsStyle.keyFont)
            .monospacedDigit()
            .foregroundStyle(LoopLook.ink2)
            .padding(.horizontal, 7)
            .frame(height: 22)
            .background(RoundedRectangle(cornerRadius: 6, style: .continuous).fill(LoopLook.raise))
            .overlay(RoundedRectangle(cornerRadius: 6, style: .continuous).strokeBorder(LoopLook.line2, lineWidth: 1))
            .accessibilityLabel(ShortcutCatalog.spokenKeys(keys))
    }
}

/// The status panel's spring switch, in Lasso's blue.
struct SettingsSwitch: NSViewRepresentable {
    let isOn: Binding<Bool>
    static let frame = NSSize(width: 42, height: 26)
    static let track = NSSize(width: 38, height: 22)
    static let onColor = NSColor(srgbRed: 0x8E / 255, green: 0xC5 / 255, blue: 0xF4 / 255, alpha: 1)

    func makeNSView(context: Context) -> SpringSwitch {
        let control = SpringSwitch(frameSize: Self.frame, trackSize: Self.track)
        control.onColor = Self.onColor
        control.target = context.coordinator
        control.action = #selector(Coordinator.flipped(_:))
        control.setContentHuggingPriority(.required, for: .horizontal)
        return control
    }

    func updateNSView(_ control: SpringSwitch, context: Context) {
        context.coordinator.isOn = isOn
        let state: NSControl.StateValue = isOn.wrappedValue ? .on : .off
        if control.state != state { control.state = state }
        control.isEnabled = context.environment.isEnabled
    }

    func makeCoordinator() -> Coordinator { Coordinator(isOn: isOn) }

    final class Coordinator: NSObject {
        var isOn: Binding<Bool>
        init(isOn: Binding<Bool>) { self.isOn = isOn }
        @objc func flipped(_ sender: NSButton) { isOn.wrappedValue = sender.state == .on }
    }
}
