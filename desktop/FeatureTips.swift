// The tips that teach Lasso's features, each the first time it would help:
// Tab once suggestions are on, the backslash and the AI switcher once the
// person is writing, ⌥Tab once a directory is switched from the menu, and ⇧⌘L
// once The Loop is opened from it. This file holds what they say, the moments
// their animations are driven by, which have been seen, and where a card may
// sit. The card is FeatureTipCard.swift, its fur FeatureTipFur.swift, its
// demos FeatureTipDemos.swift, and when it shows FeatureTipController.swift.

import Foundation
import CoreGraphics

enum FeatureTip: String, CaseIterable {
    case typing, writer, folders, loop

    var pages: [FeatureTipPage] {
        switch self {
        case .typing: return [.typing]
        case .writer: return [.prompt, .switchWriter]
        case .folders: return [.folders]
        case .loop: return [.loop]
        }
    }
}

/// A key the fur spells, from a moment in the page's loop.
struct FeatureTipWord: Equatable {
    let at: Double
    let text: String
}

/// One page of a tip: its words, and its animation's moments. The fur and the
/// demo under it run on the same clock, so the key is pressed in both at once.
enum FeatureTipPage: String, CaseIterable {
    case typing, prompt, switchWriter, folders, loop

    var title: String {
        switch self {
        case .typing: return "Start typing, then press Tab"
        case .prompt: return "Write with AI, right where you type"
        case .switchWriter: return "Choose your AI with \u{2325} Tab"
        case .folders: return "There\u{2019}s a faster way"
        case .loop: return "Open \(Self.loopName) from anywhere"
        }
    }

    private static let loopName = "The Loop"

    var body: String {
        switch self {
        case .typing:
            return "Write in any app. When your files hold the next words, Lasso shows them at your cursor, and Tab puts them in."
        case .prompt:
            return "Start a sentence with \\ and say what you want. Tab hands it to your AI, which answers from your files and links each source."
        case .switchWriter:
            return "Press \u{2325} Tab, then Tab again for the AI writers. Pick one with the arrows and press Return. Switch any time."
        case .folders:
            return "\u{2325} Tab picks the folder suggestions come from while you type. The arrows choose one, and Return keeps it."
        case .loop:
            return "\u{21E7}\u{2318}L brings up everything Lasso has read and what changed, without going to the menu bar."
        }
    }

    /// Seconds before the animation starts again.
    var loop: Double {
        switch self {
        case .typing: return 7.2
        case .prompt: return 9.4
        case .switchWriter: return 8.4
        case .folders: return 7.4
        case .loop: return 5.2
        }
    }

    /// The moment shown when Reduce Motion is on.
    var still: Double {
        switch self {
        case .typing: return 3.4
        case .prompt: return 3.0
        case .switchWriter: return 5.6
        case .folders: return 4.3
        case .loop: return 3.2
        }
    }

    /// What the fur spells: the key to press next. The last word of a loop is its first again.
    var words: [FeatureTipWord] {
        switch self {
        case .typing: return [.init(at: 0, text: "Tab")]
        case .prompt: return [.init(at: 0, text: "\\"), .init(at: 2.5, text: "Tab"), .init(at: 8.6, text: "\\")]
        case .switchWriter:
            return [.init(at: 0, text: "\u{2325} Tab"), .init(at: 1.5, text: "Tab"), .init(at: 3.0, text: "\u{2192}"),
                    .init(at: 5.9, text: "Return"), .init(at: 7.7, text: "\u{2325} Tab")]
        case .folders:
            return [.init(at: 0, text: "\u{2325} Tab"), .init(at: 1.6, text: "\u{2192}"), .init(at: 4.6, text: "Return"),
                    .init(at: 6.7, text: "\u{2325} Tab")]
        case .loop: return [.init(at: 0, text: "\u{21E7}\u{2318}L")]
        }
    }

    /// The moments a key goes down.
    var presses: [Double] {
        switch self {
        case .typing: return [4.4]
        case .prompt: return [3.7]
        case .switchWriter: return [0.9, 2.3, 3.8, 5.0, 6.7]
        case .folders: return [0.9, 2.4, 3.7, 5.4]
        case .loop: return [1.5]
        }
    }

    /// Said once, before the loop's own words: the first card Lasso ever shows greets the person.
    var greeting: FeatureTipGreeting? {
        self == .typing ? FeatureTipGreeting(text: "Welcome", until: 2.2) : nil
    }

    /// The word the fur shows, and the one it grew out of with how far it has
    /// grown, `elapsed` seconds after the page opened.
    func fur(at elapsed: Double, growth: Double = 0.55) -> FeatureTipFurState {
        if let greeting, elapsed < greeting.until + growth {
            let grown = elapsed < greeting.until ? 1 : (elapsed - greeting.until) / growth
            return FeatureTipFurState(previous: greeting.text, word: elapsed < greeting.until ? greeting.text : words[0].text,
                                      grown: grown)
        }
        let time = elapsed.truncatingRemainder(dividingBy: loop)
        let index = words.lastIndex { $0.at <= time } ?? 0
        guard index > 0 else { return FeatureTipFurState(previous: words[0].text, word: words[0].text, grown: 1) }
        return FeatureTipFurState(previous: words[index - 1].text, word: words[index].text,
                                  grown: min(1, (time - words[index].at) / growth))
    }

