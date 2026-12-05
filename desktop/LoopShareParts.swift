// The share card's pieces (LoopShareFlow.swift), in The Loop's own look:
// a way to share as a row, a setting as a row in a grouped box, the field
// that turns typed addresses into tokens, and the card's close button.

import SwiftUI

/// A small heading over a group, as New Review's.
struct LoopShareSectionLabel: View {
    let text: String

    var body: some View {
        Text(text).font(LoopTheme.sectionFont).foregroundStyle(LoopLook.ink3)
    }
}

/// One way of sharing: its icon, name and what it means, a check when chosen.
struct LoopShareWayRow: View {
    let way: LoopShareWay
    /// Why this file cannot be shared this way; the row is dimmed and says so.
    let reason: String?
    let chosen: Bool
    let choose: () -> Void

    var body: some View {
        LoopHover { hovering in
            Button(action: choose) {
                HStack(spacing: 12) {
                    LoopLucideIcon(icon: way.icon, size: 15, color: chosen ? LoopLook.ink : LoopLook.ink2)
                        .frame(width: 30, height: 30)
                        .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(LoopLook.lift))
                    VStack(alignment: .leading, spacing: 2) {
                        Text(way.title).font(LoopLook.font(13.5, .medium)).foregroundStyle(LoopLook.ink)
                        Text(reason ?? way.detail).font(LoopLook.font(12)).foregroundStyle(LoopLook.ink3)
                            .lineLimit(1).truncationMode(.tail)
                    }
                    Spacer(minLength: 8)
                    Image(systemName: "checkmark")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(LoopLook.sky)
                        .opacity(chosen ? 1 : 0)
                }
                .padding(.horizontal, 10)
                .frame(height: 50)
                .background(RoundedRectangle(cornerRadius: LoopLook.rowRadius, style: .continuous)
                    .fill(chosen ? LoopLook.raise : (hovering && reason == nil ? LoopTheme.cardHover : .clear)))
                .overlay(RoundedRectangle(cornerRadius: LoopLook.rowRadius, style: .continuous)
                    .strokeBorder(chosen ? LoopLook.line : .clear, lineWidth: 1))
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(reason != nil)
            .opacity(reason == nil ? 1 : 0.45)
            .animation(.easeOut(duration: 0.12), value: chosen)
        }
        .accessibilityLabel("\(way.title). \(reason ?? way.detail)")
        .accessibilityAddTraits(chosen ? .isSelected : [])
    }
}

/// A setting in the send step's grouped box: icon and name at the left, its control at the right.
struct LoopShareSettingRow<Control: View>: View {
    let icon: LoopLucide
    let title: String
    @ViewBuilder var control: () -> Control

    var body: some View {
        HStack(spacing: 10) {
            LoopLucideIcon(icon: icon, size: 14, color: LoopLook.ink2).frame(width: 20)
            Text(title).font(LoopLook.font(13)).foregroundStyle(LoopLook.ink)
            Spacer(minLength: 8)
            control()
        }
        .padding(.horizontal, 10)
        .frame(height: 40)
    }
}

/// Addresses as tokens, and a field for one more.
struct LoopShareAddressField: View {
    @Binding var recipients: [String]
    @Binding var draft: String
    var focused: FocusState<Bool>.Binding
    let submit: () -> Void
    let typed: () -> Void

    var body: some View {
        HStack(spacing: 8) {
            LoopLucideIcon(icon: .mail, size: 14, color: LoopLook.ink3)
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    ForEach(recipients, id: \.self, content: token)
                    TextField("", text: $draft, prompt: Text(verbatim: recipients.isEmpty ? "Add an email" : "Add another")
                        .foregroundColor(LoopLook.ink3))
                        .textFieldStyle(.plain)
                        .font(LoopLook.font(13))
                        .foregroundStyle(LoopLook.ink)
                        .frame(minWidth: 150)
                        .focused(focused)
                        .onSubmit(submit)
                        .onChange(of: draft) { _ in typed() }
                }
            }
        }
        .padding(.horizontal, 10)
        .frame(height: 38)
        .background(RoundedRectangle(cornerRadius: LoopLook.rowRadius, style: .continuous).fill(LoopLook.raise))
        .overlay(RoundedRectangle(cornerRadius: LoopLook.rowRadius, style: .continuous)
            .strokeBorder(focused.wrappedValue ? LoopLook.sky.opacity(0.55) : LoopLook.line, lineWidth: 1))
        .contentShape(Rectangle())
        .onTapGesture { focused.wrappedValue = true }
    }

    private func token(_ address: String) -> some View {
        HStack(spacing: 5) {
            Text(address).font(LoopLook.font(12.5, .medium)).foregroundStyle(LoopLook.ink).lineLimit(1)
            Button { recipients = recipients.filter { $0 != address } } label: {
                LoopLucideIcon(icon: .x, size: 10, color: LoopLook.ink2)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Remove \(address)")
        }
        .padding(.leading, 9).padding(.trailing, 7)
        .frame(height: 24)
        .background(RoundedRectangle(cornerRadius: 7, style: .continuous).fill(LoopLook.lift))
    }
}

/// The card's close button, at its top right.
struct LoopShareCloseButton: View {
    let action: () -> Void

    var body: some View {
        LoopHover { hovering in
            Button(action: action) {
                LoopLucideIcon(icon: .x, size: 13, color: hovering ? LoopLook.ink : LoopLook.ink2)
                    .frame(width: 26, height: 26)
                    .background(Circle().fill(hovering ? LoopLook.raise : .clear))
                    .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .keyboardShortcut(.cancelAction)
            .help("Close")
            .accessibilityLabel("Close")
        }
    }
}
