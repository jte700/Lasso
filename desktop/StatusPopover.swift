import Cocoa

private final class StatusContentView: NSView {
    override var isFlipped: Bool { true }
}

/// A popover row that behaves like a menu item: a fixed checkmark column so
/// titles align, a hover highlight, and a trailing shortcut or disclosure chevron.
private final class StatusCommandButton: NSButton {
    var onInvoke: (() -> Void)?
    private let symbolName: String?
    private let shortcut: String
    private let disclosure: Bool?
    private var hovering = false { didSet { needsDisplay = true } }

    init(item: NSMenuItem, expanded: Bool? = nil) {
        disclosure = expanded
        symbolName = expanded == nil && item.state == .on ? "checkmark" : nil
        shortcut = expanded == nil ? Self.shortcutText(item) : ""
        super.init(frame: NSRect(x: 0, y: 0, width: 280, height: 26))
        title = item.title
        isBordered = false
        isEnabled = item.isEnabled
        keyEquivalent = item.keyEquivalent
        keyEquivalentModifierMask = item.keyEquivalentModifierMask
        if expanded == nil, item.state != .on { image = item.image }
        toolTip = item.toolTip
        target = self
        action = #selector(invoke)
        setAccessibilityLabel(item.title)
        if item.state == .on { setAccessibilityValue("checked") }
        if let expanded { setAccessibilityValue(expanded ? "expanded" : "collapsed") }
        addTrackingArea(NSTrackingArea(rect: .zero, options: [.mouseEnteredAndExited, .activeAlways, .inVisibleRect],
                                       owner: self, userInfo: nil))
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    private static func shortcutText(_ item: NSMenuItem) -> String {
        guard !item.keyEquivalent.isEmpty else { return "" }
        let flags = item.keyEquivalentModifierMask
        return (flags.contains(.control) ? "⌃" : "") + (flags.contains(.option) ? "⌥" : "")
            + (flags.contains(.shift) ? "⇧" : "") + (flags.contains(.command) ? "⌘" : "")
            + item.keyEquivalent.uppercased()
    }

    override func mouseEntered(with event: NSEvent) { hovering = isEnabled }
    override func mouseExited(with event: NSEvent) { hovering = false }
    override var isEnabled: Bool { didSet { if !isEnabled { hovering = false } } }

    /// A closed popover keeps its views, so a row hovered at close would
    /// reopen highlighted. Read where the pointer really is.
    func refreshHover() {
        guard let window, window.isVisible, isEnabled else { hovering = false; return }
        let point = convert(window.mouseLocationOutsideOfEventStream, from: nil)
        hovering = visibleRect.contains(point)
    }

    override func draw(_ dirtyRect: NSRect) {
        if hovering {
            NSColor.labelColor.withAlphaComponent(0.1).setFill()
            NSBezierPath(roundedRect: bounds.insetBy(dx: 4, dy: 1), xRadius: 5, yRadius: 5).fill()
        }
        let color: NSColor = isEnabled ? .labelColor : .disabledControlTextColor
        let symbol = symbolName.flatMap { NSImage(systemSymbolName: $0, accessibilityDescription: nil) } ?? image
        if symbolName == nil, let logo = image, !logo.isTemplate {
            // A picture in its own colours, such as a cloud drive's logo, is drawn as it is, never tinted.
            let side: CGFloat = 16
            logo.draw(in: NSRect(x: 14, y: (bounds.height - side) / 2, width: side, height: side),
                      from: .zero, operation: .sourceOver, fraction: isEnabled ? 1 : 0.4, respectFlipped: true, hints: nil)
        } else if let symbol {
            let configured = symbol.withSymbolConfiguration(.init(pointSize: 12, weight: symbolName == nil ? .regular : .semibold)) ?? symbol
            let tinted = configured.tinted(isEnabled ? (symbolName == nil ? .secondaryLabelColor : .labelColor) : .disabledControlTextColor)
            let size = tinted.size
            tinted.draw(in: NSRect(x: 14 + (16 - size.width) / 2, y: (bounds.height - size.height) / 2,
                                   width: size.width, height: size.height))
        }
        let font = NSFont.menuFont(ofSize: 0)
        let trailing: CGFloat = disclosure != nil ? 24 : shortcut.isEmpty ? 12 : 44
        let paragraph = NSMutableParagraphStyle()
        paragraph.lineBreakMode = .byTruncatingTail
        let titleHeight = ceil(font.ascender - font.descender)
        (title as NSString).draw(in: NSRect(x: 36, y: (bounds.height - titleHeight) / 2,
                                            width: bounds.width - 36 - trailing, height: titleHeight),
                                 withAttributes: [.font: font, .foregroundColor: color, .paragraphStyle: paragraph])
        if !shortcut.isEmpty {
            let attributes: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: NSColor.tertiaryLabelColor]
            let width = (shortcut as NSString).size(withAttributes: attributes).width
            (shortcut as NSString).draw(at: NSPoint(x: bounds.width - 14 - width, y: (bounds.height - titleHeight) / 2),
                                        withAttributes: attributes)
        }
        if let disclosure, let chevron = NSImage(systemSymbolName: disclosure ? "chevron.down" : "chevron.right",
                                                  accessibilityDescription: nil)?
            .withSymbolConfiguration(.init(pointSize: 10, weight: .semibold)) {
            let tinted = chevron.tinted(.secondaryLabelColor)
            tinted.draw(in: NSRect(x: bounds.width - 14 - tinted.size.width, y: (bounds.height - tinted.size.height) / 2,
                                   width: tinted.size.width, height: tinted.size.height))
        }
    }

