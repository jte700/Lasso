// The report's General and Activity tabs, and the Activity tab's timeline:
// each event a grey dot on a thin line, its date and time, what happened,
// who did it (a person's round initial, an AI's logo with an AI pill, or
// Lasso), what was asked for in a grey box, and its details folded under a
// line that bends from the avatar. Sizes follow the activity panel the
// design was taken from, read at 0.72 point to its pixel.

import SwiftUI

/// The report's two tabs.
enum DocumentCheckTab: String, CaseIterable, Identifiable {
    case general = "General"
    case activity = "Activity"

    var id: String { rawValue }
}

/// The tabs under the report's heading: a line under the chosen one, a hairline across beneath them all.
struct DocumentCheckTabs: View {
    @Binding var selection: DocumentCheckTab
    let palette: DocumentCheckPalette

    var body: some View {
        ZStack(alignment: .bottom) {
            Rectangle().fill(palette.line).frame(height: 1)
            HStack(alignment: .bottom, spacing: 17) {
                ForEach(DocumentCheckTab.allCases) { tab in
                    let chosen = tab == selection
                    Button { selection = tab } label: {
                        VStack(spacing: 9) {
                            Text(tab.rawValue).font(LoopLook.font(13, chosen ? .medium : .regular))
                                .foregroundStyle(chosen ? palette.ink : palette.secondary)
                                .padding(.horizontal, 4)
                            Rectangle().fill(chosen ? palette.ink : Color.clear).frame(height: 1.5)
                        }
                        .fixedSize()
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(chosen ? .isSelected : [])
                }
                Spacer(minLength: 0)
            }
        }
    }
}

/// The Activity tab: every event, newest first, on one line of dots.
struct DocumentCheckTimeline: View {
    let events: [DocumentCheckEvent]
    let palette: DocumentCheckPalette
    var note: String?
    /// The events whose details show.
    @State var open: Set<String> = []
    /// The events whose save's change shows.
    @State private var changes: Set<String> = []

    /// The widest the timeline grows, so its grey boxes keep a reading width.
    static let width: CGFloat = 600

    var body: some View {
        if palette.scheme == .dark {
            LazyVStack(alignment: .leading, spacing: 0) {
                timelineContent
            }
        } else {
            VStack(alignment: .leading, spacing: 0) {
                timelineContent
            }
        }
    }

    @ViewBuilder private var timelineContent: some View {
        ForEach(Array(events.enumerated()), id: \.element.id) { index, event in
            DocumentCheckEventRow(event: event, palette: palette, last: index == events.count - 1,
                                  open: open.contains(event.id),
                                  toggle: { flip(event.id, in: $open) },
                                  changeOpen: changes.contains(event.id),
                                  toggleChange: { flip(event.id, in: $changes) })
        }
        if let note {
            Text(note).font(LoopLook.font(12)).foregroundStyle(palette.faint)
                .padding(.top, events.isEmpty ? 0 : 28)
                .padding(.leading, events.isEmpty ? 0 : DocumentCheckEventRow.textInset)
        }
    }

    private func flip(_ id: String, in set: Binding<Set<String>>) {
        withAnimation(.easeOut(duration: 0.2)) {
            if set.wrappedValue.contains(id) { set.wrappedValue.remove(id) } else { set.wrappedValue.insert(id) }
        }
    }
}

/// One event: its dot and line, then when, what, who, what was asked, and its details.
struct DocumentCheckEventRow: View {
    let event: DocumentCheckEvent
    let palette: DocumentCheckPalette
    var last = false
    /// Whether its details show; a PDF shows them all.
    var open = false
    /// Opens or closes the details; nil where they cannot be folded.
    var toggle: (() -> Void)?
    /// Whether what the save changed shows under the event.
    var changeOpen = false
    /// Opens or closes what the save changed; nil where it cannot be opened, as in a PDF.
    var toggleChange: (() -> Void)?

    static let dot: CGFloat = 8
    /// From the dot's column to the words: the dot's centre sits 15 points left of them.
    static let railSpacing: CGFloat = 11
    static var textInset: CGFloat { dot + railSpacing }
    /// The date's line, whose middle the dot sits on.
    static let dateLine: CGFloat = 16
    /// Room between the line and a dot above or below it.
    static let lineGap: CGFloat = 10
    /// From an event's last line to the next event's date.
    static let eventGap: CGFloat = 35
    /// How far the grey boxes sit in from the words.
    static let boxInset: CGFloat = 18
    /// Where a person's or an AI's mark sits, and where the details' words start.
    static let avatar: CGFloat = 14
    static let disclosureInset: CGFloat = 21.5
    static let actorLine: CGFloat = 17

