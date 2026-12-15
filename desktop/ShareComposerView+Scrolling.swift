// The scrolling table and text preview, whose cells and blocks the person redacts with the mouse.

import Cocoa
import CoreImage

extension ShareComposerView {
    func configureScrollableTable(rows: [[String]], columns: [String], rowNumbers: [String],
                                          headers: [String]?, citations: Set<String>, redactionSheet: Int?,
                                          in rect: NSRect, key: String) {
        showsScrollablePreview = true
        let scroll = previewScroll
        scroll.isHidden = false
        scroll.hasHorizontalScroller = true
        scroll.frame = rect
        scroll.tile()
        let key = "\(key):\(previewRevision):\(scope.rawValue):\(rect.width):\(rect.height)"
        if scrollLayoutKey != key {
            scrollLayoutKey = key
            targets.removeAll()
            redactionDrag = nil
            scrollRows = rows
            scrollColumns = columns
            scrollStyles = []
            scrollStyledText = []
            scrollRowNumbers = rowNumbers
            scrollHeaders = headers
            scrollCitations = citations
            scrollBlocks = []
            scrollRedactionSheet = redactionSheet
            scrollCanRedact = redactionSheet != nil
            let viewport = scroll.contentSize
            let rowHeader: CGFloat = 34
            // Sample at most the first 200 rows for column widths so multi-thousand-row
            // spreadsheets open immediately instead of measuring every cell twice.
            let sampleRows = rows.prefix(200)
            let fontAttrs: [NSAttributedString.Key: Any] = [.font: scrollFont]
            scrollColumnWidths = columns.indices.map { index in
                var natural = (columns[index] as NSString).size(withAttributes: fontAttrs).width
                if let headers, index < headers.count {
                    natural = max(natural, (headers[index] as NSString).size(withAttributes: fontAttrs).width)
                }
                for row in sampleRows where index < row.count {
                    // A sensible maximum width keeps paragraphs readable. Height
                    // grows to display every character instead of truncating it.
                    natural = max(natural, min(260, (row[index] as NSString).size(withAttributes: fontAttrs).width))
                }
                return min(280, max(110, natural + 18))
            }
            let naturalWidth = rowHeader + scrollColumnWidths.reduce(0, +)
            if naturalWidth < viewport.width, !scrollColumnWidths.isEmpty {
                let extra = (viewport.width - naturalWidth) / CGFloat(scrollColumnWidths.count)
                scrollColumnWidths = scrollColumnWidths.map { $0 + extra }
            }
            var headerHeight: CGFloat = 28
            if let headers {
                headerHeight = max(headerHeight, (columns.indices.map { index in
                    textHeight(index < headers.count ? headers[index] : columns[index],
                               width: scrollColumnWidths[index] - 16,
                               font: .systemFont(ofSize: 11, weight: .semibold))
                }.max() ?? 14) + 16)
            }
            // Fast path: skip TextKit boundingRect for short single-line cells that trivially fit in their column.
            let cellWidths = scrollColumnWidths.map { $0 - 16 }
            let singleLineChars = cellWidths.map { max(1, Int($0 / 7.5)) }
            scrollRowHeights = [headerHeight] + rows.map { row in
                var tallest: CGFloat = 14
                for index in columns.indices where index < row.count {
                    let cell = row[index]
                    if cell.count <= singleLineChars[index] && !cell.contains("\n") { continue }
                    tallest = max(tallest, textHeight(cell, width: cellWidths[index]))
                }
                return max(30, tallest + 16)
            }
            previewCanvas.frame = NSRect(origin: .zero, size: NSSize(
                width: max(viewport.width, rowHeader + scrollColumnWidths.reduce(0, +)),
                height: max(viewport.height, scrollRowHeights.reduce(0, +))))
            scroll.contentView.scroll(to: .zero)
            scroll.reflectScrolledClipView(scroll.contentView)
        }
        previewCanvas.needsDisplay = true
    }

