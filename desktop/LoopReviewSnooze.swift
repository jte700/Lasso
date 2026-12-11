// Snooze on Review Changes: a pill in the open review's header and a clock in
// the bar over ticked reviews, each dropping a small dark menu of times (later
// today, tomorrow, next week, until the folder's next save), numbered 1 to 4
// for the keys, with "Unsnooze now" for reviews already snoozed. The arrows
// light a row and Return chooses it; Escape or H again closes it.

import SwiftUI

/// The header's Snooze pill, with its menu below it.
struct LoopSnoozeButton: View {
    @ObservedObject var model: LoopReviewModel
    let item: LoopInboxItem

    var body: some View {
        let open = model.snoozeMenu.map { !$0.fromSelection } ?? false
        LoopHover { hovering in
            Button { model.openSnoozeMenu(fromSelection: false) } label: {
                HStack(spacing: 6) {
                    Image(systemName: "clock").font(.system(size: 11, weight: .medium))
                    Text(item.snooze == nil ? "Snooze" : "Snoozed").font(LoopReviewStyle.font(13))
                    Image(systemName: "chevron.down").font(.system(size: 8, weight: .semibold)).foregroundStyle(LoopLook.ink3)
                }
                .foregroundStyle(hovering || open ? LoopLook.ink : LoopLook.ink2)
                .loopReviewOutline(lit: hovering || open)
            }
            .buttonStyle(.plain)
            .disabled(item.state != "open")
            .help(item.snooze.map { LoopInboxWords.until($0) + ". Snooze again or bring it back (H)" } ?? "Put this review out of sight until later (H)")
        }
        .overlay(alignment: .topTrailing) {
            if let menu = model.snoozeMenu, !menu.fromSelection {
                LoopSnoozeMenu(model: model, menu: menu).offset(y: 36)
                    .transition(.opacity.combined(with: .scale(scale: 0.96, anchor: .topTrailing)))
            }
        }
    }
}

/// The menu: "Snooze until" at its head, each time with when it comes back and its number, lit under the
/// pointer or by the arrows.
struct LoopSnoozeMenu: View {
    @ObservedObject var model: LoopReviewModel
    let menu: LoopSnoozeMenuState

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(menu.ids.count > 1 ? "Snooze \(menu.ids.count) reviews until" : "Snooze until")
                .font(LoopReviewStyle.font(12)).foregroundStyle(LoopLook.ink3)
                .padding(.horizontal, 10).padding(.top, 4).padding(.bottom, 4)
            ForEach(Array(menu.choices.enumerated()), id: \.element.id) { index, choice in
                row(index, title: choice.title, when: choice.when, symbol: symbol(choice.id))
            }
            if menu.offersUnsnooze {
                LoopLook.line2.frame(height: 1).padding(.vertical, 3).padding(.horizontal, 6)
                row(menu.choices.count, title: "Unsnooze now", when: "", symbol: "arrow.uturn.backward")
            }
        }
        .padding(6)
        .frame(width: 272, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(LoopLook.rgb(0x1B1B1D)))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Color.white.opacity(0.08), lineWidth: 1))
        .shadow(color: .black.opacity(0.45), radius: 16, y: 8)
        .fixedSize()
    }

    private func row(_ index: Int, title: String, when: String, symbol: String) -> some View {
        let lit = menu.lit == index
        return Button { model.chooseSnooze(index) } label: {
            HStack(spacing: 10) {
                Image(systemName: symbol).font(.system(size: 12, weight: .medium)).foregroundStyle(lit ? LoopLook.ink : LoopLook.ink3)
                    .frame(width: 16)
                Text(title).font(LoopReviewStyle.font(13)).foregroundStyle(LoopLook.ink)
                Spacer(minLength: 8)
                Text(when).font(LoopReviewStyle.font(12)).foregroundStyle(LoopLook.ink3).monospacedDigit()
                Text("\(index + 1)").font(LoopReviewStyle.font(11, .medium)).foregroundStyle(LoopLook.ink3)
                    .frame(width: 18, height: 18)
                    .background(RoundedRectangle(cornerRadius: 4.5, style: .continuous).fill(Color.white.opacity(0.07)))
            }
            .padding(.horizontal, 10)
            .frame(height: 32)
            .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(lit ? Color.white.opacity(0.08) : .clear))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { inside in
            guard inside, var state = model.snoozeMenu, state.lit != index else { return }
            state.lit = index
            model.snoozeMenu = state
        }
    }

    private func symbol(_ id: String) -> String {
        switch id {
        case "later": return "clock"
        case "tomorrow": return "sunrise"
        case "nextWeek": return "calendar"
        default: return "square.and.arrow.down"
        }
    }
}