    override var isFlipped: Bool { true }
    @objc private func invoke() { onInvoke?() }
}

private extension NSImage {
    func tinted(_ color: NSColor) -> NSImage {
        let image = NSImage(size: size, flipped: false) { rect in
            self.draw(in: rect)
            color.set()
            rect.fill(using: .sourceAtop)
            return true
        }
        image.isTemplate = false
        return image
    }
}

/// A rounded, softly filled well with no border, the way macOS draws a search
/// field in a sidebar or panel, instead of the bezel AppKit gives a bare field.
private final class StatusSearchWell: NSView {
    override var isFlipped: Bool { true }

    override func draw(_ dirtyRect: NSRect) {
        NSColor.labelColor.withAlphaComponent(0.07).setFill()
        let radius: CGFloat = 6
        NSBezierPath(roundedRect: bounds, xRadius: radius, yRadius: radius).fill()
    }
}

/// A search field with no bezel of its own. Without one AppKit lays the text
/// over the magnifier, so the cell keeps the icon, text and clear button apart.
private final class StatusSearchField: NSSearchField {
    override class var cellClass: AnyClass? {
        get { StatusSearchFieldCell.self }
        set {}
    }
}

private final class StatusSearchFieldCell: NSSearchFieldCell {
    private static let iconSide: CGFloat = 14
    private static let iconInset: CGFloat = 6

    override func searchButtonRect(forBounds rect: NSRect) -> NSRect {
        NSRect(x: rect.minX + Self.iconInset, y: rect.midY - Self.iconSide / 2,
               width: Self.iconSide, height: Self.iconSide)
    }

    override func cancelButtonRect(forBounds rect: NSRect) -> NSRect {
        NSRect(x: rect.maxX - Self.iconInset - Self.iconSide, y: rect.midY - Self.iconSide / 2,
               width: Self.iconSide, height: Self.iconSide)
    }

    override func searchTextRect(forBounds rect: NSRect) -> NSRect {
        let leading = Self.iconInset + Self.iconSide + 4
        let trailing = Self.iconInset + Self.iconSide + 2
        return NSRect(x: rect.minX + leading, y: rect.minY,
                      width: max(0, rect.width - leading - trailing), height: rect.height)
    }

    // An unbezeled cell draws and edits its text across its whole frame, so
    // both are moved into the text rect.
    override func drawingRect(forBounds rect: NSRect) -> NSRect {
        super.drawingRect(forBounds: searchTextRect(forBounds: rect))
    }

    override func titleRect(forBounds rect: NSRect) -> NSRect {
        searchTextRect(forBounds: rect)
    }

    override func drawInterior(withFrame cellFrame: NSRect, in controlView: NSView) {
        searchButtonCell?.draw(withFrame: searchButtonRect(forBounds: cellFrame), in: controlView)
        if !stringValue.isEmpty {
            cancelButtonCell?.draw(withFrame: cancelButtonRect(forBounds: cellFrame), in: controlView)
        }
        let text = NSTextFieldCell(textCell: stringValue)
        text.font = font
        text.textColor = textColor
        text.placeholderString = placeholderString
        text.lineBreakMode = .byTruncatingTail
        text.drawInterior(withFrame: searchTextRect(forBounds: cellFrame), in: controlView)
    }

    override func edit(withFrame rect: NSRect, in controlView: NSView, editor textObj: NSText,
                       delegate: Any?, event: NSEvent?) {
        super.edit(withFrame: searchTextRect(forBounds: rect), in: controlView, editor: textObj,
                   delegate: delegate, event: event)
    }

    override func select(withFrame rect: NSRect, in controlView: NSView, editor textObj: NSText,
                         delegate: Any?, start selStart: Int, length selLength: Int) {
        super.select(withFrame: searchTextRect(forBounds: rect), in: controlView, editor: textObj,
                     delegate: delegate, start: selStart, length: selLength)
    }
}