    func configureScrollableText(_ blocks: [String], styles: [AssistTextBlock] = [],
                                         in rect: NSRect, canRedact: Bool, key: String, lines: Bool = false) {
        showsScrollablePreview = true
        let scroll = previewScroll
        scroll.isHidden = false
        scroll.hasHorizontalScroller = false
        scroll.frame = rect
        scroll.tile()
        let key = "\(key):\(previewRevision):\(scope.rawValue):\(rect.width):\(rect.height)"
        if scrollLayoutKey != key {
            scrollLayoutKey = key
            targets.removeAll()
            redactionDrag = nil
            scrollRows = []
            scrollColumns = []
            scrollBlocks = blocks
            scrollStyles = styles.count == blocks.count ? styles : []
            scrollStyledText = scrollStyles.map { AssistMarkdown.attributed($0, baseSize: 11) }
            scrollCanRedact = canRedact
            scrollLines = lines
            let viewport = scroll.contentSize
            scrollBlockHeights = lines
                ? blocks.map { max(22, textHeight($0, width: viewport.width - 28, font: scrollLineFont) + 8) }
                : scrollStyledText.isEmpty
                ? blocks.map { max(40, textHeight($0, width: viewport.width - 28) + 24) }
                : scrollStyledText.map { max(28, AssistMarkdown.height(of: $0, width: viewport.width - 28) + 16) }
            previewCanvas.frame = NSRect(origin: .zero, size: NSSize(
                width: viewport.width,
                height: max(viewport.height, scrollBlockHeights.reduce(0, +) + CGFloat(max(0, blocks.count - 1)) * scrollBlockGap)))
            scroll.contentView.scroll(to: .zero)
            scroll.reflectScrolledClipView(scroll.contentView)
        }
        previewCanvas.needsDisplay = true
    }

    /// A cited cell is outlined as on the suggestion card: thin, in the source folder's colour, above the grid.
    private func strokeCitedOutlines(_ outlines: [NSRect]) {
        highlightColor.withAlphaComponent(0.65).setStroke()
        for outline in outlines {
            let path = NSBezierPath(rect: outline.insetBy(dx: 0.5, dy: 0.5))
            path.lineWidth = 0.8
            path.stroke()
        }
    }

    private var citedScrollFont: NSFont { .systemFont(ofSize: scrollFont.pointSize, weight: .medium) }

    /// The table's citation marks, read from its few "row:column" citations.
    private var scrollCitationMarks: TableCitationMarks {
        let cited = scrollCitations.compactMap { key -> (row: Int, column: Int)? in
            let parts = key.split(separator: ":").compactMap { Int($0) }
            return parts.count == 2 ? (parts[0], parts[1]) : nil
        }
        return TableCitationMarks(cited: cited)
    }