    var body: some View {
        HStack(alignment: .top, spacing: Self.railSpacing) {
            rail
            content.padding(.bottom, last ? 0 : Self.eventGap)
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    private var rail: some View {
        let dotTop = (Self.dateLine - Self.dot) / 2
        return VStack(spacing: 0) {
            Circle().fill(palette.dot).frame(width: Self.dot, height: Self.dot).padding(.top, dotTop)
            if !last {
                Rectangle().fill(palette.rail).frame(width: 1).frame(maxHeight: .infinity)
                    .padding(.top, Self.lineGap)
                    // The next event's dot sits `dotTop` into its row.
                    .padding(.bottom, max(0, Self.lineGap - dotTop))
            }
        }
        .frame(width: Self.dot)
    }

    private var content: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(event.when).font(LoopLook.font(13)).foregroundStyle(palette.secondary)
                .frame(height: Self.dateLine)
            HStack(alignment: .center, spacing: 10) {
                Text(event.title).font(LoopLook.font(13.5, .medium)).foregroundStyle(palette.ink)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
                if event.changeId != nil, let toggleChange {
                    DocumentCheckChangeButton(open: changeOpen, palette: palette, toggle: toggleChange)
                }
            }
            .padding(.top, 12)
            actor.padding(.top, 12)
            if event.note != nil || event.hasDetails {
                tail.padding(.top, event.note == nil ? 12.5 : 11)
            }
            if open, event.hasDetails {
                DocumentCheckDetailsBox(event: event, palette: palette)
                    .padding(.top, 11)
                    .padding(.leading, Self.boxInset)
                    .transition(.opacity.combined(with: .move(edge: .top)))
            }
            if changeOpen, let changeId = event.changeId {
                DocumentCheckChangePanel(changeId: changeId)
                    .padding(.top, 14)
                    .transition(.opacity.combined(with: .move(edge: .top)))
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var actor: some View {
        HStack(spacing: 7) {
            DocumentCheckAvatar(actor: event.actor, palette: palette)
            Text(event.actor.name).font(LoopLook.font(13)).foregroundStyle(palette.ink)
                .underline(event.actor.kind != .unknown, pattern: .dot, color: palette.faint)
                .lineLimit(1)
            if case .ai(let style) = event.actor.kind {
                DocumentCheckAIPill(color: style.color, palette: palette)
            }
        }
        .frame(height: Self.actorLine)
    }

    /// What was asked, then the line that opens the details, joined to the avatar by a bent line.
    private var tail: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let note = event.note {
                Text(note).font(LoopLook.font(11.5)).foregroundStyle(palette.ink).lineSpacing(3)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 7).padding(.vertical, 8)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(RoundedRectangle(cornerRadius: 4.5, style: .continuous).fill(palette.wash))
                    .padding(.leading, Self.boxInset)
            }
            if event.hasDetails { disclosure }
        }
        .background(alignment: .topLeading) {
            if event.hasDetails {
                // From just under the avatar, past the note, round into the details' line.
                let rise: CGFloat = (event.note == nil ? 12.5 : 11) + (Self.actorLine - Self.avatar) / 2 - 2
                DocumentCheckElbow(centre: Self.avatar / 2, reach: Self.disclosureInset - 5, fromBottom: Self.actorLine / 2)
                    .stroke(palette.elbow, lineWidth: 1)
                    .padding(.top, -rise)
            }
        }
    }

    private var disclosure: some View {
        Button { toggle?() } label: {
            HStack(spacing: 7) {
                Text(event.detailsTitle).font(LoopLook.font(13)).foregroundStyle(palette.ink)
                Image(systemName: "chevron.down").font(.system(size: 8.5, weight: .semibold)).foregroundStyle(palette.secondary)
                    .rotationEffect(.degrees(open ? 180 : 0))
            }
            .frame(height: Self.actorLine)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        // A PDF shows the line as it is, not dimmed as a disabled button would be.
        .allowsHitTesting(toggle != nil)
        .padding(.leading, Self.disclosureInset)
    }
}

/// A line down from the avatar that bends into the details' line.
struct DocumentCheckElbow: Shape {
    /// The avatar's middle, across.
    let centre: CGFloat
    /// Where the line stops, short of the words.
    let reach: CGFloat
    /// The details' line's middle, up from the bottom.
    let fromBottom: CGFloat
    var radius: CGFloat = 4