/// Directory rows in their own virtualized scroll area, backed by NSTableView
/// with an inline search field when a section grows past eight items.
/// Edges fade only where more rows are hidden, which signals that it scrolls.
final class StatusDirectoryList: NSView, NSTableViewDataSource, NSTableViewDelegate, NSSearchFieldDelegate {
    static let visibleRows = 4
    static let searchThreshold = 8
    static let rowHeight: CGFloat = 32
    static let searchHeight: CGFloat = 28
    /// A lane for the overlay scroller, so its knob never sits on the toggles.
    static let scrollerGutter: CGFloat = 6
    let scroll = NSScrollView()
    private let table = NSTableView()
    private let column = NSTableColumn(identifier: NSUserInterfaceItemIdentifier("dir"))
    private let searchField = StatusSearchField()
    /// The filled, borderless well the search field sits in, as System Settings draws its search.
    private let searchWell = StatusSearchWell()
    private let fade = CAGradientLayer()
    private var allRows: [NSView] = []
    private var filteredRows: [NSView] = []
    private var lastWidth: CGFloat = 280
    var onScroll: (() -> Void)?
    var onHeightChange: (() -> Void)?

    override var isFlipped: Bool { true }

    override init(frame: NSRect) {
        super.init(frame: frame)
        wantsLayer = true
        searchField.placeholderString = "Search"
        searchField.controlSize = .small
        searchField.font = .systemFont(ofSize: 12)
        searchField.focusRingType = .none
        searchField.isBezeled = false
        searchField.isBordered = false
        searchField.drawsBackground = false
        searchField.delegate = self
        searchWell.isHidden = true
        searchWell.addSubview(searchField)
        addSubview(searchWell)

        column.resizingMask = .autoresizingMask
        table.addTableColumn(column)
        table.headerView = nil
        table.backgroundColor = .clear
        table.selectionHighlightStyle = .none
        table.intercellSpacing = .zero
        table.usesAutomaticRowHeights = false
        table.style = .plain
        table.dataSource = self
        table.delegate = self

        scroll.drawsBackground = false
        scroll.hasVerticalScroller = true
        scroll.autohidesScrollers = true
        scroll.borderType = .noBorder
        scroll.verticalScrollElasticity = .allowed
        scroll.verticalScroller?.controlSize = .small
        useOverlayScroller()
        scroll.documentView = table
        scroll.contentView.postsBoundsChangedNotifications = true
        scroll.wantsLayer = true
        scroll.layer?.mask = fade
        addSubview(scroll)
        setAccessibilityElement(true)
        setAccessibilityRole(.group)
        setAccessibilityLabel("Work directories")
        NotificationCenter.default.addObserver(self, selector: #selector(updateFade),
            name: NSView.boundsDidChangeNotification, object: scroll.contentView)
        NotificationCenter.default.addObserver(self, selector: #selector(preferredScrollerStyleChanged),
            name: NSScroller.preferredScrollerStyleDidChangeNotification, object: nil)
    }

    private func useOverlayScroller() {
        scroll.scrollerStyle = .overlay
    }