    func drawScrollablePreview(_ dirtyRect: NSRect) {
        targets.removeAll()
        let visible = previewCanvas.visibleRect
        NSColor.textBackgroundColor.setFill()
        dirtyRect.fill()
        if !scrollColumns.isEmpty {
            let rowHeader: CGFloat = 34
            let headerHeight = scrollRowHeights.first ?? 28
            NSColor.quaternaryLabelColor.withAlphaComponent(0.08).setFill()
            NSRect(x: 0, y: 0, width: previewCanvas.bounds.width, height: headerHeight).fill()
            let marks = scrollCitationMarks
            // The way into a lone cited cell, from its row number and its column heading up to the cell's edge.
            if let cell = marks.cell, cell.row + 1 < scrollRowHeights.count, cell.column < scrollColumnWidths.count {
                let top = headerHeight + scrollRowHeights.dropFirst().prefix(cell.row).reduce(0, +)
                let left = rowHeader + scrollColumnWidths.prefix(cell.column).reduce(0, +)
                TableCitationMarks.wash(NSRect(x: 0, y: top, width: left, height: scrollRowHeights[cell.row + 1]),
                                        color: highlightColor)
                TableCitationMarks.wash(NSRect(x: left, y: 0, width: scrollColumnWidths[cell.column], height: top),
                                        color: highlightColor)
            }
            var x = rowHeader
            for column in scrollColumns.indices {
                let width = scrollColumnWidths[column]
                let title = scrollHeaders.flatMap { column < $0.count ? $0[column] : nil } ?? scrollColumns[column]
                let marked = marks.markedColumns.contains(column)
                // Without a single cell to lead to, a cited column's heading is washed on its own.
                if marked && marks.cell == nil {
                    TableCitationMarks.wash(NSRect(x: x, y: 0, width: width, height: headerHeight), color: highlightColor)
                }
                drawText(title.isEmpty ? scrollColumns[column] : title,
                    in: NSRect(x: x + 8, y: 8, width: width - 16, height: headerHeight - 12),
                    font: .systemFont(ofSize: 11, weight: .semibold), color: marked ? highlightColor : .secondaryLabelColor, wrap: true)
                x += width
            }
            var y = headerHeight
            var citedOutlines: [NSRect] = []
            for (rowIndex, row) in scrollRows.enumerated() {
                let height = scrollRowHeights[rowIndex + 1]
                defer { y += height }
                guard y < visible.maxY && y + height > visible.minY else { continue }
                let citedRow = marks.markedRows.contains(rowIndex)
                if citedRow && marks.cell == nil {
                    TableCitationMarks.wash(NSRect(x: 0, y: y, width: rowHeader, height: height), color: highlightColor)
                }
                drawText(rowIndex < scrollRowNumbers.count ? scrollRowNumbers[rowIndex] : String(rowIndex + 1),
                    in: NSRect(x: 1, y: y + 8, width: rowHeader - 7, height: 16),
                    font: .systemFont(ofSize: 10, weight: citedRow ? .semibold : .regular),
                    color: citedRow ? highlightColor : .secondaryLabelColor, alignment: .right)
                x = rowHeader
                for column in scrollColumns.indices {
                    let cellRect = NSRect(x: x, y: y, width: scrollColumnWidths[column], height: height)
                    x += scrollColumnWidths[column]
                    guard cellRect.intersects(visible) else { continue }
                    let target = ShareHitTarget(rect: cellRect, kind: "CELL", sheet: scrollRedactionSheet,
                                                row: rowIndex, column: column, block: nil)
                    if scrollCanRedact { targets.append(target) }
                    let value = column < row.count ? row[column] : ""
                    let cited = scrollCitations.contains("\(rowIndex):\(column)")
                    if scope == .redacted, scrollCanRedact, let mask = masks[target.key] {
                        drawMask(mask.effect, in: cellRect, value: value)
                    } else {
                        if cited {
                            highlightColor.withAlphaComponent(0.025).setFill()
                            cellRect.fill()
                            citedOutlines.append(cellRect)
                        }
                        drawText(value, in: cellRect.insetBy(dx: 8, dy: 8),
                                 font: cited ? citedScrollFont : scrollFont, color: .labelColor, wrap: true)
                    }
                    NSColor.separatorColor.withAlphaComponent(0.15).setStroke()
                    line(from: NSPoint(x: cellRect.minX, y: cellRect.maxY),
                         to: NSPoint(x: cellRect.maxX, y: cellRect.maxY))
                }
            }
            NSColor.separatorColor.withAlphaComponent(0.15).setStroke()
            x = rowHeader
            for width in scrollColumnWidths {
                line(from: NSPoint(x: x, y: visible.minY), to: NSPoint(x: x, y: visible.maxY))
                x += width
            }
            strokeCitedOutlines(citedOutlines)
        } else {
            var y: CGFloat = 0
            for (index, block) in scrollBlocks.enumerated() {
                let targetRect = NSRect(x: 0, y: y, width: previewCanvas.bounds.width, height: scrollBlockHeights[index])
                y += scrollBlockHeights[index] + scrollBlockGap
                guard targetRect.intersects(visible) else { continue }
                let target = ShareHitTarget(rect: targetRect, kind: "BLOCK", sheet: nil, row: nil, column: nil, block: index)
                if scrollCanRedact { targets.append(target) }
                NSColor.controlBackgroundColor.withAlphaComponent(0.25).setFill()
                NSBezierPath(roundedRect: targetRect, xRadius: 6, yRadius: 6).fill()
                let styled = index < scrollStyledText.count ? scrollStyledText[index] : nil
                if scope == .redacted, scrollCanRedact, let mask = masks[target.key] {
                    drawMask(mask.effect, in: targetRect, value: styled?.string ?? block)
                } else if let styled {
                    let content = targetRect.insetBy(dx: 14, dy: 8)
                    if scrollStyles[index].type == "rule" {
                        NSColor.separatorColor.setFill()
                        NSRect(x: content.minX, y: content.midY, width: content.width, height: 1).fill()
                    } else {
                        if scrollStyles[index].type == "quote" {
                            NSColor.tertiaryLabelColor.setFill()
                            NSRect(x: content.minX, y: content.minY, width: 2.5, height: content.height).fill()
                        }
                        styled.draw(with: content, options: [.usesLineFragmentOrigin, .usesFontLeading])
                    }
                } else if scrollLines {
                    drawText(block, in: targetRect.insetBy(dx: 14, dy: 4), font: scrollLineFont, color: .labelColor, wrap: true)
                } else {
                    drawText(block, in: targetRect.insetBy(dx: 14, dy: 12), font: scrollFont, color: .labelColor, wrap: true)
                }
            }
        }
    }

