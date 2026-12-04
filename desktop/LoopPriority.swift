// A review's priority as The Loop draws it, after the priority field of a
// ticket tool's details pane: a faceted gem in the level's colour (grey for
// Low, lavender for Medium, pink for High) beside its name, as a pill; and,
// to choose one, a small dark menu headed "Priority" that drops beside the
// pill, its rows lit under the pointer.

import Cocoa
import SwiftUI

extension LoopReviewPriority {
    var color: Color {
        switch self {
        case .low: return LoopLook.rgb(0x8E8E96)
        case .medium: return LoopLook.rgb(0x8B8CF8)
        case .high: return LoopLook.rgb(0xF2547E)
        }
    }
}

/// A gem seen face on: a hexagon of facets in shades of one colour, lit from above.
struct LoopPriorityGem: View {
    let priority: LoopReviewPriority
    var size: CGFloat = 16

    var body: some View {
        let color = priority.color
        ZStack {
            LoopGemFacet(points: [(12, 1.5), (21.5, 7), (17, 9.2), (7, 9.2), (2.5, 7)]).fill(color.mix(.white, 0.3))
            LoopGemFacet(points: [(2.5, 7), (7, 9.2), (12, 18), (2.5, 17)]).fill(color)
            LoopGemFacet(points: [(21.5, 7), (21.5, 17), (12, 18), (17, 9.2)]).fill(color.mix(.black, 0.22))
            LoopGemFacet(points: [(2.5, 17), (12, 18), (21.5, 17), (12, 22.5)]).fill(color.mix(.black, 0.38))
            LoopGemFacet(points: [(7, 9.2), (17, 9.2), (12, 18)]).fill(color.mix(.white, 0.55))
        }
        .frame(width: size, height: size)
        .accessibilityLabel("\(priority.title) priority")
    }
}

/// One facet of the gem, its corners on a 24-point grid.
private struct LoopGemFacet: Shape {
    let points: [(CGFloat, CGFloat)]

    func path(in rect: CGRect) -> Path {
        let scale = min(rect.width, rect.height) / 24
        var path = Path()
        for (index, point) in points.enumerated() {
            let place = CGPoint(x: rect.minX + point.0 * scale, y: rect.minY + point.1 * scale)
            if index == 0 { path.move(to: place) } else { path.addLine(to: place) }
        }
        path.closeSubpath()
        return path
    }
}

private extension Color {
    /// This colour moved part of the way toward another.
    func mix(_ other: Color, _ amount: Double) -> Color {
        let a = NSColor(self).usingColorSpace(.sRGB) ?? .gray
        let b = NSColor(other).usingColorSpace(.sRGB) ?? .gray
        let blend = { (x: CGFloat, y: CGFloat) in Double(x + (y - x) * amount) }
        return Color(.sRGB, red: blend(a.redComponent, b.redComponent), green: blend(a.greenComponent, b.greenComponent),
                     blue: blend(a.blueComponent, b.blueComponent), opacity: 1)
    }
}

/// A priority as a pill: its gem and its name.
struct LoopPriorityPill: View {
    let priority: LoopReviewPriority
    var lit = false

    var body: some View {
        HStack(spacing: 7) {
            LoopPriorityGem(priority: priority, size: 15)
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

/// The menu itself: "Priority" at its head, then each level with its gem, lit under the pointer.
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
                        LoopPriorityGem(priority: level, size: 16)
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