    @objc private func preferredScrollerStyleChanged() {
        DispatchQueue.main.async { [weak self] in self?.useOverlayScroller() }
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    deinit { NotificationCenter.default.removeObserver(self) }

    var rows: [NSView] { allRows }

    private func applyFilter() {
        let query = searchField.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        if query.isEmpty {
            filteredRows = allRows
        } else {
            filteredRows = allRows.filter { view in
                if let toggle = view as? NativeMenuToggleRow {
                    return toggle.actionItem.title.localizedCaseInsensitiveContains(query)
                        || (toggle.actionItem.toolTip?.localizedCaseInsensitiveContains(query) ?? false)
                }
                return true
            }
        }
    }

    func controlTextDidChange(_ obj: Notification) {
        applyFilter()
        table.reloadData()
        _ = layoutFrame(width: lastWidth)
        onHeightChange?()
    }

    /// Places rows in order and returns the height that shows up to four rows
    /// (plus the filter bar when >8 items exist).
    func layout(_ rows: [NSView], width: CGFloat) -> CGFloat {
        lastWidth = width
        allRows = rows
        let showSearch = rows.count > Self.searchThreshold
        if !showSearch && !searchField.stringValue.isEmpty { searchField.stringValue = "" }
        searchWell.isHidden = !showSearch
        applyFilter()
        column.width = max(100, width - Self.scrollerGutter)
        table.reloadData()
        return layoutFrame(width: width)
    }

    private func layoutFrame(width: CGFloat) -> CGFloat {
        let showSearch = !searchWell.isHidden
        let searchOffset: CGFloat = showSearch ? Self.searchHeight + 4 : 0
        if showSearch {
            // Lined up with the rows' hover highlight, inset as they are.
            let well = NSRect(x: 4, y: 3, width: max(80, width - 8 - Self.scrollerGutter), height: Self.searchHeight - 6)
            searchWell.frame = well
            let fieldHeight = searchField.fittingSize.height
            searchField.frame = NSRect(x: 2, y: ((well.height - fieldHeight) / 2).rounded(),
                                       width: well.width - 4, height: fieldHeight)
        }
        let totalHeight = filteredRows.reduce(CGFloat(0)) { $0 + max(Self.rowHeight, $1.frame.height) }
        // Only one open colour palette at a time adds extra height, keeping the panel bounded.
        let maxExtra = filteredRows.reduce(CGFloat(0)) { max($0, max(0, $1.frame.height - Self.rowHeight)) }
        let listHeight = min(totalHeight, CGFloat(Self.visibleRows) * Self.rowHeight + maxExtra)
        let effectiveList = filteredRows.isEmpty && showSearch ? Self.rowHeight : listHeight
        let total = searchOffset + effectiveList
        frame.size = NSSize(width: width, height: total)
        scroll.frame = NSRect(x: 0, y: searchOffset, width: width, height: effectiveList)
        updateFade()
        return total
    }

    /// Keeps a row (for example one whose palette just opened) fully visible.
    func reveal(_ row: NSView) {
        guard let index = filteredRows.firstIndex(where: { $0 === row }) else { return }
        table.noteHeightOfRows(withIndexesChanged: IndexSet(integer: index))
        table.scrollRowToVisible(index)
        updateFade()
    }

    func flashScrollers() { scroll.flashScrollers() }

    // MARK: NSTableViewDataSource & Delegate

    func numberOfRows(in tableView: NSTableView) -> Int { filteredRows.count }

    func tableView(_ tableView: NSTableView, heightOfRow row: Int) -> CGFloat {
        guard filteredRows.indices.contains(row) else { return Self.rowHeight }
        return max(Self.rowHeight, filteredRows[row].frame.height)
    }

    func tableView(_ tableView: NSTableView, viewFor tableColumn: NSTableColumn?, row: Int) -> NSView? {
        guard filteredRows.indices.contains(row) else { return nil }
        let view = filteredRows[row]
        view.frame = NSRect(x: 0, y: 0, width: max(100, lastWidth - Self.scrollerGutter), height: view.frame.height)
        return view
    }

    @objc private func updateFade() {
        onScroll?()
        // Only refresh hover on currently visible rows rather than all D directories.
        let visible = table.rows(in: scroll.contentView.bounds)
        if visible.location != NSNotFound, visible.length > 0 {
            for index in visible.location..<(visible.location + visible.length) {
                if let row = table.view(atColumn: 0, row: index, makeIfNecessary: false) as? NativeMenuToggleRow {
                    row.refreshHover()
                }
            }
        }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        fade.frame = scroll.bounds
        let height = max(1, scroll.bounds.height)
        let offset = scroll.contentView.bounds.origin.y
        let contentHeight = table.frame.height
        let hiddenAbove = offset > 0.5
        let hiddenBelow = contentHeight - offset - height > 0.5
        let edge = Float(min(0.4, 16 / height))
        let opaque = NSColor.black.cgColor, clear = NSColor.clear.cgColor
        let topFirst = scroll.layer?.contentsAreFlipped() ?? false
        let first = topFirst ? hiddenAbove : hiddenBelow, last = topFirst ? hiddenBelow : hiddenAbove
        fade.colors = [first ? clear : opaque, opaque, opaque, last ? clear : opaque]
        fade.locations = [0, NSNumber(value: edge), NSNumber(value: 1 - edge), 1]
        CATransaction.commit()
    }
}

/// An interactive status panel. Controls update in the same popover; AppKit
/// handles dismissal when the user clicks outside it.
/// The card a directory's issue badge opens: what is wrong, and a button when
/// Lasso can fix it. It is drawn inside the panel's own window, so clicking
/// its button never reads as a click outside the panel.
final class DirectoryIssueCard: NSView {
    static let width: CGFloat = 232
    private static let padding: CGFloat = 10
    private let message = NSTextField(wrappingLabelWithString: "")
    private let fixButton = NSButton(title: "", target: nil, action: nil)
    var onFix: (() -> Void)?

    override var isFlipped: Bool { true }

