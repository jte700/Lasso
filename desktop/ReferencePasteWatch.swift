// Linked words keep their sources through copy and paste. When the clipboard
// changes while a document with linked words is in front, the copied text is
// read against that document's links (ReferenceClipboard.carried); a ⌘V of
// that same clipboard into any app, the same document included, links the
// pasted words to the same sources, drawn as pills there like any Tab. Copies
// from documents with no links are never read, nor concealed ones.

import Cocoa
import ApplicationServices

final class ReferencePasteWatch {
    static let shared = ReferencePasteWatch()

    struct Copied {
        let text: String
        let carried: [CarriedReference]
        let changeCount: Int
        let at: Date
    }

    private var lastChange = NSPasteboard.general.changeCount
    private(set) var copied: Copied?
    private var timer: Timer?
    private var monitor: Any?
    /// When ⌘C or ⌘X was last pressed, which is when a cut took its words out.
    private var copyKeyAt: Date?
    /// The clipboard change whose copy is being read, and when a ⌘V came meanwhile.
    private var reading: Int?
    private var pasteWaiting: Date?

    /// A copy is pasted with its links for this long after it was made.
    private static let copyLife: TimeInterval = 6 * 60 * 60

    func start() {
        guard timer == nil else { return }
        timer = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] _ in self?.poll() }
        timer?.tolerance = 0.2
        monitor = NSEvent.addGlobalMonitorForEvents(matching: [.keyDown]) { [weak self] event in
            let flags = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
            guard flags.contains(.command), !flags.contains(.control),
                  event.cgEvent?.getIntegerValueField(.eventSourceUserData) != SyntheticKeyboard.marker else { return }
            switch event.charactersIgnoringModifiers?.lowercased() ?? "" {
            case "c", "x":
                self?.copyKeyAt = Date()
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.12) { self?.poll() }
            case "v":
                self?.pasted()
            default:
                break
            }
        }
    }

    // MARK: Copies

    private func poll() {
        let board = NSPasteboard.general
        let change = board.changeCount
        guard change != lastChange else { return }
        // Lasso is borrowing the clipboard or putting it back: look again once it has.
        if ClipboardWrites.isWriting { return }
        lastChange = change
        if let kind = ClipboardWrites.kind(of: change) {
            // The person's own copy, put back after an insertion, keeps its links.
            if kind == .restored, let copied, board.string(forType: .string) == copied.text {
                self.copied = Copied(text: copied.text, carried: copied.carried, changeCount: change, at: copied.at)
            }
            return
        }
        copied = nil
        reading = nil
        pasteWaiting = nil
        let began = copyKeyAt.flatMap { Date().timeIntervalSince($0) < 2 ? $0 : nil } ?? Date()
        copyKeyAt = nil
        let concealed = NSPasteboard.PasteboardType("org.nspasteboard.ConcealedType")
        guard let front = NSWorkspace.shared.frontmostApplication, let bundle = front.bundleIdentifier,
              front.processIdentifier != ProcessInfo.processInfo.processIdentifier,
              DependencyHighlighter.shared.mayHoldLinks(bundleIdentifier: bundle),
              AccessibilityWork.mayRead(pid: front.processIdentifier),
              !(board.types ?? []).contains(concealed),
              let text = board.string(forType: .string), text.utf16.count <= ReferenceClipboard.longestCopy
        else { return }
        reading = change
        DependencyHighlighter.shared.linksCopied(in: text, since: began) { [weak self] carried in
            guard let self, self.reading == change else { return }
            self.reading = nil
            let waiting = self.pasteWaiting
            self.pasteWaiting = nil
            guard !carried.isEmpty, NSPasteboard.general.changeCount == change else { return }
            self.copied = Copied(text: text, carried: carried, changeCount: change, at: Date())
            if let waiting { self.linkPaste(after: max(0, Self.pasteSettle - Date().timeIntervalSince(waiting))) }
        }
    }

    // MARK: Pastes

    /// How long a host takes to show what was pasted.
    private static let pasteSettle: TimeInterval = 0.35

    private func pasted() {
        guard let front = NSWorkspace.shared.frontmostApplication,
              front.processIdentifier != ProcessInfo.processInfo.processIdentifier,
              AccessibilityWork.mayRead(pid: front.processIdentifier) else { return }
        // A paste straight after the copy waits for the copy to be read.
        if NSPasteboard.general.changeCount != lastChange { poll() }
        if let reading, reading == NSPasteboard.general.changeCount {
            pasteWaiting = Date()
            return
        }
        linkPaste(after: Self.pasteSettle)
    }

    private func linkPaste(after delay: TimeInterval) {
        guard let copied, NSPasteboard.general.changeCount == copied.changeCount,
              Date().timeIntervalSince(copied.at) < Self.copyLife else { return }
        // The host inserts the words after the key; read them once it has.
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) {
            DependencyHighlighter.shared.linkPasted(copied.text, carrying: copied.carried)
        }
    }
}

