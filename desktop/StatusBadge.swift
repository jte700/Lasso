// Lasso's menu bar item: the mascot, with a small blue dot at its top right
// while something waits on the person, as The Loop's bell counts them
// (sources that need review, reviews asked for by name, folders with edits
// to approve). The count is read from the server whether or not The Loop is open.

import Cocoa

/// The mascot for the menu bar, and where its dot sits.
enum StatusBadge {
    /// The mascot's side, as `MascotMark.menuBarImage` draws it.
    static let side: CGFloat = 18
    static let dotDiameter: CGFloat = 6.5
    /// The clear ring cut out of the mascot round the dot, so the two read apart.
    private static let gap: CGFloat = 1.5

    /// The mascot as a template image, so the menu bar tints it as it does
    /// its own icons, with room cut for the dot while something waits.
    static func image(waiting: Bool) -> NSImage {
        guard waiting else { return MascotMark.menuBarImage(side: side) }
        let image = NSImage(size: NSSize(width: side, height: side), flipped: true) { rect in
            guard let context = NSGraphicsContext.current?.cgContext else { return false }
            context.addPath(MascotMark.path(in: rect))
            context.setFillColor(NSColor.black.cgColor)
            context.fillPath()
            context.setBlendMode(.clear)
            let centre = dotCentre(in: rect, flipped: true)
            let radius = dotDiameter / 2 + gap
            context.fillEllipse(in: CGRect(x: centre.x - radius, y: centre.y - radius, width: radius * 2, height: radius * 2))
            return true
        }
        image.isTemplate = true
        image.accessibilityDescription = "Lasso"
        return image
    }

    /// The dot's centre in a square the mascot fills: tucked into its top right corner.
    static func dotCentre(in rect: NSRect, flipped: Bool) -> NSPoint {
        let inset = dotDiameter / 2
        return NSPoint(x: rect.maxX - inset, y: flipped ? rect.minY + inset : rect.maxY - inset)
    }
}

/// The blue dot, laid over the whole menu bar button and drawn at the
/// mascot's top right. The dot is a view of its own because a template image
/// is drawn in one colour. Clicks pass through to the button beneath, which
/// keeps its action and highlight.
final class StatusDotView: NSView {
    var showing = false { didSet { if showing != oldValue { needsDisplay = true } } }
    /// Lasso's own blue, the website's sky.
    private static let blue = NSColor(srgbRed: 0x8E / 255, green: 0xC5 / 255, blue: 0xF4 / 255, alpha: 1)

    override func draw(_ dirtyRect: NSRect) {
        guard showing else { return }
        let centre = StatusBadge.dotCentre(in: mascotRect(), flipped: isFlipped)
        let diameter = StatusBadge.dotDiameter
        Self.blue.setFill()
        NSBezierPath(ovalIn: NSRect(x: centre.x - diameter / 2, y: centre.y - diameter / 2,
                                    width: diameter, height: diameter)).fill()
    }

    /// Where the button draws the mascot, in this view's coordinates.
    private func mascotRect() -> NSRect {
        var centre = NSPoint(x: bounds.midX, y: bounds.midY)
        if let button = superview as? NSButton, let cell = button.cell {
            let drawn = cell.imageRect(forBounds: button.bounds)
            if !drawn.isEmpty { centre = convert(NSPoint(x: drawn.midX, y: drawn.midY), from: button) }
        }
        let side = StatusBadge.side
        return NSRect(x: centre.x - side / 2, y: centre.y - side / 2, width: side, height: side)
    }

    override func hitTest(_ point: NSPoint) -> NSView? { nil }
    override func isAccessibilityElement() -> Bool { false }
}

/// Counts what The Loop's bell lists, asking the server each time it is told
/// to. The library is only read again when it changed (its etag), so asking
/// often costs little.
final class StatusNotificationCounter {
    /// Called on the main thread when the count changes.
    var onChange: ((Int) -> Void)?
    private(set) var count = 0

    private var loopTag: String?
    private var reviewItems = 0
    private var reviewWaiting = 0
    private var reading = false
    private let session: URLSession

    init(session: URLSession = .shared) {
        self.session = session
    }

    func refresh(base: URL?) {
        guard let base, !reading else { return }
        reading = true
        let group = DispatchGroup()
        var items: Int?
        var tag: String?
        var waiting: Int?

        // The summary's counts, not the whole library: the bell lists every
        // source to review, though The Loop is sent only the first of them.
        var loop = URLRequest(url: base.appendingPathComponent("api/loop/summary"))
        loop.cachePolicy = .reloadIgnoringLocalCacheData
        loop.timeoutInterval = 10
        if let loopTag { loop.setValue(loopTag, forHTTPHeaderField: "If-None-Match") }
        group.enter()
        // The server answers only Lasso's own requests, which carry its token.
        LocalAPIAuth.dataTask(with: loop, in: session) { data, response, _ in
            defer { group.leave() }
            let http = response as? HTTPURLResponse
            if http?.statusCode == 200, let data,
               let body = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                items = Self.toReview(body)
                tag = http?.value(forHTTPHeaderField: "Etag")
            } else if http?.statusCode == 404 {
                items = 0
            }
        }.resume()

        var reviews = URLRequest(url: base.appendingPathComponent("api/reviews"))
        reviews.cachePolicy = .reloadIgnoringLocalCacheData
        reviews.timeoutInterval = 10
        group.enter()
        LocalAPIAuth.dataTask(with: reviews, in: session) { data, response, _ in
            defer { group.leave() }
            guard (response as? HTTPURLResponse)?.statusCode == 200, let data,
                  let body = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return }
            waiting = Self.waiting(body)
        }.resume()

        group.notify(queue: .main) { [weak self] in
            guard let self else { return }
            reading = false
            if let items { reviewItems = items; loopTag = tag }
            if let waiting { reviewWaiting = waiting }
            let total = reviewItems + reviewWaiting
            if total != count {
                count = total
                onChange?(total)
            }
        }
    }

    /// Sources that need review, from The Loop's summary: all of them, not
    /// only those the window is sent.
    static func toReview(_ body: [String: Any]) -> Int {
        let counts = body["counts"] as? [String: Any] ?? [:]
        return (counts["reviewTotal"] as? Int) ?? (counts["review"] as? Int) ?? 0
    }

    /// Open reviews asked for by name, and folders with edited files waiting
    /// to be approved: what the bell lists after the sources to review. A
    /// snoozed review waits out of sight, so it is not counted.
    static func waiting(_ body: [String: Any]) -> Int {
        let requests = (body["requests"] as? [[String: Any]] ?? []).filter { $0["state"] as? String == "open" && $0["snooze"] == nil }
        let folders = (body["folders"] as? [[String: Any]] ?? []).filter {
            $0["state"] as? String == "open" && (($0["files"] as? Int) ?? 0) > 0 && $0["snooze"] == nil
        }
        return requests.count + folders.count
    }
}