    init() {
        super.init(frame: NSRect(x: 0, y: 0, width: Self.width, height: 40))
        message.font = .systemFont(ofSize: 12)
        message.textColor = .labelColor
        message.isSelectable = false
        addSubview(message)
        fixButton.bezelStyle = .rounded
        fixButton.controlSize = .small
        fixButton.font = .systemFont(ofSize: NSFont.smallSystemFontSize)
        fixButton.target = self
        fixButton.action = #selector(fix)
        addSubview(fixButton)
        wantsLayer = true
        shadow = NSShadow()
        layer?.shadowOpacity = 0.18
        layer?.shadowRadius = 6
        layer?.shadowOffset = NSSize(width: 0, height: -2)
        setAccessibilityElement(true)
        setAccessibilityRole(.group)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    func show(_ issue: DirectoryIssue) {
        let textWidth = Self.width - Self.padding * 2
        message.stringValue = issue.message
        let textHeight = ceil(message.cell?.cellSize(forBounds: NSRect(x: 0, y: 0, width: textWidth,
            height: .greatestFiniteMagnitude)).height ?? 16)
        message.frame = NSRect(x: Self.padding, y: Self.padding, width: textWidth, height: textHeight)
        var height = Self.padding + textHeight + Self.padding
        fixButton.isHidden = issue.fixLabel == nil
        if let label = issue.fixLabel {
            fixButton.title = label
            fixButton.sizeToFit()
            fixButton.setFrameOrigin(NSPoint(x: Self.padding - 4, y: height - 2))
            height += fixButton.frame.height + 4
        }
        setFrameSize(NSSize(width: Self.width, height: height))
        setAccessibilityLabel(issue.message)
        needsDisplay = true
    }

    override func draw(_ dirtyRect: NSRect) {
        let shape = NSBezierPath(roundedRect: bounds.insetBy(dx: 0.5, dy: 0.5), xRadius: 8, yRadius: 8)
        NSColor.windowBackgroundColor.setFill()
        shape.fill()
        NSColor.separatorColor.setStroke()
        shape.stroke()
    }

    @objc private func fix() { onFix?() }
}

final class StatusPopoverController {
    let popover = NSPopover()
    private let controller = NSViewController()
    private let root = NSView(frame: NSRect(x: 0, y: 0, width: 296, height: 300))
    private let scroll = NSScrollView()
    private let content = StatusContentView()
    private var menu: NSMenu?
    private var rows: [(view: NSView, inset: CGFloat)] = []
    private var directoryRows: [String: NativeMenuToggleRow] = [:]
    private var expandedGroups = Set<String>()
    private var width: CGFloat = 296
    /// One independent virtualized list per toggle section (Work Directories, Cloud Drives, Connected Apps).
    private var directoryLists: [StatusDirectoryList] = []
    private let issueCard = DirectoryIssueCard()
    private weak var issueRow: NativeMenuToggleRow?
    /// Checks where the pointer is while a card is open. Hover events alone
    /// miss a pointer that was already inside a view added under it.
    private var issueWatch: Timer?
    private var issueAwayTicks = 0
    private static let issueWatchInterval: TimeInterval = 0.15
    /// Two checks away, long enough to move the pointer from a badge onto its card.
    private static let issueAwayLimit = 2
    /// Called immediately before the popover becomes visible so lazy menus refresh on demand.
    var onWillShow: (() -> Void)?
    /// Escape first ends a mode inside the panel; returns true when it did.
    var onEscape: (() -> Bool)?
    var onClose: (() -> Void)?
    /// The app the user was in when the panel opened. Opening the panel makes
    /// Lasso active; closing it with Escape or the menu bar icon gives focus
    /// back, so the next keystrokes reach the user's document.
    private var previousApplication: NSRunningApplication?
    /// What the panel points at, so it opens over full-screen apps too.
    private let anchor = StatusPopoverAnchor()
    /// When the panel last closed, so the click that closed it does not reopen it.
    private var closingClick = ClosingClick(closedAt: nil)

    init() {
        LassoTransientUI.shared.register(self, priority: 10,
            // An alert shown over the panel handles its own Escape.
            isOpen: { [weak self] in self?.popover.isShown == true && NSApp.modalWindow == nil },
            dismiss: { [weak self] in
                guard let self, self.onEscape?() != true else { return }
                self.closeReturningFocus()
            })
        LassoTransientUI.shared.start()
        content.autoresizesSubviews = false
        scroll.drawsBackground = false
        scroll.hasVerticalScroller = true
        scroll.autohidesScrollers = true
        scroll.borderType = .noBorder
        scroll.documentView = content
        root.addSubview(scroll)
        controller.view = root
        popover.contentViewController = controller
        popover.behavior = .transient
        popover.animates = false
        NotificationCenter.default.addObserver(forName: NSPopover.didCloseNotification, object: popover,
                                               queue: .main) { [weak self] _ in
            guard let self else { return }
            self.closingClick = ClosingClick(closedAt: Date())
            self.anchor.hide()
            self.hideIssue()
            self.onClose?()
        }
        // A panel left open on a Space the person swiped away from would count
        // as open there, and the next click on the icon would only close it.
        NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.activeSpaceDidChangeNotification, object: nil, queue: .main) { [weak self] _ in
            guard let self, self.popover.isShown, !self.isOnScreen else { return }
            self.popover.close()
        }
        issueCard.onFix = { [weak self] in
            guard let self else { return }
            let row = self.issueRow
            self.hideIssue()
            row?.onFix?()
        }
        // Rows scroll under a still pointer without an exit event; the card
        // would stay behind, pointing at another folder.
        scroll.contentView.postsBoundsChangedNotifications = true
        NotificationCenter.default.addObserver(forName: NSView.boundsDidChangeNotification, object: scroll.contentView,
                                               queue: .main) { [weak self] _ in self?.hideIssue() }
    }

