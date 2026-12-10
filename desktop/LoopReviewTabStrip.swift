// The top of Review Changes, drawn as a browser's tab strip: each folder's
// edits and each review asked for by name is a tab, in two groups, Edits and
// Requests. A group's coloured label folds its tabs away, as a browser's tab
// group does (kept in UserDefaults), leaving only the chosen tab. The chosen
// tab is joined to the card below it; + after the last tab starts New Review.
// Every tab is as wide as the others, as a browser's are, shared out when they
// are crowded. Tabs are dragged into an order of the person's own within their
// group: the dragged tab is held to the slot it would land in, leaning toward
// the pointer, the neighbours slide aside, and letting go snaps it in
// (`LoopTabOrder`, kept in UserDefaults).

import SwiftUI

struct LoopReviewTabStrip: View {
    @ObservedObject var store: LoopStore
    @ObservedObject var model: LoopReviewModel
    let folders: [LoopReviewFolder]
    let requests: [LoopReviewRequest]
    @AppStorage("LoopReviewEditsFolded") private var editsFolded = false
    @AppStorage("LoopReviewRequestsFolded") private var requestsFolded = false
    @AppStorage("LoopReviewTabOrder") private var savedOrder = ""
    @State private var hovered: String?
    @State private var widths: [String: CGFloat] = [:]
    @State private var drag: TabDrag?
    @State private var stripWidth: CGFloat = 0
    /// The tab just let go of: the click its release ends in is not a choice, so the open tab stays open.
    @State private var dropped: String?
    /// How long after a drop its click is still the drop's, should the click arrive after the drag ends.
    private static let dropClick: TimeInterval = 0.25
    /// How long a let-go tab takes to settle its lean into its slot before the new order is laid out.
    private static let settle: TimeInterval = 0.16
    /// What the strip keeps beside its tabs: the group labels, + and its insets.
    private static let besideTabs: CGFloat = 300
    /// Width changes this small are a scroll bar coming and going as the review below changes length,
    /// not the window being resized, and leave the tabs as wide as they were.
    private static let scrollBarRoom: CGFloat = 20

    /// A tab being dragged: its group's order when the drag began, which stays laid out until it ends,
    /// the order it would leave, and how far the pointer has moved it.
    private struct TabDrag {
        let id: String
        let order: [String]
        var target: [String]
        var travel: CGFloat = 0
        /// Let go of, settling into its slot.
        var released = false
    }

    /// What the dragged tab's motion follows: it moves at once with the pointer, and glides only
    /// when its slot changes or it is let go; a tab it passes glides as it slides aside.
    private struct Glide: Equatable {
        let slot: CGFloat
        let released: Bool
    }

    /// The strip's height; a tab stands `tabHeight` tall at its foot.
    static let height: CGFloat = 40
    static let tabHeight: CGFloat = 36
    private static let fold = Animation.spring(response: 0.38, dampingFraction: 0.86)
    /// Critically damped, so nothing overshoots its place and swings back.
    private static let slide = Animation.spring(response: 0.2, dampingFraction: 1)

