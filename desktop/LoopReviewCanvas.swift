// A PDF, Word document or deck in a review, shown as its pages with the
// notes on them (a Word document and a deck as Lasso lays them out as pages):
// highlighting words on a page brings up a floating Suggest edit / Comment
// bar right beside the highlight; choosing Suggest edit opens a small note
// card there pre-filled with the highlighted words; each passage with a note
// carries a pin on the page; clicking a pin opens its notes below. When a
// note is accepted the server writes the file, and the page reloads at once,
// the changed passage lit for a moment.

import AppKit
import PDFKit
import SwiftUI

/// Words highlighted on a page, with where they sit on the page and in the canvas.
struct LoopNoteSelection: Equatable {
    let words: String
    let page: Int
    /// Normalized box on the page (top-left shares 0...1), for direct highlights and pin placement.
    let box: LoopReviewFileView.Spot.Box
    /// Matching indexed part id, when a spot holds these words; nil for direct page text (such as a short heading).
    let objectId: String?
    /// Selection rect in the PDFView's top-left SwiftUI coordinates.
    let rect: CGRect
}

struct LoopReviewCanvas: View {
    @ObservedObject var model: LoopReviewModel
    let store: LoopStore
    let file: LoopReviewFileView
    let source: LoopSource
    @Binding var composing: LoopReviewPlace?
    var onRevealStrip: (() -> Void)? = nil
    let send: (LoopReviewPlace, String, String?) -> Void

    @State private var url: Result<URL, Error>?
    /// The selected part's objectId, or "thread:<id>" for a direct page highlight without an indexed objectId.
    @State private var chosen: String?
    @State private var lit: String?
    /// The words currently highlighted on the page, showing the floating Suggest edit / Comment bar.
    @State private var selection: LoopNoteSelection?
    /// Whether the floating bar has expanded into the inline suggestion / comment card.
    @State private var cardOpen = false
    @State private var cardSuggestFirst = true
    /// Incremented whenever the floating selection is dismissed or submitted, clearing the PDFView highlight.
    @State private var clearToken = 0
    /// Canvas size read from a background GeometryReader so the floating overlay never blocks PDF hits.
    @State private var canvasSize: CGSize = CGSize(width: 720, height: height)
    /// A newly submitted direct highlight (with no objectId) to open once the server answers with its thread.
    @State private var pendingDirectText: String?

    static let height: CGFloat = 560

