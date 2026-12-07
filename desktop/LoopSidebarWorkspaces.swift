// The pieces of The Loop's sidebar below its library rows, in the manner of
// Up.computer's sidebar with Orca's structure: section headings that fold
// away, their name in grey with the chevron after it (Activity, Pinned,
// Active, Directories); each directory a row with a small colour tag, a
// status word (Changing, Review, Paused, Away) in its colour, its name, its
// notes and its age, and, chosen or changing, Orca's outlined card holding
// its newest change and the review waiting on it; the Liquid Glass under the
// column; and the foot's icons.

import Cocoa
import SwiftUI

// MARK: Headings

/// A section's heading, as Up's: the name in grey with a small chevron after
/// it, down while open and right while folded; a click folds it. Small icons
/// may sit at its end, shown while the pointer is over it.
struct LoopSidebarSectionHeading<Trailing: View>: View {
    let title: String
    @Binding var open: Bool
    @ViewBuilder var trailing: Trailing
    @State private var hovering = false

    var body: some View {
        HStack(spacing: 4) {
            Button { withAnimation(LoopTreeStyle.layout) { open.toggle() } } label: {
                HStack(spacing: 6) {
                    Text(title).font(LoopTreeStyle.font(14)).tracking(LoopTreeStyle.navTracking)
                        .foregroundStyle(hovering ? LoopTreeStyle.restInk : LoopTreeStyle.quietInk)
                        .lineLimit(1).fixedSize()
                    LoopLucideIcon(icon: .chevronRight, size: 11, color: LoopTreeStyle.quietInk)
                        .environment(\.loopIconStroke, 2.4)
                        .rotationEffect(.degrees(open ? 90 : 0))
                        .animation(LoopTreeStyle.swap, value: open)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help(open ? "Fold \(title) away" : "Show \(title)")
            .accessibilityValue(open ? "Open" : "Closed")
            Spacer(minLength: 4)
            trailing.opacity(hovering ? 1 : 0)
        }
        .padding(.leading, LoopTreeStyle.margin + LoopTreeStyle.lead)
        .padding(.trailing, LoopTreeStyle.margin + 2)
        .frame(height: 32)
        .padding(.top, 6)
        .contentShape(Rectangle())
        .onHover { hovering = $0 }
        .animation(.easeOut(duration: 0.15), value: hovering)
        .accessibilityAddTraits(.isHeader)
    }
}

// MARK: A directory

/// Where a directory lives, in a word: iCloud, a cloud drive, a disk by name,
/// Home, or the folder it sits in. Said when the pointer rests on its row.
enum LoopDirectoryPlace {
    static func name(_ directory: LoopDirectory, home: String = NSHomeDirectory()) -> String {
        if directory.isApp { return directory.cloud == true ? "Cloud" : "App" }
        let path = directory.rootPath
        let parts = path.split(separator: "/").map(String.init)
        if parts.contains("Mobile Documents") { return "iCloud" }
        if let index = parts.firstIndex(of: "CloudStorage"), index + 1 < parts.count {
            let provider = String(parts[index + 1].split(separator: "-").first ?? "")
            return ["GoogleDrive": "Drive", "OneDrive": "OneDrive", "Dropbox": "Dropbox", "Box": "Box"][provider] ?? provider
        }
        if parts.first == "Volumes", parts.count > 1 { return parts[1] }
        let parent = (path as NSString).deletingLastPathComponent
        if parent == home { return "Home" }
        let name = (parent as NSString).lastPathComponent
        return name.isEmpty || name == "/" ? "Mac" : name
    }
}

/// A directory's tag, as Up's project tags: its two letters in its colour on
/// a soft square of the same colour.
struct LoopMonogramTag: View {
    let text: String
    let color: Color

    var body: some View {
        Text(text).font(.system(size: 8.5, weight: .bold)).tracking(0.2)
            .foregroundStyle(color)
            .frame(width: 18, height: 18)
            .background(RoundedRectangle(cornerRadius: 5, style: .continuous).fill(color.opacity(0.2)))
            .overlay(RoundedRectangle(cornerRadius: 5, style: .continuous).strokeBorder(color.opacity(0.18), lineWidth: 0.5))
            .accessibilityHidden(true)
    }
}

/// One word before a directory's name saying what is happening in it, in its
/// colour, as Up's "Completed".
struct LoopStatusWord {
    let text: String
    let color: Color
    let help: String

    /// Paused or away first, then changing now, then a review waiting.
    static func of(_ directory: LoopDirectory, live: Bool, reviewing: Bool) -> LoopStatusWord? {
        if !directory.active { return LoopStatusWord(text: "Paused", color: LoopTreeStyle.dimInk, help: "Lasso is not reading this directory") }
        if directory.offline { return LoopStatusWord(text: "Away", color: LoopTreeStyle.dimInk, help: "Its drive is not connected") }
        if live { return LoopStatusWord(text: "Changing", color: LoopTreeStyle.busy, help: "Changed in the last ten minutes") }
        if reviewing { return LoopStatusWord(text: "Review", color: LoopTreeStyle.review, help: "Edits wait for approval") }
        return nil
    }
}

/// Orca's mark for work under way: an amber ring open on the right, as a C.
struct LoopBusyGlyph: View {
    var size: CGFloat = 10

    var body: some View {
        Circle().trim(from: 0.12, to: 0.88)
            .stroke(LoopTreeStyle.busy, style: StrokeStyle(lineWidth: max(1.5, size / 5.5), lineCap: .round))
            .frame(width: size, height: size)
            .accessibilityLabel("Changing now")
    }
}

/// A directory: a row with the chevron that opens it into its folders and
/// files, its tag, its status word, its name, its notes and its age; and,
/// when there is more to say, the lines under it. Chosen, it sits in Orca's
/// outlined card; under the pointer, faintly lighter.
struct LoopDirectoryRow<Leading: View, Trailing: View, Below: View>: View {
    let id: LoopSidebarItem
    let title: String
    var status: LoopStatusWord? = nil
    var chosen = false
    /// Whether its folders and files show below it; nil when it has none.
    var open: Bool? = nil
    /// Opens or closes it, from its chevron; nil where it cannot be turned now.
    var turn: (() -> Void)? = nil
    let click: (Bool) -> Void
    @ViewBuilder var leading: Leading
    @ViewBuilder var trailing: Trailing
    @ViewBuilder var below: Below
    @Environment(\.loopFocusList) private var focusList
    @State private var hovering = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 0) {
                // Under the chevron runs the line down its folders and files.
                LoopTreeChevron(open: open ?? false, hidden: open == nil, turn: turn)
                    .padding(.trailing, 4)
                leading.frame(width: LoopTreeStyle.slot, height: LoopTreeStyle.slot)
                    .padding(.trailing, LoopTreeStyle.gap)
                if let status {
                    Text(status.text).font(LoopTreeStyle.font(14)).foregroundStyle(status.color)
                        .lineLimit(1).fixedSize()
                        .padding(.trailing, 6)
                        .help(status.help)
                }
                Text(title).font(LoopTreeStyle.font(14)).tracking(LoopTreeStyle.navTracking)
                    .foregroundStyle(chosen || hovering ? LoopTreeStyle.ink : LoopTreeStyle.titleInk)
                    .lineLimit(1).truncationMode(.tail)
                Spacer(minLength: 6)
                trailing
            }
            .frame(height: LoopTreeStyle.rowHeight)
            .contentShape(Rectangle())
            .onTapGesture {
                focusList()
                click((NSApp.currentEvent?.clickCount ?? 1) >= 2)
            }
            below
        }
        .padding(.leading, LoopTreeStyle.lead)
        .padding(.trailing, LoopTreeStyle.lead + 3)
        .background {
            if chosen {
                LoopTreeWell()
            } else if hovering {
                RoundedRectangle(cornerRadius: 9, style: .continuous).fill(LoopTreeStyle.hoverFill)
            }
        }
        .contentShape(Rectangle())
        .onHover { hovering = $0 }
        .animation(.easeOut(duration: 0.12), value: hovering)
        .padding(.horizontal, LoopTreeStyle.margin)
        .padding(.vertical, chosen ? 2 : 0)
        .id(id)
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(chosen ? [.isButton, .isSelected] : .isButton)
        .accessibilityLabel(title)
        .accessibilityAction { click(false) }
    }
}

