// A review's priority as The Loop draws it: a solid badge in the Mac's own
// dark-mode signal colours (green for Low, yellow for Medium, red for High)
// with a glyph cut from a darker shade of the same colour: an empty ring for
// Low, a half-filled ring for Medium, and for High an exclamation in a
// scalloped badge, so the one that needs attention has a shape of its own.
// It stands beside the level's name as a pill, in the bell's list, and, to
// choose one, in a small dark menu headed "Priority" that drops beside the pill.

import Cocoa
import SwiftUI

extension LoopReviewPriority {
    /// The badge's fill: macOS's dark-mode green, yellow and red.
    var fill: Color {
        switch self {
        case .low: return LoopLook.rgb(0x30D158)
        case .medium: return LoopLook.rgb(0xFFD60A)
        case .high: return LoopLook.rgb(0xFF453A)
        }
    }

    /// The glyph's colour: a dark shade of the fill.
    var glyph: Color {
        switch self {
        case .low: return LoopLook.rgb(0x0B4A1C)
        case .medium: return LoopLook.rgb(0x665300)
        case .high: return LoopLook.rgb(0x6B0E09)
        }
    }
}

/// The level as a solid badge, its glyph drawn on a 24-point grid.
struct LoopPriorityBadge: View {
    let priority: LoopReviewPriority
    var size: CGFloat = 16

    var body: some View {
        Canvas { context, canvas in
            let scale = min(canvas.width, canvas.height) / 24
            let frame = CGRect(origin: .zero, size: canvas)
            let shape = priority == .high
                ? LoopScallop().path(in: frame)
                : RoundedRectangle(cornerRadius: canvas.width * 0.4, style: .continuous).path(in: frame.insetBy(dx: scale, dy: scale))
            context.fill(shape, with: .color(priority.fill))
            Self.drawGlyph(priority, in: &context, scale: scale)
        }
        .frame(width: size, height: size)
        .accessibilityLabel("\(priority.title) priority")
    }

    private static func drawGlyph(_ priority: LoopReviewPriority, in context: inout GraphicsContext, scale: CGFloat) {
        let point = { (x: CGFloat, y: CGFloat) in CGPoint(x: x * scale, y: y * scale) }
        let color = GraphicsContext.Shading.color(priority.glyph)
        switch priority {
        case .low, .medium:
            let radius = 4.6 * scale
            let ring = Path(ellipseIn: CGRect(x: 12 * scale - radius, y: 12 * scale - radius, width: radius * 2, height: radius * 2))
            context.stroke(ring, with: color, lineWidth: 2.2 * scale)
            guard priority == .medium else { return }
            var half = Path()
            half.addArc(center: point(12, 12), radius: radius, startAngle: .degrees(-90), endAngle: .degrees(90), clockwise: false)
            half.closeSubpath()
            context.fill(half, with: color)
        case .high:
            var stem = Path()
            stem.move(to: point(12, 6.3))
            stem.addLine(to: point(12, 13))
            context.stroke(stem, with: color, style: StrokeStyle(lineWidth: 2.8 * scale, lineCap: .round))
            let dot = 1.6 * scale
            context.fill(Path(ellipseIn: CGRect(x: 12 * scale - dot, y: 17.2 * scale - dot, width: dot * 2, height: dot * 2)), with: color)
        }
    }
}

/// High's badge: a round badge with ten soft scallops round its edge.
private struct LoopScallop: Shape {
    static let scallops = 10.0
    static let points = 120

    func path(in rect: CGRect) -> Path {
        let scale = min(rect.width, rect.height) / 24
        var path = Path()
        for index in 0...Self.points {
            let angle = Double(index) / Double(Self.points) * 2 * .pi
            let radius = (10.2 + 1.3 * cos(Self.scallops * angle)) * scale
            let place = CGPoint(x: rect.midX + radius * sin(angle), y: rect.midY - radius * cos(angle))
            if index == 0 { path.move(to: place) } else { path.addLine(to: place) }
        }
        path.closeSubpath()
        return path
    }
}

/// A priority as a pill: its badge and its name.
struct LoopPriorityPill: View {
    let priority: LoopReviewPriority
    var lit = false

    var body: some View {
        HStack(spacing: 7) {
            LoopPriorityBadge(priority: priority, size: 17)
            Text(priority.title).font(LoopLook.font(13.5, .medium)).foregroundStyle(LoopLook.ink)
        }
        .padding(.leading, 8)
        .padding(.trailing, 11)
        .frame(height: 30)
        .background(RoundedRectangle(cornerRadius: 9, style: .continuous).fill(Color.white.opacity(lit ? 0.1 : 0.06)))
    }
}

/// The priority field of a new review: its pill, and on a click the menu
/// beside it to choose Low, Medium or High.
struct LoopPriorityPicker: View {
    @Binding var priority: LoopReviewPriority
    @State private var open = false
    @State private var hovering = false

    /// How far right of the field's start the menu drops.
    static let menuOffset: CGFloat = 120

    var body: some View {
        Button { withAnimation(.spring(response: 0.28, dampingFraction: 0.86)) { open.toggle() } } label: {
            LoopPriorityPill(priority: priority, lit: hovering || open)
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .help("How pressing this review is")
        .accessibilityLabel("Priority")
        .accessibilityValue(priority.title)
        .overlay(alignment: .topLeading) {
            if open {
                LoopPriorityMenu(chosen: priority) { choice in
                    priority = choice
                    withAnimation(.easeOut(duration: 0.14)) { open = false }
                }
                .offset(x: Self.menuOffset, y: -10)
                .transition(.opacity.combined(with: .scale(scale: 0.96, anchor: .topLeading)))
            }
        }
        .onExitCommand { withAnimation(.easeOut(duration: 0.14)) { open = false } }
    }
}

/// The menu itself: "Priority" at its head, then each level with its badge, lit under the pointer.
struct LoopPriorityMenu: View {
    let chosen: LoopReviewPriority
    let choose: (LoopReviewPriority) -> Void
    @State private var lit: LoopReviewPriority?

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text("Priority").font(LoopLook.font(12.5)).foregroundStyle(LoopLook.ink3)
                .padding(.horizontal, 10).padding(.top, 4).padding(.bottom, 4)
            ForEach(LoopReviewPriority.allCases) { level in
                Button { choose(level) } label: {
                    HStack(spacing: 10) {
                        LoopPriorityBadge(priority: level, size: 17)
                        Text(level.title).font(LoopLook.font(14)).foregroundStyle(level == chosen ? LoopLook.ink : LoopLook.ink2)
                        Spacer(minLength: 0)
                    }
                    .padding(.horizontal, 10)
                    .frame(height: 32)
                    .background(RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .fill(lit == level ? Color.white.opacity(0.07) : .clear))
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .onHover { inside in if inside { lit = level } else if lit == level { lit = nil } }
                .accessibilityAddTraits(level == chosen ? [.isSelected] : [])
            }
        }
        .padding(6)
        .frame(width: 168, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(LoopLook.rgb(0x1B1B1D)))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Color.white.opacity(0.08), lineWidth: 1))
        .shadow(color: .black.opacity(0.45), radius: 16, y: 8)
    }
}
