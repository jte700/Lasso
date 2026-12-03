// The glass card shown while the pointer rests on text no AI record
// explains: its kind's symbol in its colour, a headline, and what is known,
// a sentence a row. It never takes a click, as the AI card does not.

import Cocoa
import SwiftUI

struct AIUnrecordedCard: View {
    let part: AIUnrecorded
    let style: AIAgentStyle
    var now = Date()

    private var tint: Color { Color(nsColor: style.color) }

    private var symbol: String {
        switch part.kind {
        case .unverified: "questionmark.circle.fill"
        case .pastedAtOnce: "doc.on.clipboard.fill"
        case .link: "link.circle.fill"
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 9) {
            HStack(alignment: .center, spacing: 8) {
                Image(systemName: symbol)
                    .font(.system(size: 20, weight: .regular))
                    .foregroundStyle(tint)
                    .frame(width: 26, height: 26)
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(part.headline)
                        .font(LoopLook.font(13.5, .semibold))
                        .foregroundStyle(part.kind == .link ? tint : .primary)
                        .lineLimit(1)
                        .minimumScaleFactor(0.85)
                    Spacer(minLength: 4)
                    if let at = part.at {
                        Text(AIProvenanceCard.when(at, now: now)).font(LoopLook.font(11)).foregroundStyle(.secondary).lineLimit(1)
                    }
                }
            }
            ForEach(Array(part.facts.enumerated()), id: \.offset) { index, fact in
                if index == part.facts.count - 1 { Rectangle().fill(Color.primary.opacity(0.08)).frame(height: 1) }
                row(symbol: index == part.facts.count - 1 ? "eye.slash" : "circle.fill", text: fact, small: index != part.facts.count - 1)
            }
        }
        .padding(.horizontal, 13)
        .padding(.vertical, 12)
        .frame(width: AIProvenanceCard.width, alignment: .leading)
    }

    private func row(symbol: String, text: String, small: Bool) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Image(systemName: symbol).font(.system(size: small ? 5 : 10, weight: .semibold)).foregroundStyle(tint)
                .frame(width: 14, alignment: .center)
            Text(text).font(LoopLook.font(11)).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
        }
    }
}