// MARK: The glass

/// The column's ground: Liquid Glass on macOS 26 with the desktop showing
/// through, the sidebar's own vibrancy before it, both under a dark wash so
/// the words stay steady; solid charcoal when Reduce Transparency is on.
struct LoopSidebarGlass: View {
    var body: some View {
        if NSWorkspace.shared.accessibilityDisplayShouldReduceTransparency {
            LoopTreeStyle.ground
        } else {
            LoopSidebarGlassView().overlay(LoopTreeStyle.glassWash)
        }
    }
}

private struct LoopSidebarGlassView: NSViewRepresentable {
    func makeNSView(context: Context) -> NSView {
        if #available(macOS 26.0, *) {
            let glass = NSGlassEffectView()
            glass.style = .regular
            glass.cornerRadius = 0
            // A cool dark smoke, as Up's sidebar: the desktop's colours show through it.
            glass.tintColor = NSColor(srgbRed: 0.09, green: 0.10, blue: 0.14, alpha: 0.42)
            return glass
        }
        let effect = NSVisualEffectView()
        effect.material = .sidebar
        effect.blendingMode = .behindWindow
        effect.state = .active
        return effect
    }

    func updateNSView(_ view: NSView, context: Context) {}
}

// MARK: The foot

/// A button at the foot, as Up's: an icon in its own quarter of the width.
struct LoopFootButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        LoopHover { hovering in
            configuration.label
                .environment(\.loopIconStroke, LoopTreeStyle.toolStroke)
                .frame(width: 34, height: 30)
                .background(RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .fill(hovering ? Color.white.opacity(0.08) : .clear))
                .opacity(configuration.isPressed ? 0.7 : 1)
                .contentShape(Rectangle())
        }
    }
}

