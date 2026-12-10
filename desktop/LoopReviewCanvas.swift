// A PDF, Word document or deck in a review, shown as its pages with the
// notes on them (a Word document and a deck as Lasso lays them out as pages): each passage with
// a note carries a pin on the page, words highlighted on the page start a
// note on them (a suggested change replaces just those words in their
// passage), a click on a pinned passage opens its notes, and the chosen
// passage's notes and composer sit under the page. When a note is
// accepted the server writes the file, and the page is read again at once,
// the changed passage lit for a moment.

import AppKit
import PDFKit
import SwiftUI

struct LoopReviewCanvas: View {
    @ObservedObject var model: LoopReviewModel
    let store: LoopStore
    let file: LoopReviewFileView
    let source: LoopSource
    @Binding var composing: LoopReviewPlace?
    let send: (LoopReviewPlace, String, String?) -> Void

    @State private var url: Result<URL, Error>?
    @State private var chosen: String?
    @State private var lit: String?

    static let height: CGFloat = 560

    /// Files shown as their pages: PDFs, Word documents and decks with parts to note.
    static func shows(_ file: LoopReviewFileView) -> Bool {
        file.spots?.isEmpty == false && file.path.range(of: #"\.(pdf|docx|pptx)$"#, options: [.regularExpression, .caseInsensitive]) != nil
    }

    private var isPDF: Bool { file.path.lowercased().hasSuffix(".pdf") }
    private var kindName: String {
        isPDF ? "PDF" : file.path.lowercased().hasSuffix(".pptx") ? "deck" : "document"
    }

    private var parts: [LoopReviewFileView.Part] { file.spots ?? [] }
    private var chosenPart: LoopReviewFileView.Part? { parts.first { $0.objectId == chosen } }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            page
                .frame(maxWidth: .infinity).frame(height: Self.height)
                .background(LoopLook.raise.opacity(0.4))
                .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(LoopLook.line2))
                .padding(.horizontal, 20).padding(.top, 16).padding(.bottom, 12)
            if let part = chosenPart {
                chosenStrip(part)
            } else {
                Text(file.writable ? "Highlight words on the page to suggest a change to them. Accepting it writes the change into the \(kindName)."
                     : "Highlight words on the page to leave a note on them.")
                    .font(LoopLook.font(13)).foregroundStyle(LoopLook.ink3)
                    .padding(.horizontal, 28).padding(.bottom, 14)
            }
        }
        .task(id: file.contentHash) { load() }
        .onChange(of: file.contentHash) { _ in follow() }
    }

    @ViewBuilder private var page: some View {
        switch url {
        case .none:
            ProgressView().controlSize(.small).frame(maxWidth: .infinity, maxHeight: .infinity)
        case .failure(let error):
            Text(error.localizedDescription).font(LoopLook.font(13.5)).foregroundStyle(LoopLook.ink3)
                .multilineTextAlignment(.center).padding(24).frame(maxWidth: .infinity, maxHeight: .infinity)
        case .success(let url):
            LoopReviewPDFPage(url: url, version: file.contentHash ?? "", parts: parts, marks: marks, onPick: pick)
        }
    }

    /// The passages drawn on the pages: the chosen one, changed ones, and pins counting each one's open notes.
    private var marks: [LoopNoteMark] {
        let changed = Set((file.values ?? []).compactMap(\.objectId))
        return parts.compactMap { part in
            let page = part.spot?.page ?? part.spot?.slide
            let box = part.spot?.bbox
            guard (page != nil && box != nil) || part.value != nil else { return nil }
            let threads = threads(on: part)
            let open = threads.filter { !$0.isClosed }.count
            let tone: LoopNoteMark.Tone = part.objectId == lit ? .lit : part.objectId == chosen ? .chosen
                : changed.contains(part.objectId) ? .changed : .plain
            guard tone != .plain || !threads.isEmpty else { return nil }
            return LoopNoteMark(objectId: part.objectId, page: page, box: box, tone: tone, notes: open, closed: open == 0 && !threads.isEmpty,
                                words: box == nil ? part.value : nil)
        }
    }

    private func threads(on part: LoopReviewFileView.Part) -> [LoopReviewThread] {
        file.threads.filter { $0.position?.objectId == part.objectId }
    }

    private func place(_ part: LoopReviewFileView.Part, highlighted: String? = nil) -> LoopReviewPlace {
        var anchor: [String: Any] = ["kind": "value", "objectId": part.objectId]
        if let place = part.place { anchor["place"] = place }
        if let label = part.label { anchor["label"] = label }
        if let value = part.value { anchor["value"] = value }
        guard let highlighted, highlighted != part.value else {
            return LoopReviewPlace(path: file.path, anchor: anchor, label: part.place, current: part.value)
        }
        anchor["highlighted"] = highlighted
        var place = LoopReviewPlace(path: file.path, anchor: anchor, label: part.place.map { "\($0) \u{00B7} \u{201C}\(highlighted)\u{201D}" }, current: highlighted)
        place.whole = part.value
        return place
    }

    private func chosenStrip(_ part: LoopReviewFileView.Part) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                if let spotPlace = part.place { Text(spotPlace).font(LoopLook.font(12.5, .medium)).foregroundStyle(LoopLook.ink2) }
                Text(part.value ?? part.label ?? "").font(LoopLook.font(13.5)).foregroundStyle(LoopLook.ink)
                    .lineLimit(3).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                Button { withAnimation(.spring(response: 0.35, dampingFraction: 0.86)) { chosen = nil; composing = nil } } label: {
                    Image(systemName: "xmark").font(.system(size: 11, weight: .semibold)).foregroundStyle(LoopLook.ink3)
                }
                .buttonStyle(.plain).help("Close this passage")
            }
            .padding(.horizontal, 28).padding(.vertical, 10)
            LoopReviewPinned(model: model, store: store, file: file, threads: threads(on: part), place: place(part),
                             composing: $composing, send: send)
        }
        .overlay(alignment: .top) { LoopLook.line2.frame(height: 1) }
    }

    /// The PDF itself, or a Word document's or deck's pages as Lasso lays them out, read from the version under review.
    private func load() {
        if isPDF { return store.resolveFile(source) { result in url = result } }
        guard let part = parts.first(where: { $0.versionId != nil }), let hash = file.contentHash else {
            url = .failure(LoopStore.failure("Lasso has no pages for this file yet."))
            return
        }
        store.documentPages(objectId: part.objectId, version: part.versionId!, contentHash: hash) { result in url = result }
    }

    /// A passage chosen on the page: with highlighted words, a note on them; without, its notes.
    private func pick(_ objectId: String, _ highlighted: String?) {
        guard let part = parts.first(where: { $0.objectId == objectId }) else { return }
        withAnimation(.spring(response: 0.35, dampingFraction: 0.86)) {
            chosen = objectId
            composing = highlighted.map { place(part, highlighted: $0) }
        }
    }

    /// After the file is written, the chosen passage is the one its note now sits on, lit for a moment.
    private func follow() {
        guard let chosen, !parts.contains(where: { $0.objectId == chosen }) else { return }
        let moved = file.threads.first { $0.anchor.objectId == chosen }?.position?.objectId
        self.chosen = moved
        lit = moved
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.4) {
            withAnimation(.easeOut(duration: 0.4)) { if lit == moved { lit = nil } }
        }
    }
}