    /// How many keys have gone down since the page opened, so a frame that
    /// comes late still feels each one.
    func pressCount(at elapsed: Double) -> Int {
        let loops = Int(elapsed / loop)
        let time = elapsed - Double(loops) * loop
        return loops * presses.count + presses.filter { $0 <= time }.count
    }
}

struct FeatureTipGreeting: Equatable {
    let text: String
    let until: Double
}

struct FeatureTipFurState: Equatable {
    let previous: String
    let word: String
    /// 0 while the previous word still stands, 1 once the new one has grown in.
    let grown: Double
}

/// Which tips have been shown, or made needless by the person using the feature already.
struct FeatureTipLedger {
    static let defaultsKey = "LassoFeatureTipsSeen"
    /// Between one tip closing and one the person did nothing to ask for.
    static let quiet: TimeInterval = 20

    private let defaults: UserDefaults
    /// When the last card closed.
    var closedAt: Date?

    init(defaults: UserDefaults = .standard) { self.defaults = defaults }

    private var seen: Set<String> { Set(defaults.stringArray(forKey: Self.defaultsKey) ?? []) }

    func hasSeen(_ tip: FeatureTip) -> Bool { seen.contains(tip.rawValue) }

    func markSeen(_ tip: FeatureTip) {
        guard !hasSeen(tip) else { return }
        defaults.set(seen.union([tip.rawValue]).sorted(), forKey: Self.defaultsKey)
    }

    /// Nothing has been noted yet: the first launch with tips, on a new Mac or after an update.
    var isFresh: Bool { defaults.object(forKey: Self.defaultsKey) == nil }

    /// Notes what the person was doing before there were tips, so none teaches it to them.
    func begin(knowing known: [FeatureTip]) {
        guard isFresh else { return }
        defaults.set(known.map(\.rawValue).sorted(), forKey: Self.defaultsKey)
    }

    /// Every tip is offered again, each at its own moment, whatever the person already uses.
    mutating func reset() {
        defaults.set([String](), forKey: Self.defaultsKey)
        closedAt = nil
    }

    /// Whether a tip may show now. The one about AI waits for the one about
    /// Tab, and for a little quiet after any other; the rest answer something
    /// the person just did, so they come at once.
    func offers(_ tip: FeatureTip, at now: Date = Date()) -> Bool {
        guard !hasSeen(tip) else { return false }
        guard tip == .writer else { return true }
        return hasSeen(.typing) && closedAt.map { now.timeIntervalSince($0) >= Self.quiet } ?? true
    }
}

/// Where a card sits, in AppKit coordinates.
enum FeatureTipPlacement {
    static let gap: CGFloat = 14

    /// Near the words being typed without covering their line, or the
    /// suggestion card, which may open at any key (`card`): under the line when
    /// the card is above it, else beside the card, else in the top corner.
    static func beside(caret: CGRect, card: CGRect, size: CGSize, visible: CGRect) -> CGRect {
        let line = caret.insetBy(dx: -2, dy: -gap + 1)
        let x = min(max(visible.minX + gap, caret.midX - size.width / 2), visible.maxX - size.width - gap)
        let level = min(max(visible.minY + gap, caret.midY - size.height / 2), visible.maxY - size.height - gap)
        let right = max(card.maxX, caret.maxX) + gap, left = min(card.minX, caret.minX) - gap - size.width
        let choices = [CGPoint(x: x, y: caret.minY - gap - size.height), CGPoint(x: x, y: caret.maxY + gap),
                       CGPoint(x: right, y: level), CGPoint(x: left, y: level)]
        for origin in choices {
            let frame = CGRect(origin: origin, size: size)
            if visible.contains(frame), !frame.intersects(card), !frame.intersects(line) { return frame }
        }
        return corner(size: size, visible: visible)
    }

    /// Under Lasso's icon in the menu bar, its right edge kept on the screen.
    static func under(icon: CGRect, size: CGSize, visible: CGRect) -> CGRect {
        let x = min(max(visible.minX + gap, icon.midX - size.width / 2), visible.maxX - size.width - gap)
        let top = min(icon.minY, visible.maxY) - 8
        return CGRect(x: x, y: max(visible.minY, top - size.height), width: size.width, height: size.height)
    }

    /// Beside Lasso's open menu, level with its top, on the side with room.
    static func beside(menu: CGRect, size: CGSize, visible: CGRect) -> CGRect {
        let left = menu.minX - gap - size.width
        let x = left >= visible.minX ? left : min(menu.maxX + gap, visible.maxX - size.width)
        let y = min(max(visible.minY + gap, menu.maxY - size.height), visible.maxY - size.height)
        return CGRect(x: x, y: y, width: size.width, height: size.height)
    }

    static func corner(size: CGSize, visible: CGRect) -> CGRect {
        CGRect(x: visible.maxX - size.width - gap, y: visible.maxY - size.height - gap, width: size.width, height: size.height)
    }
}