    /// Files shown as their pages: PDFs (always, even with no indexed passages), plus Word documents and decks with parts.
    static func shows(_ file: LoopReviewFileView) -> Bool {
        if file.path.lowercased().hasSuffix(".pdf") { return true }
        return file.spots?.isEmpty == false && file.path.range(of: #"\.(docx|pptx)$"#, options: [.regularExpression, .caseInsensitive]) != nil
    }

    private var isPDF: Bool { file.path.lowercased().hasSuffix(".pdf") }
    private var isPPTX: Bool { file.path.lowercased().hasSuffix(".pptx") }
    private var kindName: String {
        isPDF ? "PDF" : isPPTX ? "deck" : "document"
    }

    private var parts: [LoopReviewFileView.Part] { file.spots ?? [] }
    private var chosenPart: LoopReviewFileView.Part? { parts.first { $0.objectId == chosen } }
    private var chosenDirectThread: LoopReviewThread? {
        guard let chosen, chosen.hasPrefix("thread:") else { return nil }
        let id = String(chosen.dropFirst("thread:".count))
        return file.threads.first { $0.id == id }
    }
    /// Direct highlight threads that have a page/slide spot but no indexed objectId.
    private var directThreads: [LoopReviewThread] {
        file.threads.filter { $0.anchor.kind == "value" && $0.position?.objectId == nil && ($0.position?.spot ?? $0.anchor.spot) != nil }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ZStack(alignment: .topLeading) {
                page
                if let selection {
                    floatingOverlay(for: selection, in: canvasSize)
                }
            }
            .frame(maxWidth: .infinity).frame(height: Self.height)
            .background(
                GeometryReader { proxy in
                    LoopLook.raise.opacity(0.4)
                        .onAppear { canvasSize = proxy.size }
                        .onChange(of: proxy.size) { canvasSize = $0 }
                }
            )
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(LoopLook.line2))
            .padding(.horizontal, 20).padding(.top, 16).padding(.bottom, 12)
            if let part = chosenPart {
                chosenStrip(part).id("canvas-strip")
            } else if let direct = chosenDirectThread {
                directStrip(direct).id("canvas-strip")
            } else if !isPPTX {
                Text(file.writable ? "Highlight any words on the page to suggest an edit. Accepting it writes the change into the \(kindName)."
                     : "Highlight words on the page to leave a note on them.")
                    .font(LoopLook.font(13)).foregroundStyle(LoopLook.ink3)
                    .padding(.horizontal, 28).padding(.bottom, 14)
            }
        }
        .task(id: file.contentHash) { load() }
        .onChange(of: file.contentHash) { _ in follow() }
        .onChange(of: file.threads.count) { _ in matchPendingDirect() }
    }

    @ViewBuilder private var page: some View {
        switch url {
        case .none:
            ProgressView().controlSize(.small).frame(maxWidth: .infinity, maxHeight: .infinity)
        case .failure(let error):
            Text(error.localizedDescription).font(LoopLook.font(13.5)).foregroundStyle(LoopLook.ink3)
                .multilineTextAlignment(.center).padding(24).frame(maxWidth: .infinity, maxHeight: .infinity)
        case .success(let url):
            LoopReviewPDFPage(url: url, version: file.contentHash ?? "", parts: parts, marks: marks,
                              clearToken: clearToken, onSelect: handleSelection, onOpenPin: openPin)
        }
    }

    @ViewBuilder
    private func floatingOverlay(for picked: LoopNoteSelection, in size: CGSize) -> some View {
        let width = max(size.width, 320)
        let height = max(size.height, Self.height)
        if cardOpen {
            let cardWidth = min(400, max(280, width - 32))
            let cardHeight: CGFloat = 230
            let left = min(max(picked.rect.midX - cardWidth / 2, 16), width - cardWidth - 16)
            let roomBelow = height - picked.rect.maxY
            let top: CGFloat = roomBelow >= cardHeight + 16
                ? picked.rect.maxY + 10
                : max(14, min(picked.rect.minY - cardHeight - 10, height - cardHeight - 14))
            LoopReviewFloatingNote(
                placeLabel: selectionLabel(picked),
                highlighted: picked.words,
                writable: file.writable,
                suggestFirst: cardSuggestFirst,
                submit: { comment, replacement in submitSelection(picked, comment: comment, replacement: replacement) },
                cancel: dismissSelection
            )
            .frame(width: cardWidth)
            .padding(.leading, left)
            .padding(.top, top)
            .transition(.scale(scale: 0.94).combined(with: .opacity))
        } else {
            let barWidth: CGFloat = file.writable ? 248 : 136
            let barHeight: CGFloat = 38
            let left = min(max(picked.rect.midX - barWidth / 2, 12), width - barWidth - 12)
            let showBelow = picked.rect.minY < 50
            let top = showBelow ? min(height - barHeight - 8, picked.rect.maxY + 8) : max(8, picked.rect.minY - barHeight - 8)
            LoopHighlightActionBar(
                writable: file.writable,
                onSuggest: {
                    withAnimation(.spring(response: 0.3, dampingFraction: 0.86)) {
                        cardSuggestFirst = true
                        cardOpen = true
                    }
                },
                onComment: {
                    withAnimation(.spring(response: 0.3, dampingFraction: 0.86)) {
                        cardSuggestFirst = false
                        cardOpen = true
                    }
                },
                onClose: dismissSelection
            )
            .padding(.leading, left)
            .padding(.top, top)
            .transition(.scale(scale: 0.9).combined(with: .opacity))
        }
    }

    private func selectionLabel(_ picked: LoopNoteSelection) -> String {
        if let objectId = picked.objectId, let part = parts.first(where: { $0.objectId == objectId }), let place = part.place {
            return place
        }
        return isPPTX ? "Slide \(picked.page)" : "Page \(picked.page)"
    }

    private func handleSelection(_ picked: LoopNoteSelection?) {
        withAnimation(.spring(response: 0.25, dampingFraction: 0.86)) {
            if let picked {
                selection = picked
                cardOpen = false
            } else if !cardOpen {
                selection = nil
            }
        }
    }

    private func dismissSelection() {
        clearToken += 1
        withAnimation(.spring(response: 0.25, dampingFraction: 0.86)) {
            cardOpen = false
            selection = nil
        }
    }

    private func submitSelection(_ picked: LoopNoteSelection, comment: String, replacement: String?) {
        let target: LoopReviewPlace
        if let objectId = picked.objectId, let part = parts.first(where: { $0.objectId == objectId }) {
            target = place(part, highlighted: picked.words)
            chosen = part.objectId
            pendingDirectText = nil
        } else {
            let placeText = isPPTX ? "Slide \(picked.page)" : "Page \(picked.page)"
            var spot: [String: Any] = isPPTX ? ["slide": picked.page] : ["page": picked.page]
            if isPDF {
                spot["bbox"] = ["x": picked.box.x, "y": picked.box.y, "width": picked.box.width, "height": picked.box.height]
            }
            let anchor: [String: Any] = [
                "kind": "value",
                "place": placeText,
                "label": picked.words,
                "value": picked.words,
                "highlighted": picked.words,
                "spot": spot,
            ]
            target = LoopReviewPlace(path: file.path, anchor: anchor, label: "\(placeText) \u{00B7} \u{201C}\(picked.words)\u{201D}", current: picked.words)
            pendingDirectText = picked.words
        }
        clearToken += 1
        withAnimation(.spring(response: 0.3, dampingFraction: 0.86)) {
            cardOpen = false
            selection = nil
        }
        send(target, comment, replacement)
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { onRevealStrip?() }
    }

    private func matchPendingDirect() {
        guard let wanted = pendingDirectText else { return }
        if let match = directThreads.last(where: { $0.anchor.value == wanted || $0.anchor.highlighted == wanted }) {
            chosen = "thread:\(match.id)"
            pendingDirectText = nil
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { onRevealStrip?() }
        }
    }

    /// The passages drawn on the pages: the chosen one, changed ones, and pins counting each one's open notes.
    private var marks: [LoopNoteMark] {
        let changed = Set((file.values ?? []).compactMap(\.objectId))
        var threadsByObject: [String: [LoopReviewThread]] = [:]
        for thread in file.threads {
            if let objectId = thread.position?.objectId {
                threadsByObject[objectId, default: []].append(thread)
            }
        }
        var result: [LoopNoteMark] = parts.compactMap { part in
            let page = part.spot?.page ?? part.spot?.slide
            let box = part.spot?.bbox
            guard (page != nil && box != nil) || part.value != nil else { return nil }
            let threads = threadsByObject[part.objectId] ?? []
            let open = threads.filter { !$0.isClosed }.count
            let tone: LoopNoteMark.Tone = part.objectId == lit ? .lit : part.objectId == chosen ? .chosen
                : changed.contains(part.objectId) ? .changed : .plain
            guard tone != .plain || !threads.isEmpty else { return nil }
            return LoopNoteMark(objectId: part.objectId, page: page, box: box, tone: tone, notes: open, closed: open == 0 && !threads.isEmpty,
                                words: box == nil ? part.value : nil)
        }
        for thread in directThreads {
            let spot = thread.position?.spot ?? thread.anchor.spot
            let page = spot?.page ?? spot?.slide
            let box = spot?.bbox
            let id = "thread:\(thread.id)"
            let open = thread.isClosed ? 0 : 1
            let tone: LoopNoteMark.Tone = id == lit ? .lit : id == chosen ? .chosen : .plain
            result.append(LoopNoteMark(objectId: id, page: page, box: box, tone: tone, notes: open, closed: thread.isClosed,
                                       words: box == nil ? (thread.current ?? thread.anchor.value) : nil))
        }
        return result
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
        place.suggestFirst = true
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

    private func directStrip(_ thread: LoopReviewThread) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                if let spotPlace = thread.place ?? thread.anchor.place {
                    Text(spotPlace).font(LoopLook.font(12.5, .medium)).foregroundStyle(LoopLook.ink2)
                }
                Text(thread.current ?? thread.anchor.value ?? thread.anchor.label ?? "")
                    .font(LoopLook.font(13.5)).foregroundStyle(LoopLook.ink)
                    .lineLimit(3).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                Button { withAnimation(.spring(response: 0.35, dampingFraction: 0.86)) { chosen = nil; composing = nil } } label: {
                    Image(systemName: "xmark").font(.system(size: 11, weight: .semibold)).foregroundStyle(LoopLook.ink3)
                }
                .buttonStyle(.plain).help("Close this note")
            }
            .padding(.horizontal, 28).padding(.vertical, 10)
            LoopReviewPinned(model: model, store: store, file: file, threads: [thread], place: nil,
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

    /// Clicking a pinned passage or badge opens its notes below and brings them into view.
    private func openPin(_ id: String) {
        withAnimation(.spring(response: 0.35, dampingFraction: 0.86)) {
            selection = nil
            cardOpen = false
            chosen = id
            composing = nil
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { onRevealStrip?() }
    }

    /// After the file is written, the chosen passage is the one its note now sits on, lit for a moment.
    private func follow() {
        guard let chosen else { return }
        if chosen.hasPrefix("thread:") {
            lit = chosen
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.4) {
                withAnimation(.easeOut(duration: 0.4)) { if lit == chosen { lit = nil } }
            }
            return
        }
        guard !parts.contains(where: { $0.objectId == chosen }) else { return }
        let moved = file.threads.first { $0.anchor.objectId == chosen }?.position?.objectId
        self.chosen = moved
        lit = moved
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.4) {
            withAnimation(.easeOut(duration: 0.4)) { if lit == moved { lit = nil } }
        }
    }
}