struct LoopReviewPDFPage: NSViewRepresentable {
    let url: URL
    /// The file's content hash: a new one reads the PDF again.
    let version: String
    let parts: [LoopReviewFileView.Part]
    let marks: [LoopNoteMark]
    let onPick: (String, String?) -> Void

    func makeNSView(context: Context) -> LoopNotePDFView {
        let view = LoopNotePDFView()
        view.autoScales = true
        view.displayMode = .singlePageContinuous
        view.backgroundColor = .clear
        return view
    }

    func updateNSView(_ view: LoopNotePDFView, context: Context) {
        view.onPick = onPick
        view.parts = parts
        view.show(url: url, version: version, marks: marks)
    }
}

final class LoopNotePDFView: PDFView {
    var onPick: ((String, String?) -> Void)?
    private var version = ""
    private var marks: [LoopNoteMark] = []
    private var drawn: [(PDFPage, PDFAnnotation)] = []

    func show(url: URL, version: String, marks: [LoopNoteMark]) {
        if version != self.version || document == nil {
            let place = currentPage.flatMap { document?.index(for: $0) }
            document = PDFDocument(url: url)
            self.version = version
            self.marks = []
            drawn = []
            found = [:]
            if let place, let page = document?.page(at: place) { go(to: page) }
        }
        guard marks != self.marks else { return }
        self.marks = marks
        redraw()
    }

    private func redraw() {
        for (page, annotation) in drawn { page.removeAnnotation(annotation) }
        drawn = []
        guard let document else { return }
        for mark in marks {
            guard let (page, rect) = place(of: mark, in: document) else { continue }
            if mark.tone != .plain {
                let wash = PDFAnnotation(bounds: rect.insetBy(dx: -1.5, dy: -1.5), forType: .highlight, withProperties: nil)
                wash.color = Self.wash(mark.tone)
                add(wash, to: page)
            }
            if mark.notes > 0 || mark.closed {
                add(LoopNotePin(at: CGPoint(x: rect.maxX + 2, y: rect.maxY + 2), notes: mark.notes, closed: mark.closed), to: page)
            }
        }
    }