extension DependencyHighlighter {
    /// How long a link whose words left its document can still be carried by a cut.
    static let goneMemory: TimeInterval = 15
    /// A link whose words were gone this long before the copy was not cut by it.
    static let goneBeforeCopy: TimeInterval = 1.5

    /// Whether the app has links a copy in it could hold, those a cut just took included.
    func mayHoldLinks(bundleIdentifier: String) -> Bool {
        store.hasReferences(bundleIdentifier: bundleIdentifier)
            || recentlyGone.contains { $0.reference.hostBundleIdentifier == bundleIdentifier }
    }

    func noteGone(_ reference: DependencyReference, missingSince: Date) {
        let now = Date()
        recentlyGone.removeAll { now.timeIntervalSince($0.missingSince) > Self.goneMemory || $0.reference.id == reference.id }
        recentlyGone.append((reference, missingSince))
    }

    /// The links a copy just made in the app in front holds. `began` is when it
    /// was made: a link whose words had left the document before then is not
    /// one the copy took. Calls back on the main thread.
    func linksCopied(in text: String, since began: Date, completion: @escaping ([CarriedReference]) -> Void) {
        AccessibilityWork.backgroundQueue.async { [reader] in
            let context = reader.focusedContext()
            let document = context.flatMap { reader.adapter.documentText($0) }
            let selection = context.flatMap { reader.adapter.selectedTextRange($0.element) }
                .flatMap { $0.location >= 0 && $0.length > 0 ? $0.location..<($0.location + $0.length) : nil }
            DispatchQueue.main.async { [weak self] in
                guard let self, let context else { completion([]); return }
                let earliest = began.addingTimeInterval(-Self.goneBeforeCopy)
                let present = self.store.references(forContext: context.documentContext,
                                                    bundleIdentifier: context.bundleIdentifier)
                    .filter { (self.missingSince[$0.id] ?? earliest) >= earliest }
                let gone = self.recentlyGone.filter {
                    $0.reference.documentContext == context.documentContext
                        && $0.reference.hostBundleIdentifier == context.bundleIdentifier
                        && $0.missingSince >= earliest
                        && !present.contains($0.reference)
                }.map { $0.reference }
                // A long document takes a moment to search; the main thread does not wait for it.
                DispatchQueue.global(qos: .userInitiated).async {
                    let carried = ReferenceClipboard.carried(copied: text, document: document, selection: selection,
                                                             references: present + gone)
                    DispatchQueue.main.async { completion(carried) }
                }
            }
        }
    }

    /// Links the words just pasted at the caret of the app in front to the
    /// sources they were copied with. Reads once more a moment later when the
    /// host has not shown the pasted words yet.
    func linkPasted(_ text: String, carrying carried: [CarriedReference], again: Bool = true) {
        let copied = Array(text.utf16)
        AccessibilityWork.backgroundQueue.async { [reader] in
            let caret = AccessibilityReader.focusedContext(extending: copied.count + 64)
            let host = reader.focusedContext()
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                let window = caret.map { Array($0.text.utf16) } ?? []
                guard let caret, let host, CFEqual(caret.element, host.element),
                      let pasted = ReferenceClipboard.pastedRange(of: copied, in: window, caret: caret.cursor) else {
                    if again {
                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.65) { [weak self] in
                            self?.linkPasted(text, carrying: carried, again: false)
                        }
                    }
                    return
                }
                let existing = self.store.references(forContext: host.documentContext,
                                                     bundleIdentifier: host.bundleIdentifier)
                let windowStart = max(0, caret.windowStart)
                for (item, range) in ReferenceClipboard.placed(carried, copied: copied, pasted: pasted, in: window) {
                    let source = item.reference
                    // Words already linked there, as a cut put back where it came from, keep their link.
                    guard !ReferenceClipboard.alreadyLinked(range, to: source.objectId, among: existing,
                                                            in: window, windowStart: windowStart),
                          let anchor = TextAnchor.make(in: window, range: range, documentOffset: windowStart) else { continue }
                    self.storeVerifiedInsertion(
                        id: "ref_" + UUID().uuidString.prefix(8), objectId: source.objectId, versionId: source.versionId,
                        snapshotId: source.snapshotId, projectId: source.projectId, label: source.label,
                        valueText: source.valueText, sourcePath: source.sourcePath, sourceLocation: source.sourceLocation,
                        anchor: anchor, context: host, videoTime: source.videoTime, shareToken: source.shareToken,
                        alternatives: source.alternatives)
                }
            }
        }
    }
}