/// The floating pill shown right above or below highlighted words on a page.
private struct LoopHighlightActionBar: View {
    let writable: Bool
    let onSuggest: () -> Void
    let onComment: () -> Void
    let onClose: () -> Void

    var body: some View {
        HStack(spacing: 6) {
            if writable {
                Button(action: onSuggest) {
                    HStack(spacing: 5) {
                        Image(systemName: "pencil").font(.system(size: 11, weight: .semibold))
                        Text("Suggest edit").font(LoopLook.font(12.5, .medium))
                    }
                    .foregroundStyle(LoopLook.onSky)
                    .padding(.horizontal, 11).frame(height: 28)
                    .background(Capsule().fill(LoopLook.sky))
                    .contentShape(Capsule())
                }
                .buttonStyle(.plain)
            }
            Button(action: onComment) {
                HStack(spacing: 5) {
                    Image(systemName: "bubble.left").font(.system(size: 11, weight: .medium))
                    Text("Comment").font(LoopLook.font(12.5, .medium))
                }
                .foregroundStyle(writable ? LoopLook.ink : LoopLook.onSky)
                .padding(.horizontal, 10).frame(height: 28)
                .background(Capsule().fill(writable ? LoopLook.raise : LoopLook.sky))
                .contentShape(Capsule())
            }
            .buttonStyle(.plain)
            Button(action: onClose) {
                Image(systemName: "xmark").font(.system(size: 10, weight: .semibold)).foregroundStyle(LoopLook.ink3)
                    .frame(width: 24, height: 24).contentShape(Circle())
            }
            .buttonStyle(.plain)
        }
        .padding(.horizontal, 7).padding(.vertical, 5)
        .background(Capsule().fill(LoopLook.lift))
        .overlay(Capsule().strokeBorder(LoopLook.line, lineWidth: 1))
        .shadow(color: Color.black.opacity(0.28), radius: 14, y: 5)
    }
}