    /// Where words found on the pages sit, by part and version, so they are looked for once.
    private var found: [String: (Int, CGRect)?] = [:]

    /// A mark's page and box: as its reader gave them, or where its words are on its page (or any page).
    private func place(of mark: LoopNoteMark, in document: PDFDocument) -> (PDFPage, CGRect)? {
        if let number = mark.page, let box = mark.box, let page = document.page(at: number - 1) {
            return (page, LoopNoteMark.rect(box, in: page.bounds(for: .cropBox)))
        }
        guard let words = mark.words else { return nil }
        let key = "\(mark.objectId)\u{0}\(version)"
        if found[key] == nil { found[key] = Self.find(words, on: mark.page, in: document) }
        guard let (index, rect) = found[key] ?? nil, let page = document.page(at: index) else { return nil }
        return (page, rect)
    }

    /// Where a part's words are laid out, on its page when it has one: from its opening words to its closing ones,
    /// found apart since a page's layout may space or break the words in between differently from the file's text.
    static func find(_ words: String, on number: Int?, in document: PDFDocument) -> (Int, CGRect)? {
        let all = words.split(whereSeparator: \.isWhitespace).map(String.init)
        let opening = all.prefix(6).joined(separator: " ")
        guard opening.count >= 3 else { return nil }
        let onPage = { (selection: PDFSelection) in number.map { n in selection.pages.contains { document.index(for: $0) == n - 1 } } ?? true }
        let hits = document.findString(opening, withOptions: [.caseInsensitive])
        guard let hit = hits.first(where: onPage) ?? hits.first, let page = hit.pages.first else { return nil }
        let start = hit.selectionsByLine().map { $0.bounds(for: page) }.reduce(CGRect.null) { $0.union($1) }
        guard all.count > 6 else { return (document.index(for: page), start) }
        // The closing words: the nearest place after the opening on the same page, at most a page's text away.
        let closing = all.suffix(min(6, all.count - 6)).joined(separator: " ")
        let ends = document.findString(closing, withOptions: [.caseInsensitive]).filter { $0.pages.first == page }
            .map { $0.selectionsByLine().map { line in line.bounds(for: page) }.reduce(CGRect.null) { $0.union($1) } }
            .filter { $0.minY <= start.maxY + 1 && ($0.maxY < start.minY || $0.minX >= start.minX) }
        guard let end = ends.max(by: { $0.minY < $1.minY }) else { return (document.index(for: page), start) }
        return (document.index(for: page), start.union(end))
    }

    private func add(_ annotation: PDFAnnotation, to page: PDFPage) {
        page.addAnnotation(annotation)
        drawn.append((page, annotation))
    }

    private static func wash(_ tone: LoopNoteMark.Tone) -> NSColor {
        switch tone {
        case .lit: return NSColor(LoopLook.lime).withAlphaComponent(0.55)
        case .chosen: return NSColor(LoopLook.sky).withAlphaComponent(0.32)
        case .changed: return NSColor(LoopLook.lime).withAlphaComponent(0.2)
        case .plain: return .clear
        }
    }

    /// A drag highlights words as PDFKit does; once let go, the highlighted words start a note on the passage holding them.
    /// A click with nothing highlighted opens the notes of the passage under it, when it has any.
    override func mouseUp(with event: NSEvent) {
        super.mouseUp(with: event)
        guard let document, let onPick else { return }
        if let selection = currentSelection, let words = Self.words(selection.string), let page = selection.pages.first {
            let bounds = selection.bounds(for: page)
            let number = document.index(for: page) + 1
            if let objectId = Self.part(holding: words, near: CGPoint(x: bounds.midX, y: bounds.midY), on: page, among: candidates(on: number)) {
                onPick(objectId, words)
            }
            return
        }
        let point = convert(event.locationInWindow, from: nil)
        guard let page = page(for: point, nearest: true) else { return }
        let number = document.index(for: page) + 1
        let noted = Set(marks.filter { $0.notes > 0 || $0.closed }.map(\.objectId))
        if let objectId = Self.part(at: convert(point, to: page), on: page, number: number, among: candidates(on: number)), noted.contains(objectId) {
            onPick(objectId, nil)
        }
    }

