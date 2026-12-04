// Each AI writer's own logo, as its Mac app draws it in the menu bar: the
// OpenAI blossom from the ChatGPT app, Claude's spark from the Claude app.
// GitHub Copilot has no Mac app of its own, so its logo is drawn from GitHub's
// Copilot icon in Primer Octicons (MIT licence, GitHub Inc.).
// The others are read from the apps on this Mac, never fetched or bundled, and
// drawn as templates in the colour around them (Claude's spark in its own
// orange). A writer whose app is not here, only its command line tool, gets
// a plain symbol instead. A symbol name of the form "ai:<writer>" stands for
// a writer's logo wherever Lasso draws a symbol (LassoSymbol).

import AppKit
import SwiftUI

enum WriterLogo {
    static let prefix = "ai:"

    /// Where each writer's menu bar glyph is: the apps that carry it, the current one first, and its name there.
    static let glyphs: [String: (apps: [String], resource: String)] = [
        "chatgpt": (["com.openai.codex", "com.openai.chat"], "chatgptTemplate"),
        "claude": (["com.anthropic.claudefordesktop"], "TrayIconTemplate"),
    ]
    /// The SF Symbol drawn when a writer's app is not on this Mac.
    static let fallbacks: [String: String] = ["chatgpt": "sparkles", "claude": "asterisk"]
    /// How much of its picture each glyph fills, so the logos sit at one size.
    static let scales: [String: CGFloat] = ["chatgpt": 1, "claude": 1.15]

    /// The symbol name that stands for a writer's logo.
    static func symbolName(for writer: String) -> String { prefix + writer }

    /// The writer an "ai:" symbol name stands for.
    static func writer(inSymbol name: String) -> String? {
        guard name.hasPrefix(prefix) else { return nil }
        return String(name.dropFirst(prefix.count))
    }

    private static var found: [String: NSImage?] = [:]

    /// The writer's glyph from its app, every resolution of it, or nil when the app is not on this Mac.
    static func glyph(for writer: String) -> NSImage? {
        if let known = found[writer] { return known }
        let image = glyphs[writer].flatMap { glyph in
            glyph.apps.lazy.compactMap { NSWorkspace.shared.urlForApplication(withBundleIdentifier: $0) }
                .compactMap { Bundle(url: $0)?.image(forResource: glyph.resource) }.first
        }
        image?.isTemplate = true
        found[writer] = image
        return image
    }

    /// The colour a writer's logo is drawn in, when it is not the colour around it.
    static func tint(for writer: String) -> Color? {
        writer == "claude" ? Color(nsColor: AIAgentStyle.known["claude"] ?? AIAgentStyle.other) : nil
    }
}

/// A writer's logo, `size` points square.
struct WriterLogoView: View {
    let writer: String
    let size: CGFloat
    var weight: Font.Weight = .regular

    var body: some View {
        logo.modifier(WriterTint(color: WriterLogo.tint(for: writer)))
    }

    @ViewBuilder private var logo: some View {
        if writer == "copilot" {
            CopilotMark().fill(.foreground)
                .frame(width: size, height: size)
                .accessibilityHidden(true)
        } else if let glyph = WriterLogo.glyph(for: writer) {
            let side = size * (WriterLogo.scales[writer] ?? 1)
            Image(nsImage: glyph).renderingMode(.template).resizable().interpolation(.high).aspectRatio(contentMode: .fit)
                .frame(width: side, height: side)
                .accessibilityHidden(true)
        } else {
            Image(systemName: WriterLogo.fallbacks[writer] ?? "sparkles").font(.system(size: size * 0.85, weight: weight))
        }
    }
}

/// Claude's orange; other logos in solid white on dark and black on light, as
/// the words beside them are drawn on glass (the label colour, a little
/// see-through, reads as grey there).
private struct WriterTint: ViewModifier {
    let color: Color?
    @Environment(\.colorScheme) private var scheme

    func body(content: Content) -> some View {
        content.foregroundStyle(color ?? (scheme == .dark ? Color.white : Color.black))
    }
}

/// GitHub Copilot's head and goggles: Primer Octicons' `copilot` icon on its
/// 24 by 24 grid (MIT licence, GitHub Inc.), filled in the colour around it.
struct CopilotMark: Shape {
    static let paths = [
        "M23.922 16.992c-.861 1.495-5.859 5.023-11.922 5.023-6.063 0-11.061-3.528-11.922-5.023A.641.641 0 0 1 0 16.736v-2.869a.841.841 0 0 1 .053-.22c.372-.935 1.347-2.292 2.605-2.656.167-.429.414-1.055.644-1.517a10.195 10.195 0 0 1-.052-1.086c0-1.331.282-2.499 1.132-3.368.397-.406.89-.717 1.474-.952 1.399-1.136 3.392-2.093 6.122-2.093 2.731 0 4.767.957 6.166 2.093.584.235 1.077.546 1.474.952.85.869 1.132 2.037 1.132 3.368 0 .368-.014.733-.052 1.086.23.462.477 1.088.644 1.517 1.258.364 2.233 1.721 2.605 2.656a.832.832 0 0 1 .053.22v2.869a.641.641 0 0 1-.078.256ZM12.172 11h-.344a4.323 4.323 0 0 1-.355.508C10.703 12.455 9.555 13 7.965 13c-1.725 0-2.989-.359-3.782-1.259a2.005 2.005 0 0 1-.085-.104L4 11.741v6.585c1.435.779 4.514 2.179 8 2.179 3.486 0 6.565-1.4 8-2.179v-6.585l-.098-.104s-.033.045-.085.104c-.793.9-2.057 1.259-3.782 1.259-1.59 0-2.738-.545-3.508-1.492a4.323 4.323 0 0 1-.355-.508h-.016.016Zm.641-2.935c.136 1.057.403 1.913.878 2.497.442.544 1.134.938 2.344.938 1.573 0 2.292-.337 2.657-.751.384-.435.558-1.15.558-2.361 0-1.14-.243-1.847-.705-2.319-.477-.488-1.319-.862-2.824-1.025-1.487-.161-2.192.138-2.533.529-.269.307-.437.808-.438 1.578v.021c0 .265.021.562.063.893Zm-1.626 0c.042-.331.063-.628.063-.894v-.02c-.001-.77-.169-1.271-.438-1.578-.341-.391-1.046-.69-2.533-.529-1.505.163-2.347.537-2.824 1.025-.462.472-.705 1.179-.705 2.319 0 1.211.175 1.926.558 2.361.365.414 1.084.751 2.657.751 1.21 0 1.902-.394 2.344-.938.475-.584.742-1.44.878-2.497Z",
        "M14.5 14.25a1 1 0 0 1 1 1v2a1 1 0 0 1-2 0v-2a1 1 0 0 1 1-1Zm-5 0a1 1 0 0 1 1 1v2a1 1 0 0 1-2 0v-2a1 1 0 0 1 1-1Z",
    ]

    func path(in rect: CGRect) -> Path {
        LoopSVGShape(paths: Self.paths).path(in: rect)
    }
}