    /// The tabs sit as they are while they fit and scroll once they do not; + stays after them either way.
    var body: some View {
        HStack(alignment: .bottom, spacing: 0) {
            ViewThatFits(in: .horizontal) {
                tabs
                ScrollView(.horizontal, showsIndicators: false) { tabs }
                    .mask(HStack(spacing: 0) {
                        Color.black
                        LinearGradient(colors: [.black, .clear], startPoint: .leading, endPoint: .trailing).frame(width: 28)
                    })
            }
            newReview
            Spacer(minLength: 0)
        }
        .padding(.leading, 16).padding(.trailing, 8)
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width in
            if abs(width - stripWidth) > Self.scrollBarRoom { stripWidth = width }
        }
        .frame(height: Self.height, alignment: .bottom)
    }

    private var tabs: some View {
        HStack(alignment: .bottom, spacing: 0) {
            if !folders.isEmpty { group(.edits) }
            if !requests.isEmpty { group(.requests) }
        }
        .frame(height: Self.height, alignment: .bottom)
    }

    // MARK: Groups

    enum TabGroup: String {
        case edits = "Edits", requests = "Requests"

        var color: Color { self == .edits ? LoopLook.sageSoft : LoopLook.skySoft }
        var help: String {
            self == .edits ? "Files edited in your folders since they were last approved" : "Reviews someone asked for by name"
        }
    }

    private func folded(_ group: TabGroup) -> Binding<Bool> {
        group == .edits ? $editsFolded : $requestsFolded
    }

    /// The group's tabs in the person's order; while one is dragged, in the order it began from.
    private func items(_ group: TabGroup) -> [Item] {
        let all = group == .edits ? folders.map(Item.folder) : requests.map(Item.request)
        let byID = Dictionary(all.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let ids = all.map(\.id)
        let order = drag.flatMap { ids.contains($0.id) ? $0.order : nil }
            ?? LoopTabOrder.arranged(ids, saved: savedIDs)
        return order.compactMap { byID[$0] }
    }

    private var savedIDs: [String] { savedOrder.split(separator: "\n").map(String.init) }

    /// The tabs a group shows: all of them, or only the chosen one while it is folded.
    private func shown(_ group: TabGroup) -> [Item] {
        let all = items(group)
        return folded(group).wrappedValue ? all.filter { chosen($0) } : all
    }

    /// The one width every tab is drawn at.
    private var tabWidth: CGFloat {
        let count = (folders.isEmpty ? 0 : shown(.edits).count) + (requests.isEmpty ? 0 : shown(.requests).count)
        return LoopTabOrder.width(room: stripWidth - Self.besideTabs, tabs: count)
    }

    @ViewBuilder private func group(_ group: TabGroup) -> some View {
        let isFolded = folded(group).wrappedValue
        let all = items(group)
        let shown = shown(group)
        groupLabel(group, count: all.count, isFolded: isFolded)
        ForEach(Array(shown.enumerated()), id: \.element.id) { index, item in
            tab(item, group: group, after: index == 0 ? nil : shown[index - 1], movable: !isFolded && shown.count > 1)
                .transition(.opacity.combined(with: .scale(scale: 0.85, anchor: .leading)))
        }
    }

    /// The group's coloured label, as a browser's tab group: a click folds its tabs away or brings them back.
    private func groupLabel(_ group: TabGroup, count: Int, isFolded: Bool) -> some View {
        Button { withAnimation(Self.fold) { folded(group).wrappedValue.toggle() } } label: {
            HStack(spacing: 5) {
                Text(group.rawValue).font(LoopLook.font(12.5, .semibold))
                if isFolded {
                    Text("\(count)").font(LoopLook.font(11.5, .semibold)).monospacedDigit()
                        .padding(.horizontal, 5).frame(height: 16)
                        .background(Capsule().fill(LoopLook.onInk.opacity(0.14)))
                }
                Image(systemName: "chevron.down").font(.system(size: 8.5, weight: .bold))
                    .rotationEffect(.degrees(isFolded ? -90 : 0))
            }
            .foregroundStyle(LoopLook.onInk)
            .padding(.horizontal, 9).frame(height: 22)
            .background(RoundedRectangle(cornerRadius: 7, style: .continuous).fill(group.color))
            .contentShape(Rectangle())
        }
        .buttonStyle(LoopDipButtonStyle())
        .frame(height: Self.tabHeight)
        .padding(.leading, group == .edits ? 0 : 10).padding(.trailing, 4)
        .help(isFolded ? "Show the \(count) \(group.rawValue.lowercased()) tabs" : "\(group.help). Click to fold them away.")
    }

    // MARK: Tabs

    enum Item: Identifiable {
        case folder(LoopReviewFolder)
        case request(LoopReviewRequest)

        var id: String {
            switch self {
            case .folder(let folder): return "folder:\(folder.id)"
            case .request(let asked): return "request:\(asked.id)"
            }
        }
    }

    private func chosen(_ item: Item) -> Bool {
        switch item {
        case .folder(let folder): return folder.id == model.chosenFolder && model.chosenRequest == nil
        case .request(let asked): return asked.id == model.chosenRequest
        }
    }

    /// A tab between two others shows a thin divider before it, unless either is chosen or under the pointer,
    /// or its group's tabs are being moved about.
    private func divided(_ item: Item, after previous: Item?) -> Bool {
        guard let previous, drag.map({ !$0.order.contains(item.id) }) ?? true else { return false }
        return ![item, previous].contains { chosen($0) || hovered == $0.id }
    }

    private func tab(_ item: Item, group: TabGroup, after previous: Item?, movable: Bool) -> some View {
        let isChosen = chosen(item)
        let dragged = drag?.id == item.id
        let slide = drag.map { LoopTabOrder.slide(item.id, from: $0.order, to: $0.target, by: widths[$0.id] ?? 0) } ?? 0
        let slot = drag.map { LoopTabOrder.slotOffset($0.id, from: $0.order, to: $0.target, widths: widths) } ?? 0
        let shift = dragged ? drag.map { $0.released ? slot : LoopTabOrder.magnetized($0.travel, slot: slot) } ?? 0 : slide
        let glide = dragged ? Glide(slot: slot, released: drag?.released ?? false) : Glide(slot: slide, released: false)
        return Button {
            guard drag == nil, dropped != item.id else { return }
            open(item)
        } label: {
            tabLabel(item, chosen: isChosen)
                .padding(.horizontal, LoopBrowserTabShape.flare + 10)
                .frame(width: tabWidth, height: Self.tabHeight, alignment: .leading)
                .background { tabBackground(chosen: isChosen, hovering: hovered == item.id, lifted: dragged) }
                .overlay(alignment: .leading) {
                    LoopLook.line.frame(width: 1, height: 18).opacity(divided(item, after: previous) ? 1 : 0)
                }
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width in
            widths = widths.merging([item.id: width]) { $1 }
        }
        // The dragged tab is held to its slot and leans with the pointer at once; it glides only to a new slot
        // or, let go, into its slot. The tabs it passes slide aside by its width.
        .offset(x: shift)
        .animation(Self.slide, value: glide)
        .zIndex(dragged ? 1 : 0)
        .simultaneousGesture(reorder(item, in: group), including: movable ? .all : .none)
        .onHover { inside in
            if inside { hovered = item.id } else if hovered == item.id { hovered = nil }
        }
        .help(help(item))
    }

    /// Dragging a tab along the strip, as in a browser: its neighbours slide aside as it passes their middles,
    /// and on letting go the tab settles the little it leans into its slot, then the new order is laid out
    /// where everything already stands, with nothing left to move.
    private func reorder(_ item: Item, in group: TabGroup) -> some Gesture {
        // Measured in the window: the tab moves under the pointer, so its own coordinates would shift as it is dragged.
        DragGesture(minimumDistance: 6, coordinateSpace: .global)
            .onChanged { value in
                if let settling = drag, settling.released { lay(settling) }
                if drag == nil { dropped = item.id }
                let start = drag?.order ?? items(group).map(\.id)
                let travel = value.translation.width
                let target = LoopTabOrder.dragged(item.id, by: travel, in: start, widths: widths).order
                drag = TabDrag(id: item.id, order: start, target: target, travel: travel)
            }
            .onEnded { _ in
                guard var finished = drag, !finished.released else { return }
                finished.released = true
                drag = finished
                DispatchQueue.main.asyncAfter(deadline: .now() + Self.settle) { lay(finished) }
                DispatchQueue.main.asyncAfter(deadline: .now() + Self.dropClick) {
                    if dropped == finished.id { dropped = nil }
                }
            }
    }

    /// Saves a let-go tab's new order and lays the tabs out in it without motion: each already stands
    /// where the new order puts it, so animating the change could only make one jump.
    private func lay(_ finished: TabDrag) {
        guard drag?.id == finished.id, drag?.released == true else { return }
        var still = Transaction()
        still.disablesAnimations = true
        withTransaction(still) {
            savedOrder = LoopTabOrder.saving(finished.target, into: savedIDs).joined(separator: "\n")
            drag = nil
        }
    }

    /// The chosen tab in the card's colour; a dragged one in a tab's shape of its own, so it reads as lifted over
    /// the rest. Every layer stays and only fades, so nothing is left behind to fly off when a dragged tab settles.
    private func tabBackground(chosen: Bool, hovering: Bool, lifted: Bool) -> some View {
        ZStack {
            RoundedRectangle(cornerRadius: 8, style: .continuous).fill(LoopLook.raise.opacity(0.8))
                .padding(.horizontal, LoopBrowserTabShape.flare - 2).padding(.top, 3).padding(.bottom, 5)
                .opacity(hovering && !chosen && !lifted ? 1 : 0)
            LoopBrowserTabShape(closed: true).fill(chosen ? LoopLook.panel : LoopLook.raise)
                .overlay(LoopBrowserTabShape(closed: false).stroke(LoopLook.line, lineWidth: 1))
                .opacity(chosen || lifted ? 1 : 0)
        }
    }

    @ViewBuilder private func tabLabel(_ item: Item, chosen: Bool) -> some View {
        switch item {
        case .folder(let folder):
            HStack(spacing: 8) {
                Circle().fill(store.directory(folder.id)?.color ?? LoopLook.ink3).frame(width: 7, height: 7)
                title(folder.name, chosen: chosen)
                if folder.state == "open" && folder.files > 0 { count(folder.files) }
            }
        case .request(let asked):
            HStack(spacing: 8) {
                Image(systemName: asked.state == "approved" ? "checkmark.circle" : "person.2")
                    .font(.system(size: 11, weight: .medium)).foregroundStyle(LoopLook.sky)
                title(asked.title, chosen: chosen)
                count(asked.files)
                if asked.state == "open" { LoopPriorityBadge(priority: LoopReviewPriority(asked.priority), size: 15) }
            }
        }
    }

    /// A tab's title, cut short where the tab ends as a browser's is; the whole name is in its help.
    private func title(_ words: String, chosen: Bool) -> some View {
        Text(words).truncationMode(.tail)
            .font(LoopLook.font(13.5, chosen ? .medium : .regular))
            .foregroundStyle(chosen ? LoopLook.ink : LoopLook.ink2).lineLimit(1)
    }

    private func count(_ files: Int) -> some View {
        Text("\(files)").font(LoopLook.font(12, .medium)).foregroundStyle(LoopLook.ink3).monospacedDigit().fixedSize()
    }

    private func help(_ item: Item) -> String {
        switch item {
        case .folder(let folder): return "Files edited in \(folder.name) since it was last approved"
        case .request(let asked): return "\(asked.title): \(LoopReviewWords.requestHelp(asked))"
        }
    }

    private func open(_ item: Item) {
        switch item {
        case .folder(let folder): model.choose(folder: folder.id)
        case .request(let asked): model.choose(request: asked.id)
        }
    }

    /// The browser's new tab button: here it asks for a review.
    private var newReview: some View {
        LoopHover { hovering in
            Button { model.startReview(folder: model.chosenFolder) } label: {
                Image(systemName: "plus").font(.system(size: 13, weight: .medium))
                    .foregroundStyle(hovering ? LoopLook.ink : LoopLook.ink2)
                    .frame(width: 28, height: 28)
                    .background(Circle().fill(hovering ? LoopLook.lift : LoopLook.raise))
                    .contentShape(Circle())
            }
            .buttonStyle(LoopDipButtonStyle())
            .accessibilityLabel("New Review")
            .help("New Review: choose reviewers and the files to look at")
        }
        .frame(height: Self.tabHeight)
        .padding(.leading, 6)
    }
}