    private func directoryList(at slot: Int) -> StatusDirectoryList {
        while directoryLists.count <= slot {
            let list = StatusDirectoryList(frame: .zero)
            list.onScroll = { [weak self] in self?.hideIssue() }
            list.onHeightChange = { [weak self] in self?.layoutRows() }
            directoryLists.append(list)
        }
        return directoryLists[slot]
    }

    /// Whether the pointer is over a view right now, as a refresh sends no hover events.
    private func pointerIsOver(_ view: NSView, margin: CGFloat = 0) -> Bool {
        guard let window = view.window, window.isVisible else { return false }
        let point = view.convert(window.mouseLocationOutsideOfEventStream, from: nil)
        return view.bounds.insetBy(dx: -margin, dy: -margin).contains(point)
    }

    /// Leaving the badge is left to the watch, which allows for the move onto the card.
    private func issueHover(_ row: NativeMenuToggleRow, inside: Bool) {
        guard inside, let issue = row.issue else { return }
        issueRow = row
        issueAwayTicks = 0
        issueCard.show(issue)
        // Below the badge, or above it when the panel has no room below.
        let anchor = row.issueAnchor.convert(row.issueAnchor.bounds, to: root)
        let size = issueCard.frame.size
        let x = min(max(4, anchor.minX - 6), root.bounds.width - size.width - 4)
        let below = anchor.minY - 4 - size.height
        let y = below >= 4 ? below : min(anchor.maxY + 4, root.bounds.height - size.height - 4)
        issueCard.setFrameOrigin(NSPoint(x: x, y: y))
        if issueCard.superview !== root { root.addSubview(issueCard, positioned: .above, relativeTo: nil) }
        guard issueWatch == nil else { return }
        issueWatch = Timer.scheduledTimer(withTimeInterval: Self.issueWatchInterval, repeats: true) { [weak self] _ in
            self?.checkIssuePointer()
        }
    }

    private func checkIssuePointer() {
        guard let row = issueRow else { hideIssue(); return }
        let near = pointerIsOver(row.issueAnchor, margin: 3) || pointerIsOver(issueCard)
        issueAwayTicks = near ? 0 : issueAwayTicks + 1
        if issueAwayTicks >= Self.issueAwayLimit { hideIssue() }
    }

    private func hideIssue() {
        issueWatch?.invalidate()
        issueWatch = nil
        issueCard.removeFromSuperview()
        issueRow = nil
    }

    /// Runs a modal step (such as a confirmation alert) without the transient
    /// panel closing when the alert takes focus, then makes the panel key again.
    func holdingOpen<Result>(_ body: () -> Result) -> Result {
        guard popover.isShown else { return body() }
        popover.behavior = .applicationDefined
        defer {
            popover.behavior = .transient
            controller.view.window?.makeKey()
        }
        return body()
    }

    /// Keeps the transient panel open while something outside it runs, such as the
    /// colour picker's eyedropper, until the returned closure is called.
    func holdOpen() -> () -> Void {
        guard popover.isShown else { return {} }
        popover.behavior = .applicationDefined
        return { [weak self] in
            guard let self else { return }
            self.popover.behavior = .transient
            if self.popover.isShown { self.controller.view.window?.makeKey() }
        }
    }

    /// Shown on the Space in front, not merely counted as shown.
    private var isOnScreen: Bool {
        guard popover.isShown, let window = controller.view.window, window.isVisible else { return false }
        return StatusPopoverAnchor.isOnScreen(windowNumber: window.windowNumber)
    }

    func toggle(relativeTo button: NSStatusBarButton) {
        if isOnScreen {
            closeReturningFocus()
        } else if !popover.isShown, closingClick.isSameClick(at: Date()) {
            return
        } else {
            show(relativeTo: button)
        }
    }

    func show(relativeTo button: NSStatusBarButton) {
        if popover.isShown, !isOnScreen { popover.close() }
        guard !popover.isShown, let anchorView = anchor.view(over: button) else { return }
        onWillShow?()
        layoutRows()
        refreshHover()
        let frontmost = NSWorkspace.shared.frontmostApplication
        previousApplication = frontmost?.processIdentifier == ProcessInfo.processInfo.processIdentifier ? nil : frontmost
        // Shown before Lasso becomes active: activating hides a full-screen
        // app's menu bar, and with it the icon the panel would point at.
        popover.show(relativeTo: anchorView.bounds, of: anchorView, preferredEdge: .minY)
        NSApp.activate(ignoringOtherApps: true)
        controller.view.window?.makeKey()
        refreshHover()
        for list in directoryLists where list.superview != nil { list.flashScrollers() }
    }

