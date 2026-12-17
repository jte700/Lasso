// A tip's card, after an onboarding card the user gave: soft white with
// very round corners, painted fur in a speech bubble across the top
// (FeatureTipFur.swift), the feature at work under its tail
// (FeatureTipDemos.swift), a line and a sentence about it, and one black
// button. Figtree throughout, light whatever the Mac is set to.

import SwiftUI

final class FeatureTipModel: ObservableObject {
    @Published var tip = FeatureTip.typing
    @Published var index = 0
    /// When the page shown opened: the clock its fur and demo share.
    @Published var start = Date()
    /// In place, rather than on its way in or out.
    @Published var isIn = false
    var cast = FeatureTipCast()

    var page: FeatureTipPage { tip.pages[min(index, tip.pages.count - 1)] }
    var isLast: Bool { index >= tip.pages.count - 1 }
}

struct FeatureTipCard: View {
    static let width = FeatureTipFur.size.width
    static let height: CGFloat = 478
    static let radius: CGFloat = 44
    /// Room around the card for its shadow and for the spring it arrives on.
    static let margin: CGFloat = 36
    static var panelSize: CGSize { CGSize(width: width + 2 * margin, height: height + 2 * margin) }

    @ObservedObject var model: FeatureTipModel
    /// The button on the last page, or on one before it.
    let done: () -> Void
    let next: () -> Void

    private static let paper = LoopLook.rgb(0xF5F5F3)
    private static let button = LoopLook.rgb(0x11110F)
    private let still = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
    private var shape: RoundedRectangle { RoundedRectangle(cornerRadius: Self.radius, style: .continuous) }

    var body: some View {
        let page = model.page
        VStack(spacing: 0) {
            FeatureTipFur(page: page, start: model.start)
                .frame(width: FeatureTipFur.size.width, height: FeatureTipFur.size.height)
                .accessibilityHidden(true)
            TimelineView(.animation(paused: still)) { context in
                FeatureTipDemo(page: page, time: time(context.date, page), cast: model.cast)
            }
            .id(page)
            .accessibilityHidden(true)
            VStack(spacing: 8) {
                Text(page.title)
                    .font(LoopLook.font(17, .semibold))
                    .loopTracking(-0.015, size: 17)
                    .foregroundStyle(LoopTourLook.ink)
                    .accessibilityAddTraits(.isHeader)
                Text(page.body)
                    .font(LoopLook.font(12.5))
                    .foregroundStyle(LoopTourLook.ink2)
                    .lineSpacing(3.5)
                    .multilineTextAlignment(.center)
                    .frame(width: 272, height: 58, alignment: .top)
            }
            .id(page.rawValue + "words")
            .transition(.opacity)
            .padding(.top, 12)
            Spacer(minLength: 0)
            Button(action: model.isLast ? done : next) {
                HStack(spacing: 9) {
                    Text(model.isLast ? "Got it" : "Next")
                    Image(systemName: "arrow.right").font(.system(size: 12, weight: .semibold))
                }
            }
            .buttonStyle(FeatureTipButtonStyle(fill: Self.button, ink: Self.paper))
            .padding(.bottom, 22)
        }
        .frame(width: Self.width, height: Self.height)
        .background(Self.paper)
        .clipShape(shape)
        .background(shape.fill(Self.paper)
            .shadow(color: .black.opacity(0.16), radius: 20, y: 8)
            .shadow(color: .black.opacity(0.08), radius: 2, y: 1))
        .scaleEffect(model.isIn || still ? 1 : 0.9)
        .opacity(model.isIn ? 1 : 0)
        .frame(width: Self.panelSize.width, height: Self.panelSize.height)
        .environment(\.colorScheme, .light)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Lasso tip")
    }

    private func time(_ date: Date, _ page: FeatureTipPage) -> LoopDemoTime {
        LoopDemoTime(t: still ? page.still : max(0, date.timeIntervalSince(model.start)).truncatingRemainder(dividingBy: page.loop),
                     loop: page.loop)
    }
}

private struct FeatureTipButtonStyle: ButtonStyle {
    let fill: Color
    let ink: Color

    func makeBody(configuration: Configuration) -> some View {
        LoopHover { hovering in
            configuration.label
                .font(LoopLook.font(14.5, .semibold))
                .foregroundStyle(ink)
                .frame(minWidth: 134, minHeight: 42)
                .background(Capsule().fill(fill.opacity(hovering ? 0.86 : 1)))
                .scaleEffect(configuration.isPressed ? 0.96 : 1)
                .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
                .contentShape(Capsule())
        }
    }
}