/// A browser tab's outline: rounded top corners, and at its foot the sides
/// curve outward into the line below. Open, it leaves the foot out, for a stroke.
struct LoopBrowserTabShape: Shape {
    var closed: Bool
    /// How far each foot curves out past the tab's side.
    static let flare: CGFloat = 8
    private static let corner: CGFloat = 9

    func path(in rect: CGRect) -> Path {
        let r = Self.flare, c = Self.corner
        let left = rect.minX + r, right = rect.maxX - r
        let top = rect.minY, foot = rect.maxY
        var path = Path()
        path.move(to: CGPoint(x: rect.minX, y: foot))
        path.addQuadCurve(to: CGPoint(x: left, y: foot - r), control: CGPoint(x: left, y: foot))
        path.addLine(to: CGPoint(x: left, y: top + c))
        path.addQuadCurve(to: CGPoint(x: left + c, y: top), control: CGPoint(x: left, y: top))
        path.addLine(to: CGPoint(x: right - c, y: top))
        path.addQuadCurve(to: CGPoint(x: right, y: top + c), control: CGPoint(x: right, y: top))
        path.addLine(to: CGPoint(x: right, y: foot - r))
        path.addQuadCurve(to: CGPoint(x: rect.maxX, y: foot), control: CGPoint(x: right, y: foot))
        if closed { path.closeSubpath() }
        return path
    }
}