/// Floating card right on the page for editing or commenting on highlighted words.
private struct LoopReviewFloatingNote: View {
    let placeLabel: String
    let highlighted: String
    let writable: Bool
    let suggestFirst: Bool
    let submit: (String, String?) -> Void
    let cancel: () -> Void

    @State private var replacement: String = ""
    @State private var note: String = ""
    @State private var suggesting: Bool = true
    @FocusState private var replacementFocused: Bool
    @FocusState private var noteFocused: Bool

    private var prompt: Bool { LoopReviewWords.isPrompt(note) }
    private var hasNote: Bool { !note.trimmingCharacters(in: .whitespacesAndNewlines).filter { $0 != "\\" }.isEmpty }
    private var hasEdit: Bool { suggesting && !prompt && replacement != highlighted && !replacement.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    private var ready: Bool { hasNote || hasEdit }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(placeLabel).font(LoopLook.font(12, .medium)).foregroundStyle(LoopLook.sky)
                Text("\u{201C}\(highlighted)\u{201D}").font(LoopLook.font(12)).foregroundStyle(LoopLook.ink2).lineLimit(1)
                Spacer(minLength: 4)
                Button(action: cancel) {
                    Image(systemName: "xmark").font(.system(size: 10.5, weight: .semibold)).foregroundStyle(LoopLook.ink3)
                }
                .buttonStyle(.plain)
            }
            if suggesting && !prompt {
                VStack(alignment: .leading, spacing: 5) {
                    Text("Change to").font(LoopLook.font(11.5)).foregroundStyle(LoopLook.ink3)
                    TextField("", text: $replacement, axis: .vertical)
                        .textFieldStyle(.plain)
                        .font(LoopLook.font(13.5)).foregroundStyle(LoopLook.ink)
                        .lineLimit(1...4)
                        .focused($replacementFocused)
                        .onSubmit(sendNow)
                        .padding(.horizontal, 10).padding(.vertical, 8)
                        .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(LoopLook.lime.opacity(0.08)))
                        .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous)
                            .strokeBorder(replacementFocused ? LoopLook.sky.opacity(0.75) : LoopLook.line, lineWidth: replacementFocused ? 1.5 : 1))
                }
            }
            HStack(alignment: .top, spacing: 6) {
                if prompt {
                    Image(systemName: "sparkles").font(.system(size: 11.5, weight: .medium)).foregroundStyle(LoopLook.sky).padding(.top, 2)
                }
                TextField(suggesting ? "Add a note (optional), or \\ to ask ChatGPT" : "Leave a comment, or \\ to ask ChatGPT",
                          text: $note, axis: .vertical)
                    .textFieldStyle(.plain)
                    .font(LoopLook.font(13)).foregroundStyle(LoopLook.ink)
                    .lineLimit(1...3)
                    .focused($noteFocused)
                    .onSubmit(sendNow)
            }
            .padding(.horizontal, 10).padding(.vertical, 8)
            .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(LoopLook.page.opacity(0.6)))
            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous)
                .strokeBorder(noteFocused ? LoopLook.sky.opacity(0.75) : LoopLook.line, lineWidth: noteFocused ? 1.5 : 1))
            HStack(spacing: 8) {
                if !prompt {
                    Button {
                        if !suggesting && replacement.isEmpty { replacement = highlighted }
                        withAnimation(.spring(response: 0.25, dampingFraction: 0.85)) { suggesting.toggle() }
                    } label: {
                        HStack(spacing: 6) {
                            LoopReviewCheckbox(on: suggesting)
                            Text("Suggest edit").font(LoopLook.font(12)).foregroundStyle(LoopLook.ink2)
                        }
                    }
                    .buttonStyle(.plain)
                }
                Spacer(minLength: 4)
                LoopReviewQuietButton(title: "Cancel", action: cancel)
                LoopReviewFilledButton(
                    title: prompt ? "Ask ChatGPT" : suggesting ? "Suggest" : "Comment",
                    systemImage: prompt ? "sparkles" : nil,
                    enabled: ready,
                    action: sendNow
                )
            }
        }
        .padding(14)
        .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(LoopLook.lift))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(LoopLook.line, lineWidth: 1))
        .shadow(color: Color.black.opacity(0.35), radius: 18, y: 8)
        .onAppear {
            replacement = highlighted
            suggesting = suggestFirst
            DispatchQueue.main.async {
                if suggestFirst { replacementFocused = true } else { noteFocused = true }
            }
        }
    }

    private func sendNow() {
        guard ready else { return }
        let trimmed = note.trimmingCharacters(in: .whitespacesAndNewlines)
        submit(trimmed.isEmpty ? "Suggested edit" : trimmed, suggesting && !prompt ? replacement : nil)
    }
}

