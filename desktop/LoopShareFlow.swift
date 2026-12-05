// Sharing a source from its Share button in The Loop: a card in the same
// look as New Review's, over the window. First the ways Lasso shares a whole
// file: whole, redacted, or marked up. Next, how long the link works, what to
// cover or draw for a redacted or marked share, and the addresses. Send makes
// the link, copies it, and opens a Mail message to them with it; with no
// address, the button only copies the link. Redacting and marking up are done
// in Lasso's share editor, opened on that way.
//
// The card holds still while it is open: it does not watch the store, so the
// store's polls leave it alone, and what it shows is worked out when its
// inputs change (the file's ways once, the key warning when the target, way
// or covered parts change), never on each redraw.

import Cocoa
import SwiftUI

extension LoopShareWay {
    var icon: LoopLucide {
        switch self {
        case .whole: return .fileText
        case .redacted: return .eyeOff
        case .marked: return .highlighter
        }
    }
}

struct LoopShareFlow: View, Equatable {
    /// Not observed: the card needs the store's server and actions, not its every change.
    let store: LoopStore
    let source: LoopSource

    private enum Step { case choose, send }
    private enum Phase: Equatable { case idle, working, done(String), failed(String) }

    enum Expiry: Int, CaseIterable, Identifiable {
        case oneHour = 1
        case sixHours = 6
        case oneDay = 24
        case twoDays = 48

        var id: Int { rawValue }
        var label: String {
            switch self {
            case .oneHour: return "1 hour"
            case .sixHours: return "6 hours"
            case .oneDay: return "24 hours"
            case .twoDays: return "48 hours"
            }
        }

        /// ISO-8601 expiry timestamp; nil for the server's default 48-hour lifetime.
        func expiresAtISO(from now: Date = Date()) -> String? {
            guard self != .twoDays else { return nil }
            return ISO8601DateFormatter().string(from: now.addingTimeInterval(TimeInterval(rawValue * 3600)))
        }
    }

    private let options: LoopShareOptions
    @State private var step = Step.choose
    @State private var way: LoopShareWay
    /// What the share editor returned, for a redacted or marked-up share.
    @State private var configuration: ShareConfiguration?
    @State private var expiry = Expiry.twoDays
    @State private var recipients: [String] = []
    @State private var draft = ""
    @State private var phase = Phase.idle
    @State private var target: LoopShareTarget?
    /// Kept, not computed in the body: refreshed when the target, way or covered parts change.
    @State private var keyWarning: String?
    @State private var shown = false
    @FocusState private var addressFocused: Bool

    private static let width: CGFloat = 460
    private static let radius = LoopLook.cardRadius + 4

    init(store: LoopStore, source: LoopSource) {
        self.store = store
        self.source = source
        let options = LoopShareOptions(filename: source.name)
        self.options = options
        _way = State(initialValue: options.first)
    }

    /// The window redraws on every poll of the store; the card only when it is another file.
    static func == (lhs: LoopShareFlow, rhs: LoopShareFlow) -> Bool {
        lhs.store === rhs.store && lhs.source.id == rhs.source.id
    }

    var body: some View {
        ZStack {
            Color.black.opacity(shown ? 0.5 : 0)
                .contentShape(Rectangle())
                .onTapGesture(perform: close)
                .accessibilityHidden(true)
            card
                .scaleEffect(shown ? 1 : 0.96)
                .opacity(shown ? 1 : 0)
        }
        .environment(\.colorScheme, .dark)
        .onAppear {
            withAnimation(.spring(response: 0.4, dampingFraction: 0.86)) { shown = true }
            store.shareTarget(for: source) { result in
                guard case .success(let found) = result else { return }
                target = found
                refreshWarning()
            }
        }
        .onExitCommand(perform: close)
    }