    func previewMouseDown(at point: NSPoint) {
        notice = nil
        guard !isCopying, scope == .redacted, scrollCanRedact,
              previewCanvas.visibleRect.contains(point),
              let target = targets.first(where: { $0.rect.contains(point) }) else { return }
        let anchor = target.redaction(effect: effect)
        let drag = ShareRedactionDrag(anchor: anchor, masks: masks)
        redactionDrag = drag
        beginMaskEdit()
        masks = drag.masks(through: anchor)
        needsDisplay = true
    }

    func previewMouseDragged(at point: NSPoint) { updateRedactionDrag(at: point) }
    func previewMouseUp(at point: NSPoint) {
        updateRedactionDrag(at: point)
        redactionDrag = nil
        endMaskEdit()
    }

    private func drawMask(_ effect: ShareRedactionEffect, in rect: NSRect, value: String,
                          alignment: NSTextAlignment = .left) {
        let bar = NSRect(x: rect.minX + 6, y: rect.midY - 7,
                         width: max(0, rect.width - 12), height: 14)
        if effect == .blank {
            NSColor.black.setFill()
            NSBezierPath(roundedRect: bar, xRadius: 2, yRadius: 2).fill()
            return
        }
        // Rasterize only for this local preview. Shared pages receive safe
        // synthetic masks, never the original redacted text.
        let size = NSSize(width: rect.width, height: min(rect.height, 28))
        let text = value.isEmpty ? "Redacted content" : String(value.prefix(200))
        let key = "\(size.width):\(size.height):\(alignment.rawValue):\(text)"
        var image = blurredMasks[key]
        if image == nil {
            let original = NSImage(size: size, flipped: true) { bounds in
                let paragraph = NSMutableParagraphStyle()
                paragraph.alignment = alignment
                paragraph.lineBreakMode = .byTruncatingTail
                NSAttributedString(string: text, attributes: [
                    .font: NSFont.systemFont(ofSize: 10),
                    .foregroundColor: NSColor.labelColor,
                    .paragraphStyle: paragraph,
                ]).draw(in: NSRect(x: 6, y: bounds.midY - 7,
                                  width: max(0, bounds.width - 12), height: 14))
                return true
            }
            if let data = original.tiffRepresentation, let input = CIImage(data: data),
               let output = Self.blurContext.createCGImage(
                input.clampedToExtent().applyingGaussianBlur(sigma: 3.5).cropped(to: input.extent), from: input.extent) {
                image = NSImage(cgImage: output, size: size)
                if blurredMasks.count >= 128 { blurredMasks.removeAll() }
                blurredMasks[key] = image
            }
        }
        image?.draw(in: NSRect(x: rect.minX, y: rect.midY - size.height / 2,
                              width: size.width, height: size.height), from: .zero,
                    operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
    }
}