struct LoopReviewPDFPage: NSViewRepresentable {
    let url: URL
    /// The file's content hash: a new one reads the PDF again.
    let version: String
    let parts: [LoopReviewFileView.Part]
    let marks: [LoopNoteMark]
    let clearToken: Int
    let onSelect: (LoopNoteSelection?) -> Void
    let onOpenPin: (String) -> Void

    func makeNSView(context: Context) -> LoopNotePDFView {
        let view = LoopNotePDFView()
        view.autoScales = true
        view.displayMode = .singlePageContinuous
        view.backgroundColor = .clear
        return view
    }

    func updateNSView(_ view: LoopNotePDFView, context: Context) {
        view.onSelect = onSelect
        view.onOpenPin = onOpenPin
        view.parts = parts
        view.show(url: url, version: version, marks: marks)
        view.applyClear(token: clearToken)
    }
}

final class LoopNotePDFView: PDFView {
    var onSelect: ((LoopNoteSelection?) -> Void)?
    var onOpenPin: ((String) -> Void)?
    private var version = ""
    private var marks: [LoopNoteMark] = []
    private var drawn: [(PDFPage, PDFAnnotation)] = []
    /// Rendered page rects of each noted mark (including its pin badge) for accurate clicking and Retina overlay drawing.
    private var pinTargets: [(objectId: String, pageIndex: Int, rect: CGRect, pinPoint: CGPoint, pinRect: CGRect, notes: Int, closed: Bool)] = []
    private var scrollObserver: NSObjectProtocol?
    private var viewObservers: [NSObjectProtocol] = []
    private var lastScrollOrigin: NSPoint = .zero
    private var lastClearToken = 0
    private var dragStart: (page: PDFPage, point: NSPoint, viewPoint: NSPoint)?
    private var initialSelection: PDFSelection?
    private var tracking: NSTrackingArea?

    private lazy var pinOverlay: LoopNotePinOverlay = {
        let overlay = LoopNotePinOverlay(frame: bounds)
        overlay.pdfView = self
        overlay.autoresizingMask = [.width, .height]
        addSubview(overlay, positioned: .above, relativeTo: nil)
        return overlay
    }()

