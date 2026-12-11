// How Review Changes looks, measured from the inbox clip it follows: the
// system face (the nearest the Mac has to the clip's Inter) at 13 points for
// most words and 17 for the open review's title, controls 30 points tall in
// outlined boxes with corners of 8, a light primary button, tabs whose chosen
// one sits darker than their track, and the comment box as a bordered card.
// The rest of The Loop keeps Figtree; the window's title row and sidebar are
// already in the system face.

import SwiftUI

enum LoopReviewStyle {
    /// The system face at a size and weight.
    static func font(_ size: CGFloat, _ weight: LoopLook.Weight = .regular) -> Font {
        .system(size: size, weight: Font.Weight(weight.system))
    }

    /// The height of the bars' buttons, the search field, the sort and the tabs.
    static let control: CGFloat = 30
    static let radius: CGFloat = 8
    /// How far the open review's words sit in from its edges.
    static let inset: CGFloat = 20
    /// The outline of a control, a card or the comment box.
    static let edge = LoopLook.rgb(0xF6F4EC, 0.085)
    /// The light primary button and the words on it.
    static let primary = LoopLook.rgb(0xF6F4EC)
    static let onPrimary = LoopLook.rgb(0x111110)
}

extension Font.Weight {
    init(_ weight: NSFont.Weight) {
        switch weight {
        case .medium: self = .medium
        case .semibold: self = .semibold
        case .bold: self = .bold
        default: self = .regular
        }
    }
}

/// A control drawn as an outlined box: the bar's pills, the search field, the sort.
struct LoopReviewOutline: ViewModifier {
    var lit = false
    var padding: CGFloat = 10

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: LoopReviewStyle.radius, style: .continuous)
        return content
            .padding(.horizontal, padding).frame(height: LoopReviewStyle.control)
            .background(shape.fill(lit ? LoopLook.raise : Color.white.opacity(0.001)))
            .overlay(shape.strokeBorder(LoopReviewStyle.edge, lineWidth: 1))
            .contentShape(shape)
    }
}

extension View {
    func loopReviewOutline(lit: Bool = false, padding: CGFloat = 10) -> some View {
        modifier(LoopReviewOutline(lit: lit, padding: padding))
    }
}

/// A small key drawn as a cap: ⌘, ↵.
struct LoopReviewKeycap: View {
    let key: String

    var body: some View {
        Text(key).font(LoopReviewStyle.font(10.5, .medium)).foregroundStyle(LoopLook.ink3)
            .frame(minWidth: 18).frame(height: 18)
            .background(RoundedRectangle(cornerRadius: 4.5, style: .continuous).fill(LoopLook.raise))
            .overlay(RoundedRectangle(cornerRadius: 4.5, style: .continuous).strokeBorder(LoopReviewStyle.edge, lineWidth: 1))
    }
}

/// The keys of Review Changes, from a keyboard button in the window's title row.
struct LoopReviewKeysButton: View {
    @State private var showing = false

    var body: some View {
        Button { showing.toggle() } label: {
            Image(systemName: "keyboard").font(.system(size: 13, weight: .regular)).foregroundStyle(LoopTheme.secondaryInk)
        }
        .buttonStyle(LoopSidebarToolStyle())
        .help("Keys")
        .accessibilityLabel("Keys")
        .popover(isPresented: $showing, arrowEdge: .bottom) {
            VStack(alignment: .leading, spacing: 7) {
                Text("Keys").font(LoopReviewStyle.font(13.5, .semibold)).foregroundStyle(LoopLook.ink)
                ForEach(LoopInboxWords.keys.split(separator: "\n").map(String.init), id: \.self) { line in
                    Text(line.trimmingCharacters(in: .whitespaces)).font(LoopReviewStyle.font(12.5)).foregroundStyle(LoopLook.ink2)
                }
            }
            .padding(14)
            .frame(width: 380, alignment: .leading)
        }
    }
}