    private func closeReturningFocus() {
        popover.performClose(nil)
        guard let previous = previousApplication, !previous.isTerminated, NSApp.modalWindow == nil else { return }
        previousApplication = nil
        previous.activate(options: [])
    }

    /// Opens the groups along a path of titles, such as one drive inside
    /// External Drives, the next time the panel is filled.
    func expand(path titles: [String]) {
        for depth in titles.indices {
            expandedGroups.insert(titles[...depth].map { "/" + $0 }.joined())
        }
    }

    func update(menu: NSMenu) {
        self.menu = menu
        // Rows may move or change; a card left open could point at the wrong
        // one. It comes back below if the pointer is still on the same badge.
        let explained = issueRow?.actionItem.representedObject as? String
        let readingCard = issueCard.superview != nil && pointerIsOver(issueCard)
        hideIssue()
        defer {
            if let explained, let row = directoryRows[explained],
               readingCard || pointerIsOver(row.issueAnchor, margin: 3) {
                issueHover(row, inside: true)
            }
        }
        let oldOffset = scroll.contentView.bounds.origin
        rows.removeAll()
        content.subviews.forEach { $0.removeFromSuperview() }
        width = 296
        append(menu: menu, path: "", inset: 0)
        // Keep only rows still shown, so removed folders are released.
        let shown = Set(rows.compactMap { ($0.view as? NativeMenuToggleRow)?.actionItem.representedObject as? String })
        directoryRows = directoryRows.filter { shown.contains($0.key) }
        layoutRows()
        scroll.contentView.scroll(to: NSPoint(x: 0, y: min(oldOffset.y,
            max(0, content.frame.height - scroll.contentView.bounds.height))))
        scroll.reflectScrolledClipView(scroll.contentView)
    }

    private func append(menu: NSMenu, path: String, inset: CGFloat) {
        for item in menu.items where !item.isHidden {
            let key = path + "/" + item.title
            if item.isSeparatorItem {
                let separator = NSBox()
                separator.boxType = .separator
                separator.frame.size.height = 11
                rows.append((separator, inset + 4))
                continue
            }
            if let custom = item.view {
                // A row retains its action item. Detach the menu's ownership of
                // the row before embedding it here to avoid a retain cycle.
                item.view = nil
                var row = custom
                if let fresh = custom as? NativeMenuToggleRow,
                   let id = item.representedObject as? String {
                    if let existing = directoryRows[id] {
                        existing.update(item: item, color: fresh.currentColor)
                        existing.setSelecting(fresh.isSelecting, selected: fresh.isSelected, animated: true)
                        existing.issue = fresh.issue
                        existing.onFix = fresh.onFix
                        existing.contextActions = fresh.contextActions
                        existing.extraActions = fresh.extraActions
                        // The same row keeps counting from where it was.
                        existing.progress = fresh.progress
                        row = existing
                    } else {
                        directoryRows[id] = fresh
                    }
                    (row as? NativeMenuToggleRow)?.onIssueHover = { [weak self] row, inside in
                        self?.issueHover(row, inside: inside)
                    }
                    (row as? NativeMenuToggleRow)?.onSizeChange = { [weak self, weak row] in
                        self?.layoutRows()
                        if let row, let list = self?.directoryLists.first(where: { $0.rows.contains(where: { $0 === row }) }) {
                            list.reveal(row)
                        }
                    }
                    (row as? NativeMenuToggleRow)?.holdOpen = { [weak self] in self?.holdOpen() ?? {} }
                }
                // The add control grows and shrinks as it morphs; the rows below follow it.
                (row as? MorphIslandRow)?.onSizeChange = { [weak self] in self?.layoutRows() }
                width = max(width, min(496, row.frame.width + 16))
                rows.append((row, inset))
            } else if let submenu = item.submenu {
                let button = StatusCommandButton(item: item, expanded: expandedGroups.contains(key))
                button.onInvoke = { [weak self] in
                    guard let self else { return }
                    if self.expandedGroups.contains(key) { self.expandedGroups.remove(key) }
                    else { self.expandedGroups.insert(key) }
                    // Other custom rows were detached from their menu items.
                    // Render this same model without dropping those rows.
                    self.updateRetainingCustomRows()
                }
                rows.append((button, inset))
                if expandedGroups.contains(key) { append(menu: submenu, path: key, inset: inset + 12) }
            } else if item.action != nil {
                let button = StatusCommandButton(item: item)
                button.onInvoke = {
                    guard item.isEnabled, let action = item.action else { return }
                    NSApp.sendAction(action, to: item.target, from: item)
                }
                rows.append((button, inset))
            } else {
                // The first label titles the panel, as in system menu bar extras.
                // Later labels are status notes aligned with item titles.
                let isTitle = rows.isEmpty && path.isEmpty
                let label = NSTextField(wrappingLabelWithString: item.title)
                label.font = isTitle ? .systemFont(ofSize: 13, weight: .semibold) : .systemFont(ofSize: 12)
                label.textColor = isTitle ? .labelColor : .secondaryLabelColor
                label.toolTip = item.toolTip
                label.frame.size.height = 24
                rows.append((label, isTitle ? inset + 14 : inset + 36))
            }
        }
    }