    deinit {
        if let scrollObserver { NotificationCenter.default.removeObserver(scrollObserver) }
        for observer in viewObservers { NotificationCenter.default.removeObserver(observer) }
    }

    override func layout() {
        super.layout()
        pinOverlay.frame = bounds
        pinOverlay.needsDisplay = true
    }

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    /// Route clicks and drags on the page to this view rather than PDFView's internal document view,
    /// which otherwise consumes mouseUp inside its own tracking loop. Keep scrollbars working natively.
    override func hitTest(_ point: NSPoint) -> NSView? {
        let hit = super.hitTest(point)
        guard let hit else { return nil }
        var candidate: NSView? = hit
        while let view = candidate, view !== self {
            if view is NSScroller { return hit }
            candidate = view.superview
        }
        return self
    }

    override func scrollWheel(with event: NSEvent) {
        if let scroll = documentView?.enclosingScrollView { scroll.scrollWheel(with: event) }
        else { super.scrollWheel(with: event) }
        pinOverlay.needsDisplay = true
    }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let tracking { removeTrackingArea(tracking) }
        let area = NSTrackingArea(rect: .zero, options: [.mouseMoved, .cursorUpdate, .activeInKeyWindow, .inVisibleRect],
                                  owner: self, userInfo: nil)
        addTrackingArea(area)
        tracking = area
    }

    override func mouseMoved(with event: NSEvent) {
        updateCursor(for: event)
    }

    override func cursorUpdate(with event: NSEvent) {
        updateCursor(for: event)
    }

    private func updateCursor(for event: NSEvent) {
        let point = convert(event.locationInWindow, from: nil)
        guard let page = page(for: point, nearest: false), let document else { NSCursor.arrow.set(); return }
        let pagePoint = convert(point, to: page)
        let pageIndex = document.index(for: page)
        let hitRadius = LoopNotePinOverlay.size / 2 + 4
        if pinTargets.contains(where: { $0.pageIndex == pageIndex && hypot(convert($0.pinPoint, from: page).x - point.x, convert($0.pinPoint, from: page).y - point.y) <= hitRadius }) {
            NSCursor.pointingHand.set()
            return
        }
        if page.selectionForWord(at: pagePoint)?.string?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false {
            NSCursor.iBeam.set()
        } else {
            NSCursor.arrow.set()
        }
    }

    func applyClear(token: Int) {
        guard token != lastClearToken else { return }
        lastClearToken = token
        clearHighlight()
    }

    private func clearHighlight() {
        clearSelection()
        highlightedSelections = nil
    }

    private func setHighlight(_ selection: PDFSelection?) {
        selection?.color = NSColor(LoopLook.sky).withAlphaComponent(0.35)
        setCurrentSelection(selection, animate: false)
        highlightedSelections = selection.map { [$0] }
    }

    private var loadingVersion: String?

    func show(url: URL, version: String, marks: [LoopNoteMark]) {
        if version != self.version || (document == nil && loadingVersion != version) {
            let place = currentPage.flatMap { document?.index(for: $0) }
            self.version = version
            self.loadingVersion = version
            self.marks = marks
            drawn = []
            pinTargets = []
            found = [:]
            clearHighlight()
            DispatchQueue.global(qos: .userInitiated).async { [weak self] in
                let loaded = PDFDocument(url: url)
                DispatchQueue.main.async {
                    guard let self, self.version == version else { return }
                    self.loadingVersion = nil
                    self.document = loaded
                    if let place, let page = loaded?.page(at: place) { self.go(to: page) }
                    self.watchScroll()
                    self.redraw()
                }
            }
            return
        }
        guard marks != self.marks else { return }
        self.marks = marks
        if document != nil { redraw() }
    }

    private func watchScroll() {
        if let scrollObserver { NotificationCenter.default.removeObserver(scrollObserver); self.scrollObserver = nil }
        if viewObservers.isEmpty {
            let center = NotificationCenter.default
            for name in [Notification.Name.PDFViewScaleChanged, Notification.Name.PDFViewPageChanged, Notification.Name.PDFViewVisiblePagesChanged] {
                viewObservers.append(center.addObserver(forName: name, object: self, queue: .main) { [weak self] _ in
                    self?.pinOverlay.needsDisplay = true
                })
            }
        }
        guard let clipView = documentView?.enclosingScrollView?.contentView else { return }
        lastScrollOrigin = clipView.bounds.origin
        clipView.postsBoundsChangedNotifications = true
        scrollObserver = NotificationCenter.default.addObserver(forName: NSView.boundsDidChangeNotification, object: clipView, queue: .main) { [weak self] _ in
            guard let self else { return }
            self.pinOverlay.needsDisplay = true
            guard self.dragStart == nil else { return }
            let origin = clipView.bounds.origin
            guard abs(origin.y - self.lastScrollOrigin.y) > 2 || abs(origin.x - self.lastScrollOrigin.x) > 2 else { return }
            self.lastScrollOrigin = origin
            self.onSelect?(nil)
        }
    }

    private func redraw() {
        for (page, annotation) in drawn { page.removeAnnotation(annotation) }
        drawn = []
        pinTargets = []
        guard let document else { pinOverlay.needsDisplay = true; return }
        for mark in marks {
            guard let (page, rect) = place(of: mark, in: document) else { continue }
            if mark.tone != .plain {
                let wash = PDFAnnotation(bounds: rect.insetBy(dx: -1.5, dy: -1.5), forType: .highlight, withProperties: nil)
                wash.color = Self.wash(mark.tone)
                add(wash, to: page)
            }
            if mark.notes > 0 || mark.closed {
                let pinPoint = CGPoint(x: rect.maxX + 2, y: rect.maxY + 2)
                let half = LoopNotePinOverlay.size / 2
                let pinRect = CGRect(x: pinPoint.x - half - 4, y: pinPoint.y - half - 4,
                                     width: LoopNotePinOverlay.size + 8, height: LoopNotePinOverlay.size + 8)
                pinTargets.append((objectId: mark.objectId, pageIndex: document.index(for: page), rect: rect,
                                   pinPoint: pinPoint, pinRect: pinRect, notes: mark.notes, closed: mark.closed))
            }
        }
        _ = pinOverlay
        pinOverlay.frame = bounds
        pinOverlay.needsDisplay = true
    }

    /// Draws all visible note badges in native Retina resolution rather than PDFKit's 1x annotation cache.
    fileprivate func drawPins(in context: CGContext) {
        guard let document, !pinTargets.isEmpty else { return }
        context.saveGState()
        if let clip = documentView?.enclosingScrollView?.contentView {
            context.clip(to: convert(clip.bounds, from: clip))
        }
        let visible = Set(visiblePages.map { document.index(for: $0) })
        let size = LoopNotePinOverlay.size
        for target in pinTargets where visible.contains(target.pageIndex) {
            guard let page = document.page(at: target.pageIndex) else { continue }
            let center = convert(target.pinPoint, from: page)
            let rect = CGRect(x: center.x - size / 2, y: center.y - size / 2, width: size, height: size)
            context.saveGState()
            context.setAllowsAntialiasing(true)
            context.setShouldAntialias(true)
            context.setShadow(offset: CGSize(width: 0, height: -1), blur: 4, color: NSColor.black.withAlphaComponent(0.28).cgColor)
            context.setFillColor((target.closed ? NSColor(LoopLook.lime) : NSColor(LoopLook.sky)).cgColor)
            context.fillEllipse(in: rect)
            context.restoreGState()
            context.saveGState()
            context.setStrokeColor(NSColor.black.withAlphaComponent(0.12).cgColor)
            context.setLineWidth(0.75)
            context.strokeEllipse(in: rect.insetBy(dx: 0.375, dy: 0.375))
            if target.closed {
                let path = CGMutablePath()
                path.move(to: CGPoint(x: rect.minX + size * 0.28, y: rect.midY - size * 0.02))
                path.addLine(to: CGPoint(x: rect.minX + size * 0.44, y: rect.minY + size * 0.31))
                path.addLine(to: CGPoint(x: rect.minX + size * 0.73, y: rect.minY + size * 0.68))
                context.addPath(path)
                context.setStrokeColor(NSColor.black.withAlphaComponent(0.85).cgColor)
                context.setLineWidth(1.9)
                context.setLineCap(.round)
                context.setLineJoin(.round)
                context.strokePath()
            } else {
                let label = target.notes > 9 ? "9+" : "\(target.notes)"
                let words = NSAttributedString(string: label, attributes: [
                    .font: NSFont.systemFont(ofSize: 10.5, weight: .bold),
                    .foregroundColor: NSColor.black.withAlphaComponent(0.86),
                ])
                let textSize = words.size()
                words.draw(at: CGPoint(x: rect.midX - textSize.width / 2, y: rect.midY - textSize.height / 2 + 0.25))
            }
            context.restoreGState()
        }
        context.restoreGState()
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
        guard opening.count >= 2 else { return nil }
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

    /// Dragging highlights words directly on the PDF; double-clicking picks a word, triple-clicking a line.
    /// Letting go brings up the floating Suggest edit bar right beside the highlight; a plain click opens a pin.
    override func mouseDown(with event: NSEvent) {
        window?.makeFirstResponder(self)
        guard document != nil else { return }
        let point = convert(event.locationInWindow, from: nil)
        guard let page = page(for: point, nearest: true) else {
            clearHighlight()
            onSelect?(nil)
            return
        }
        let pagePoint = convert(point, to: page)
        dragStart = (page, pagePoint, point)
        switch event.clickCount {
        case 3...:
            initialSelection = page.selectionForLine(at: pagePoint)
            setHighlight(initialSelection)
        case 2:
            initialSelection = page.selectionForWord(at: pagePoint)
            setHighlight(initialSelection)
        default:
            initialSelection = nil
            clearHighlight()
            onSelect?(nil)
        }
    }

    override func mouseDragged(with event: NSEvent) {
        guard let start = dragStart, let document else { return }
        _ = documentView?.autoscroll(with: event)
        let point = convert(event.locationInWindow, from: nil)
        guard let endPage = page(for: point, nearest: true) else { return }
        let endPoint = convert(point, to: endPage)
        let dragged = document.selection(from: start.page, at: start.point, to: endPage, at: endPoint)
        if let initial = initialSelection, let dragged { dragged.add(initial) }
        setHighlight(dragged ?? initialSelection)
    }

    override func mouseUp(with event: NSEvent) {
        let start = dragStart
        dragStart = nil
        initialSelection = nil
        guard let document else { return }
        if let selection = currentSelection, let words = LoopReviewHighlight.words(selection.string), let page = selection.pages.first {
            let lineRect = selection.selectionsByLine().map { $0.bounds(for: page) }.filter { !$0.isEmpty }.reduce(CGRect.null) { $0.union($1) }
            let pageRect = lineRect.isNull ? selection.bounds(for: page) : lineRect
            let crop = page.bounds(for: .cropBox)
            if let normBox = LoopReviewFileView.Spot.Box.from(pageRect, in: crop) {
                let viewRect = convert(pageRect, from: page)
                let top = isFlipped ? viewRect.minY : bounds.height - viewRect.maxY
                let overlayRect = CGRect(x: viewRect.minX, y: top, width: viewRect.width, height: viewRect.height)
                let number = document.index(for: page) + 1
                let objectId = Self.part(holding: words, near: CGPoint(x: pageRect.midX, y: pageRect.midY),
                                         on: page, among: candidates(on: number))
                onSelect?(LoopNoteSelection(words: words, page: number, box: normBox, objectId: objectId, rect: overlayRect))
                return
            }
        }
        clearHighlight()
        onSelect?(nil)
        guard start != nil else { return }
        let point = convert(event.locationInWindow, from: nil)
        guard let page = page(for: point, nearest: true) else { return }
        let pagePoint = convert(point, to: page)
        let pageIndex = document.index(for: page)
        let hitRadius = LoopNotePinOverlay.size / 2 + 4
        if let target = pinTargets.first(where: {
            $0.pageIndex == pageIndex
                && (hypot(convert($0.pinPoint, from: page).x - point.x, convert($0.pinPoint, from: page).y - point.y) <= hitRadius
                    || $0.rect.contains(pagePoint))
        }) {
            onOpenPin?(target.objectId)
            return
        }
        let number = pageIndex + 1
        let noted = Set(marks.filter { $0.notes > 0 || $0.closed }.map(\.objectId))
        if let objectId = Self.part(at: pagePoint, on: page, number: number, among: candidates(on: number)), noted.contains(objectId) {
            onOpenPin?(objectId)
        }
    }

    /// Highlighted words with their spacing made plain, or nil for none.
    static func words(_ text: String?) -> String? { LoopReviewHighlight.words(text) }

    /// The shortest passage that holds the highlighted words, one whose box holds the highlight first.
    static func part(holding words: String, near point: CGPoint, on page: PDFPage, among parts: [LoopReviewFileView.Part]) -> String? {
        let share = LoopNoteMark.share(point, in: page.bounds(for: .cropBox))
        let holding = parts.filter { $0.editable != false && LoopReviewHighlight.contains($0.value, words) }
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
        return parts.filter { LoopReviewHighlight.contains($0.value, line) }.min { ($0.value ?? "").count < ($1.value ?? "").count }?.objectId
    }
}

/// Transparent Retina-resolution overlay that renders note pin badges sharply over the PDFView.
private final class LoopNotePinOverlay: NSView {
    static let size: CGFloat = 19
    weak var pdfView: LoopNotePDFView?

    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    override func draw(_ dirtyRect: NSRect) {
        guard let context = NSGraphicsContext.current?.cgContext else { return }
        pdfView?.drawPins(in: context)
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