    private var card: some View {
        VStack(alignment: .leading, spacing: 18) {
            header
            if step == .choose { chooseBody } else { sendBody }
            footer
        }
        .padding(20)
        .frame(width: Self.width)
        .background(RoundedRectangle(cornerRadius: Self.radius, style: .continuous).fill(LoopLook.panel))
        .overlay(RoundedRectangle(cornerRadius: Self.radius, style: .continuous).strokeBorder(LoopLook.line, lineWidth: 1))
        .shadow(color: .black.opacity(0.45), radius: 40, y: 18)
        .animation(.spring(response: 0.42, dampingFraction: 0.88), value: step)
    }

    // MARK: Header and footer

    private var header: some View {
        HStack(alignment: .top, spacing: 12) {
            LoopFileIcon(url: nil, fileExtension: source.fileExtension, size: 24)
                .frame(width: 40, height: 40)
                .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(LoopLook.raise))
            VStack(alignment: .leading, spacing: 4) {
                Text("Share \(source.name)")
                    .font(LoopLook.font(16, .semibold)).loopTracking(-0.01, size: 16)
                    .foregroundStyle(LoopLook.ink)
                    .lineLimit(1).truncationMode(.middle)
                Text(step == .choose ? "Choose how it is shared. You can stop a link any time." : way.promise)
                    .font(LoopLook.font(12.5)).foregroundStyle(LoopLook.ink2)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 8)
            LoopShareCloseButton(action: close)
        }
    }

    private var footer: some View {
        VStack(alignment: .leading, spacing: 10) {
            if case .failed(let message) = phase {
                Text(message).font(LoopLook.font(12.5)).foregroundStyle(LoopLook.terracottaSoft)
                    .fixedSize(horizontal: false, vertical: true)
            }
            HStack(spacing: 8) {
                Spacer(minLength: 0)
                if step == .choose {
                    LoopReviewQuietButton(title: "Cancel", action: close)
                    LoopReviewFilledButton(title: "Next", enabled: options.allows(way), action: next)
                        .keyboardShortcut(.defaultAction)
                } else {
                    LoopReviewQuietButton(title: "Back", action: back)
                    LoopReviewFilledButton(title: buttonTitle, enabled: ready && phase != .working,
                                           done: { if case .done = phase { return true } else { return false } }(),
                                           action: send)
                        .keyboardShortcut(.defaultAction)
                }
            }
        }
    }

    // MARK: Choosing a way

    private var chooseBody: some View {
        VStack(alignment: .leading, spacing: 8) {
            LoopShareSectionLabel(text: "Share as")
            VStack(spacing: 2) {
                ForEach(LoopShareWay.allCases) { option in
                    LoopShareWayRow(way: option, reason: options.reason(option), chosen: option == way) { choose(option) }
                }
            }
            keyWarningLine
        }
        .background { arrowKeys }
        .transition(.opacity)
    }

    private func choose(_ next: LoopShareWay) {
        guard options.allows(next), next != way else { return }
        configuration = nil
        way = next
        refreshWarning()
    }

    /// ↑ and ↓ choose the way above or below, passing over ones this file cannot use.
    private var arrowKeys: some View {
        ZStack {
            Button("") { options.step(from: way, by: -1).map(choose) }.keyboardShortcut(.upArrow, modifiers: [])
            Button("") { options.step(from: way, by: 1).map(choose) }.keyboardShortcut(.downArrow, modifiers: [])
        }
        .opacity(0).frame(width: 0, height: 0).accessibilityHidden(true)
    }

    private func next() {
        guard options.allows(way) else { return }
        if way == .whole { configuration = .entireDocument }
        withAnimation(.spring(response: 0.42, dampingFraction: 0.88)) { step = .send }
    }

    private func back() {
        withAnimation(.spring(response: 0.42, dampingFraction: 0.88)) {
            step = .choose
            phase = .idle
        }
    }

    // MARK: Sending

    private var sendBody: some View {
        VStack(alignment: .leading, spacing: 14) {
            settings
            keyWarningLine
            VStack(alignment: .leading, spacing: 8) {
                LoopShareSectionLabel(text: "Send to")
                LoopShareAddressField(recipients: $recipients, draft: $draft, focused: $addressFocused,
                                      submit: { _ = takeAddresses(final: true) },
                                      typed: { _ = takeAddresses(final: false) })
                Text("Adding emails opens a draft in Mail. Anyone with the link can open it.")
                    .font(LoopLook.font(11.5)).foregroundStyle(LoopLook.ink3)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .transition(.opacity)
    }

    /// How long the link works and, for a redacted or marked share, the way into the editor.
    private var settings: some View {
        VStack(spacing: 0) {
            LoopShareSettingRow(icon: .clock, title: "Link works for") { expiryMenu }
            if way != .whole {
                Rectangle().fill(LoopLook.line2).frame(height: 1).padding(.leading, 40)
                LoopShareSettingRow(icon: way.icon, title: way == .redacted ? "Covered parts" : "Markings") {
                    Button(action: edit) {
                        Text(editLabel)
                            .font(LoopLook.font(12.5, .medium))
                            .foregroundStyle(configuration == nil ? LoopLook.sky : LoopLook.ink2)
                    }
                    .buttonStyle(.plain)
                    .disabled(target == nil)
                    .help(way == .redacted ? "Opens the file to cover what they shouldn\u{2019}t see" : "Opens the file to draw on its pages")
                }
            }
        }
        .background(RoundedRectangle(cornerRadius: LoopLook.rowRadius + 2, style: .continuous).fill(LoopLook.raise))
        .overlay(RoundedRectangle(cornerRadius: LoopLook.rowRadius + 2, style: .continuous).strokeBorder(LoopLook.line2, lineWidth: 1))
    }

    private var expiryMenu: some View {
        Menu {
            Picker("Link works for", selection: $expiry) {
                ForEach(Expiry.allCases) { Text($0.label).tag($0) }
            }
            .pickerStyle(.inline)
            .labelsHidden()
        } label: {
            Text(expiry.label).font(LoopLook.font(12.5, .medium)).foregroundStyle(LoopLook.ink)
        }
        .menuStyle(.borderlessButton)
        .fixedSize()
        .help("How long this link stays active")
    }

    private var editLabel: String {
        guard let configuration else { return way == .redacted ? "Choose\u{2026}" : "Draw\u{2026}" }
        guard way == .redacted else { return "Drawn \u{00B7} Change" }
        let count = configuration.redactions.count
        return "\(count == 1 ? "1 part" : "\(count) parts") \u{00B7} Change"
    }

    /// Says which lines look like a key, password or token, unless they are covered.
    @ViewBuilder private var keyWarningLine: some View {
        if let keyWarning {
            HStack(alignment: .firstTextBaseline, spacing: 7) {
                LoopLucideIcon(icon: .triangleAlert, size: 13, color: LoopTheme.warning)
                    .alignmentGuide(.firstTextBaseline) { $0[.bottom] - 2 }
                Text(keyWarning)
                    .font(LoopLook.font(12.5)).foregroundStyle(LoopTheme.warning)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
            }
            .transition(.opacity)
            .accessibilityElement(children: .combine)
        }
    }

    /// A warning only: whole is still offered. A redacted code file is checked
    /// against what was covered, since its sections are its lines one for one.
    private func refreshWarning() {
        keyWarning = Self.warning(lines: target?.keyLines ?? [], way: way, isCode: source.isCode, configuration: configuration)
    }

    private static func warning(lines: [ShareKeyLine], way: LoopShareWay, isCode: Bool,
                                configuration: ShareConfiguration?) -> String? {
        guard !lines.isEmpty else { return nil }
        guard way == .redacted else {
            return ShareKeyWarning.text(lines).map { $0 + (lines.count == 1 ? " Redacted covers it first." : " Redacted covers them first.") }
        }
        guard isCode, let configuration else { return nil }
        let covered = Set(configuration.redactions.compactMap { $0.kind == "BLOCK" ? $0.block : nil })
        let left = ShareKeyWarning.uncovered(lines, coveredSections: covered)
        return ShareKeyWarning.text(left).map { $0 + (left.count == 1 ? " It isn\u{2019}t covered." : " They aren\u{2019}t covered.") }
    }

    /// Turns what was typed into tokens: at a comma or space, or, when final, whatever is left.
    private func takeAddresses(final: Bool) -> Bool {
        let separators = CharacterSet(charactersIn: ", ;\n")
        guard final || draft.rangeOfCharacter(from: separators) != nil else { return false }
        var known = Set(recipients)
        var added: [String] = []
        var leftover = ""
        for part in draft.components(separatedBy: separators) where !part.isEmpty {
            guard LoopShareAddress.valid(part) else { leftover = part; continue }
            let address = part.lowercased()
            if known.insert(address).inserted { added.append(address) }
        }
        if !added.isEmpty { recipients = recipients + added }
        draft = leftover
        return true
    }

    private var ready: Bool {
        if case .done = phase { return false }
        return configuration != nil && target != nil
    }

    private var buttonTitle: String {
        switch phase {
        case .working: return "Making the link\u{2026}"
        case .done(let message): return message
        default: return recipients.isEmpty && !LoopShareAddress.valid(draft) ? "Copy Link" : "Send"
        }
    }

    // MARK: Actions

    /// Opens Lasso's share editor on this way, to cover or draw; what it returns is used to send.
    private func edit() {
        guard let target, let serverURL = store.serverURL else { return }
        let frame = NSApp.keyWindow?.frame ?? NSScreen.main?.visibleFrame ?? .zero
        ShareComposerController.shared.show(
            objectId: target.objectId, versionId: target.versionId, label: target.label, sourcePath: target.path,
            near: NSRect(x: frame.midX, y: frame.midY, width: 1, height: 1), serverURL: serverURL,
            actionTitle: "Use This", projectId: target.projectId, scope: way.scope,
            completion: { chosen in
                configuration = chosen
                refreshWarning()
            })
    }

    private func send() {
        _ = takeAddresses(final: true)
        guard let configuration, let target, let serverURL = store.serverURL else { return }
        phase = .working
        let addresses = recipients
        let chosenExpiry = expiry
        ShareClient.createShare(serverURL: serverURL, projectId: target.projectId, objectId: target.objectId,
                                versionId: target.versionId, expiresAt: chosenExpiry.expiresAtISO(),
                                configuration: configuration) { result in
            DispatchQueue.main.async {
                switch result {
                case .success(let share):
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(share.url.absoluteString, forType: .string)
                    if !addresses.isEmpty { LoopShareAddress.compose(to: addresses, file: source.name, link: share.url, expiryLabel: chosenExpiry.label) }
                    store.reload()
                    phase = .done(addresses.isEmpty ? "Link Copied" : "Opened in Mail \u{00B7} Link Copied")
                    DispatchQueue.main.asyncAfter(deadline: .now() + 1.4) { close() }
                case .failure(let error):
                    phase = .failed(error.localizedDescription)
                }
            }
        }
    }

    private func close() {
        withAnimation(.easeOut(duration: 0.18)) { shown = false }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.18) {
            if store.sharing?.id == source.id { store.sharing = nil }
        }
    }
}

extension LoopShareAddress {
    /// Opens a new Mail message to them with the link in it; the person sends it themselves.
    static func compose(to recipients: [String], file: String, link: URL, expiryLabel: String = "48 hours") {
        let body = "\(file), shared from Lasso:\n\(link.absoluteString)\n\nThe link works for \(expiryLabel)."
        if let service = NSSharingService(named: .composeEmail) {
            service.recipients = recipients
            service.subject = file
            if service.canPerform(withItems: [body]) {
                service.perform(withItems: [body])
                return
            }
        }
        var components = URLComponents()
        components.scheme = "mailto"
        components.path = recipients.joined(separator: ",")
        components.queryItems = [URLQueryItem(name: "subject", value: file), URLQueryItem(name: "body", value: body)]
        if let url = components.url { NSWorkspace.shared.open(url) }
    }
}
