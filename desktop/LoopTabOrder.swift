// The order of Review Changes' tabs, which the person sets by dragging them,
// as in a browser: a dragged tab trades places with a neighbour once it is
// past that neighbour's middle. Saved as a list of tab ids; tabs not in it
// come after the saved ones, as a browser's new tab opens at the end.

import CoreGraphics

enum LoopTabOrder {
    /// The longest saved list kept, so ids of folders and reviews long gone do not pile up.
    static let savedLimit = 200

    /// `ids` in the saved order, those never saved after them in the order they came.
    static func arranged(_ ids: [String], saved: [String]) -> [String] {
        let shown = Set(ids)
        let first = saved.filter { shown.contains($0) }
        let placed = Set(first)
        return first + ids.filter { !placed.contains($0) }
    }

    /// Where `id` sits when dragged `offset` points from its place: it passes each
    /// neighbour whose middle it has crossed, and the offset is then measured from its new place.
    static func dragged(_ id: String, by offset: CGFloat, in order: [String],
                        widths: [String: CGFloat]) -> (order: [String], offset: CGFloat) {
        guard var index = order.firstIndex(of: id) else { return (order, offset) }
        var arranged = order, left = offset
        while index + 1 < arranged.count, left > (widths[arranged[index + 1]] ?? 0) / 2 {
            left -= widths[arranged[index + 1]] ?? 0
            arranged.swapAt(index, index + 1)
            index += 1
        }
        while index > 0, left < -(widths[arranged[index - 1]] ?? 0) / 2 {
            left += widths[arranged[index - 1]] ?? 0
            arranged.swapAt(index, index - 1)
            index -= 1
        }
        return (arranged, left)
    }

    /// How far a tab not being dragged slides aside while another is: the dragged tab's width,
    /// toward where the dragged one came from, once it has been passed; otherwise nothing.
    static func slide(_ id: String, from order: [String], to target: [String], by width: CGFloat) -> CGFloat {
        guard let before = order.firstIndex(of: id), let after = target.firstIndex(of: id) else { return 0 }
        return CGFloat(after - before) * width
    }

    /// How far the dragged tab's slot in `target` lies from the place it started in `order`.
    static func slotOffset(_ id: String, from order: [String], to target: [String], widths: [String: CGFloat]) -> CGFloat {
        func lead(_ list: [String]) -> CGFloat {
            list.prefix { $0 != id }.reduce(0) { $0 + (widths[$1] ?? 0) }
        }
        return lead(target) - lead(order)
    }

    /// How much of the way from its slot toward the pointer a dragged tab leans.
    static let pull: CGFloat = 0.25

    /// Where a dragged tab is drawn: held to its slot as by a magnet, leaning toward the pointer,
    /// so letting go leaves only that small lean to settle.
    static func magnetized(_ travel: CGFloat, slot: CGFloat) -> CGFloat {
        slot + (travel - slot) * pull
    }

    /// The widest and narrowest a tab is drawn; every tab is drawn as wide as the others, as a browser's are.
    static let widest: CGFloat = 220
    static let narrowest: CGFloat = 128

    /// The one width every tab takes: the widest, shared out over `room` when the tabs are crowded.
    static func width(room: CGFloat, tabs: Int) -> CGFloat {
        guard tabs > 0 else { return widest }
        return min(widest, max(narrowest, room / CGFloat(tabs)))
    }

    /// The saved list with one group's tabs in their new order, the other group's left as they were.
    static func saving(_ group: [String], into saved: [String]) -> [String] {
        let moved = Set(group)
        return Array((saved.filter { !moved.contains($0) } + group).suffix(savedLimit))
    }
}