/// A small icon button at the end of a heading.
struct LoopSidebarToolStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        LoopHover { hovering in
            configuration.label
                .environment(\.loopIconStroke, LoopTreeStyle.toolStroke)
                .frame(minWidth: 22, minHeight: 22)
                .background(RoundedRectangle(cornerRadius: 5, style: .continuous)
                    .fill(hovering ? Color.white.opacity(0.08) : .clear))
                .opacity(configuration.isPressed ? 0.7 : 1)
                .contentShape(Rectangle())
        }
    }
}

/// The bell at the foot, as Up's: a line bell with a dot while things wait on
/// the person, its list dropping from it on a click.
struct LoopSidebarBell: View {
    @ObservedObject var store: LoopStore
    @ObservedObject var reviews: LoopReviewModel
    @State private var showing = false

    var body: some View {
        let notifications = LoopNotification.list(store: store, reviews: reviews)
        Button { showing.toggle() } label: {
            LoopLucideIcon(icon: .bell, size: 17, color: LoopTreeStyle.toolInk)
                .overlay(alignment: .topTrailing) {
                    if !notifications.isEmpty {
                        Circle().fill(Color.white).frame(width: 6, height: 6)
                            .overlay(Circle().strokeBorder(Color.black.opacity(0.35), lineWidth: 1))
                            .offset(x: 2, y: -2)
                    }
                }
        }
        .buttonStyle(LoopFootButtonStyle())
        .help(notifications.isEmpty ? "Nothing is waiting on you" : "\(notifications.count) waiting on you")
        .accessibilityLabel(notifications.isEmpty ? "Notifications" : "\(notifications.count) notifications")
        .popover(isPresented: $showing, arrowEdge: .top) {
            LoopNotificationList(notifications: notifications) { notification in
                showing = false
                store.open(notification)
            }
        }
    }
}