    /// Highlighted words with their spacing made plain, or nil for none.
    static func words(_ text: String?) -> String? {
        let words = (text ?? "").split(whereSeparator: \.isWhitespace).joined(separator: " ")
        return words.isEmpty ? nil : words
    }

    /// The shortest passage that holds the highlighted words, one whose box holds the highlight first.
    static func part(holding words: String, near point: CGPoint, on page: PDFPage, among parts: [LoopReviewFileView.Part]) -> String? {
        let share = LoopNoteMark.share(point, in: page.bounds(for: .cropBox))
        let holding = parts.filter { (Self.words($0.value) ?? "").contains(words) }
        let boxed = holding.filter { $0.spot?.bbox?.contains(share) == true }
        return (boxed.isEmpty ? holding : boxed).min { ($0.value ?? "").count < ($1.value ?? "").count }?.objectId
    }

    /// Parts the page can be clicked on: every part with a box, not only those drawn.
    var parts: [LoopReviewFileView.Part] = []

    /// Parts on a page: those whose reader gave this page or slide, and those it gave none (a Word paragraph).
    private func candidates(on number: Int) -> [LoopReviewFileView.Part] {
        parts.filter { part in
            guard let at = part.spot?.page ?? part.spot?.slide else { return true }
            return at == number
        }
    }

    /// The smallest part whose box holds the point, so a sentence wins over its paragraph; failing that, one holding the line clicked.
    static func part(at point: CGPoint, on page: PDFPage, number: Int, among parts: [LoopReviewFileView.Part]) -> String? {
        let share = LoopNoteMark.share(point, in: page.bounds(for: .cropBox))
        let boxed = parts.filter { $0.spot?.bbox?.contains(share) == true }
            .min { ($0.spot?.bbox?.area ?? 0) < ($1.spot?.bbox?.area ?? 0) }
        if let boxed { return boxed.objectId }
        let line = page.selectionForLine(at: point)?.string?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        guard line.count > 3 else { return nil }
        return parts.filter { ($0.value ?? "").contains(line) }.min { ($0.value ?? "").count < ($1.value ?? "").count }?.objectId
    }
}

/// A note's pin on a page: a round badge with how many notes are open, or a tick once all are closed.
final class LoopNotePin: PDFAnnotation {
    static let size: CGFloat = 18
    private let notes: Int
    private let closed: Bool

    init(at point: CGPoint, notes: Int, closed: Bool) {
        self.notes = notes
        self.closed = closed
        super.init(bounds: CGRect(x: point.x - Self.size / 2, y: point.y - Self.size / 2, width: Self.size, height: Self.size),
                   forType: .square, withProperties: nil)
    }

    required init?(coder: NSCoder) { nil }

    override func draw(with box: PDFDisplayBox, in context: CGContext) {
        let rect = bounds.insetBy(dx: 1, dy: 1)
        context.saveGState()
        context.setShadow(offset: CGSize(width: 0, height: -1), blur: 3, color: NSColor.black.withAlphaComponent(0.35).cgColor)
        context.setFillColor((closed ? NSColor(LoopLook.lime) : NSColor(LoopLook.sky)).cgColor)
        context.fillEllipse(in: rect)
        context.restoreGState()
        let label = closed ? "\u{2713}" : notes > 9 ? "9+" : "\(notes)"
        let words = NSAttributedString(string: label, attributes: [
            .font: NSFont.systemFont(ofSize: 10, weight: .bold), .foregroundColor: NSColor.black.withAlphaComponent(0.85),
        ])
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: false)
        let size = words.size()
        words.draw(at: CGPoint(x: rect.midX - size.width / 2, y: rect.midY - size.height / 2))
        NSGraphicsContext.restoreGraphicsState()
    }
}

/// The list of what changed in a file shown as itself, folded under the file until opened.
struct LoopReviewChangedFold<Content: View>: View {
    let count: Int
    @ViewBuilder let content: () -> Content
    @State private var open = false

    var body: some View {
        VStack(spacing: 0) {
            Button { withAnimation(.spring(response: 0.4, dampingFraction: 0.88)) { open.toggle() } } label: {
                HStack(spacing: 8) {
                    Image(systemName: "chevron.right").font(.system(size: 10, weight: .semibold))
                        .rotationEffect(.degrees(open ? 90 : 0))
                    Text(count == 1 ? "1 changed passage or value" : "\(count.formatted()) changed passages and values")
                        .font(LoopLook.font(13))
                    Spacer(minLength: 0)
                }
                .foregroundStyle(LoopLook.ink2).padding(.horizontal, 28).frame(minHeight: 40).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .overlay(alignment: .top) { LoopLook.line2.frame(height: 1) }
            if open { content() }
        }
    }
}