    func path(in rect: CGRect) -> Path {
        var path = Path()
        let y = rect.maxY - fromBottom
        path.move(to: CGPoint(x: centre, y: rect.minY))
        path.addLine(to: CGPoint(x: centre, y: y - radius))
        path.addQuadCurve(to: CGPoint(x: centre + radius, y: y), control: CGPoint(x: centre, y: y))
        path.addLine(to: CGPoint(x: reach, y: y))
        return path
    }
}

/// A person's initial on a soft round, an AI's logo, Lasso's window, or a question mark for no one named.
struct DocumentCheckAvatar: View {
    let actor: DocumentCheckActor
    let palette: DocumentCheckPalette
    var size: CGFloat = DocumentCheckEventRow.avatar

    var body: some View {
        switch actor.kind {
        case .person:
            let tint = actor.avatarTint
            Circle().fill(Color(nsColor: tint.fill))
                .overlay(Text(actor.initial).font(LoopLook.font(size * 0.52, .semibold)).foregroundStyle(Color(nsColor: tint.letter)))
                .frame(width: size, height: size)
                .youFace(actor.isYou, size: size)
        case .ai(let style):
            AIAgentBadge(style: style, tile: size * 27 / 34).frame(width: size, height: size)
        case .lasso:
            Image(systemName: "macwindow").font(.system(size: size * 0.82, weight: .regular)).foregroundStyle(palette.secondary)
                .frame(width: size, height: size)
        case .unknown:
            Circle().strokeBorder(palette.faint, style: StrokeStyle(lineWidth: 1, dash: [2, 1.5]))
                .overlay(Text("?").font(LoopLook.font(size * 0.55, .semibold)).foregroundStyle(palette.faint))
                .frame(width: size, height: size)
        }
    }
}

/// The pill beside an AI's name, in that AI's colour.
struct DocumentCheckAIPill: View {
    let color: NSColor
    let palette: DocumentCheckPalette

    var body: some View {
        let words = palette.scheme == .dark ? color.blended(withFraction: 0.3, of: .white) : color.blended(withFraction: 0.55, of: .black)
        Text("AI").font(LoopLook.font(11, .medium)).foregroundStyle(Color(nsColor: words ?? color))
            .padding(.horizontal, 7).padding(.vertical, 2)
            .background(Capsule().fill(Color(nsColor: color).opacity(palette.scheme == .dark ? 0.24 : 0.28)))
    }
}

/// An event's details, open: each a label over what the record says, then what came of it.
struct DocumentCheckDetailsBox: View {
    let event: DocumentCheckEvent
    let palette: DocumentCheckPalette

    var body: some View {
        VStack(alignment: .leading, spacing: 15.5) {
            ForEach(event.details) { detail in
                group(label: detail.label) {
                    Text(detail.value).font(LoopLook.font(12.5, .medium)).foregroundStyle(palette.ink)
                        .underline(detail.name, pattern: .dot, color: palette.faint)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            if let outcome = event.outcome {
                group(label: "Result") {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        icon(outcome.state)
                        Text(outcome.text).font(LoopLook.font(12.5, .medium)).foregroundStyle(palette.ink)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
        }
        .padding(.horizontal, 8).padding(.top, 9).padding(.bottom, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 4.5, style: .continuous).fill(palette.wash))
    }

    private func group<Value: View>(label: String, @ViewBuilder value: () -> Value) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(label).font(LoopLook.font(11)).foregroundStyle(palette.secondary)
            value()
        }
    }

    private func icon(_ state: DocumentCheckOutcome.State) -> some View {
        let (symbol, tint): (String, Color) = switch state {
        case .intact: ("checkmark.circle.fill", palette.done)
        case .partial: ("circle.lefthalf.filled", palette.secondary)
        case .gone: ("minus.circle.fill", palette.faint)
        case .unknown: ("questionmark.circle.fill", palette.faint)
        case .warning: ("exclamationmark.triangle.fill", palette.caution)
        }
        return Image(systemName: symbol).font(.system(size: 11.5, weight: .semibold)).foregroundStyle(tint)
    }
}