    /// Clears highlights left from the last time the popover was open, then
    /// highlights whichever row is under the pointer now.
    private func refreshHover() {
        directoryRows.values.forEach { $0.refreshHover() }
        for case let button as StatusCommandButton in content.subviews { button.refreshHover() }
        for case let island as MorphIslandRow in content.subviews { island.refreshHover() }
    }

    private func updateRetainingCustomRows() {
        guard let menu else { return }
        let customItems = rows.compactMap { row -> (NSMenuItem, NSView)? in
            if let toggle = row.view as? NativeMenuToggleRow {
                return (toggle.actionItem, toggle)
            }
            if let disclosure = row.view as? NativeMenuDisclosureRow {
                return (disclosure.actionItem, disclosure)
            }
            if let progress = row.view as? NativeMenuProgressRow {
                return (progress.actionItem, progress)
            }
            if let header = row.view as? StatusHeaderRow {
                return (header.actionItem, header)
            }
            if let island = row.view as? MorphIslandRow, let item = island.actionItem {
                return (item, island)
            }
            return nil
        }
        for (item, view) in customItems { item.view = view }
        update(menu: menu)
    }

    /// A repair's hover card goes away before the request begins. Keep its
    /// replacement feedback visible, even after scrolling through a long menu:
    /// the folder being read, or the status line when no folder shows it.
    func revealProgress() {
        // Folders being added show their progress only on the add control.
        if let island = rows.lazy.compactMap({ $0.view as? MorphIslandRow }).first(where: { $0.state != .idle }) {
            content.scrollToVisible(island.frame)
            return
        }
        if let reading = rows.lazy.compactMap({ $0.view as? NativeMenuToggleRow }).first(where: \.isShowingProgress) {
            if let list = directoryLists.first(where: { $0.rows.contains(where: { $0 === reading }) }) {
                list.reveal(reading)
                content.scrollToVisible(list.frame)
            } else {
                content.scrollToVisible(reading.frame)
            }
            return
        }
        guard rows.contains(where: { $0.view is NativeMenuProgressRow || ($0.view as? StatusHeaderRow)?.isBusy == true })
        else { return }
        scroll.contentView.scroll(to: .zero)
        scroll.reflectScrolledClipView(scroll.contentView)
    }

    private func layoutRows() {
        var y: CGFloat = 8
        var index = 0
        var listSlot = 0
        while index < rows.count {
            let row = rows[index]
            // More than four directories in any section scroll inside their own virtualized list.
            var end = index
            while end < rows.count, rows[end].view is NativeMenuToggleRow { end += 1 }
            if end - index > StatusDirectoryList.visibleRows {
                let list = directoryList(at: listSlot)
                listSlot += 1
                let height = list.layout(rows[index..<end].map(\.view), width: width - 16 - row.inset)
                list.frame.origin = NSPoint(x: 8 + row.inset, y: y)
                if list.superview !== content { content.addSubview(list) }
                y += height
                index = end
                continue
            }
            var height = row.view.frame.height
            // Status notes wrap. Measure them at their real width so a long
            // message, such as how to recover the server, is never clipped.
            if let note = row.view as? NSTextField, let cell = note.cell, cell.wraps {
                let bounds = NSRect(x: 0, y: 0, width: width - 16 - row.inset, height: .greatestFiniteMagnitude)
                height = max(24, ceil(cell.cellSize(forBounds: bounds).height) + 6)
            }
            row.view.frame = NSRect(x: 8 + row.inset, y: y,
                                    width: width - 16 - row.inset, height: height)
            if row.view.superview !== content { content.addSubview(row.view) }
            y += height
            index += 1
        }
        for unused in listSlot..<directoryLists.count {
            directoryLists[unused].removeFromSuperview()
        }
        let height = y + 8
        let maxHeight = min(650, (NSScreen.main?.visibleFrame.height ?? 800) - 64)
        let visibleHeight = min(height, maxHeight)
        content.frame = NSRect(x: 0, y: 0, width: width, height: height)
        root.frame.size = NSSize(width: width, height: visibleHeight)
        scroll.frame = root.bounds
        popover.contentSize = root.frame.size
    }
}
