// The comment box at the foot of the open review, after the inbox clip's reply
// card: two tabs, Comment and Ask ChatGPT, over the field, and below it which
// file the words go on, ⌘↵ and Send. A comment goes on the open file as a
// whole; Ask ChatGPT hands the words to the AI writer, as a comment starting
// with a backslash always has. C, or Request a Change on a file, puts the
// cursor here. Comments on one line, cell or passage still start from the +
// beside it.

import SwiftUI

struct LoopReviewReplyBox: View {
    @ObservedObject var model: LoopReviewModel
    let file: LoopReview.File
    /// Whether Lasso writes this kind of file, so ChatGPT makes the change rather than suggesting it.
    let writable: Bool

    enum Mode: String, CaseIterable, Identifiable {
        case comment, ask
        var id: String { rawValue }
        var title: String { self == .comment ? "Comment" : "Ask ChatGPT" }
    }

    @State private var mode: Mode = .comment
    @State private var text = ""
    @FocusState private var focused: Bool

    /// A comment starting with a backslash goes to ChatGPT, whichever tab is chosen.
    private var asking: Bool { mode == .ask || LoopReviewWords.isPrompt(text) }
    private var ready: Bool { !text.trimmingCharacters(in: .whitespacesAndNewlines).filter { $0 != "\\" }.isEmpty }

    private var placeholder: String {
        if mode == .ask { return writable ? "Ask ChatGPT to change \(file.name)" : "Ask ChatGPT for a suggestion on \(file.name)" }
        return "Comment on \(file.name)"
    }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 12, style: .continuous)
        VStack(alignment: .leading, spacing: 0) {
            tabs.padding(.horizontal, 8).padding(.top, 8)
            TextField("", text: $text, prompt: Text(placeholder).foregroundColor(LoopLook.ink3), axis: .vertical)
                .textFieldStyle(.plain).font(LoopReviewStyle.font(13)).foregroundStyle(LoopLook.ink)
                .lineLimit(1...6)
                .focused($focused)
                .onSubmit(send)
                .padding(.horizontal, 12).padding(.top, 10).padding(.bottom, 6)
                .frame(minHeight: 40, alignment: .topLeading)
            HStack(spacing: 6) {
                if asking {
                    Image(systemName: "sparkles").font(.system(size: 10.5, weight: .medium)).foregroundStyle(LoopLook.sky)
                }
                Text(asking ? (writable ? "ChatGPT makes the change and says so here" : "ChatGPT writes a suggestion here") : "On the whole file")
                    .font(LoopReviewStyle.font(12)).foregroundStyle(LoopLook.ink3).lineLimit(1)
                Spacer(minLength: 8)
                LoopReviewKeycap(key: "\u{2318}")
                LoopReviewKeycap(key: "\u{21A9}")
                sendButton
            }
            .padding(.leading, 12).padding(.trailing, 8).padding(.bottom, 8)
        }
        .background(shape.fill(LoopLook.page.opacity(0.32)))
        .overlay(shape.strokeBorder(focused ? LoopLook.sky.opacity(0.45) : LoopReviewStyle.edge, lineWidth: 1))
        .animation(.easeOut(duration: 0.15), value: focused)
        .animation(.spring(response: 0.3, dampingFraction: 0.85), value: asking)
        .onChange(of: model.composeFor) { _ in focusIfAsked() }
        .onAppear(perform: focusIfAsked)
        .background(sendShortcut)
    }

    /// The two tabs, the chosen one darker than their track, as the clip's Reply and Internal note.
    private var tabs: some View {
        HStack(spacing: 2) {
            ForEach(Mode.allCases) { choice in
                let chosen = choice == mode
                Button { mode = choice; focused = true } label: {
                    HStack(spacing: 5) {
                        if choice == .ask { Image(systemName: "sparkles").font(.system(size: 10, weight: .medium)) }
                        Text(choice.title).font(LoopReviewStyle.font(12.5, chosen ? .medium : .regular))
                    }
                    .foregroundStyle(chosen ? LoopLook.ink : LoopLook.ink3)
                    .padding(.horizontal, 10).frame(height: 24)
                    .background(RoundedRectangle(cornerRadius: 6, style: .continuous).fill(chosen ? LoopLook.page : .clear))
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .help(choice == .ask ? "Have ChatGPT make a change to this file, or start a comment with \\" : "Leave a comment on this file")
            }
        }
        .padding(3)
        .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(LoopLook.raise))
        .animation(.spring(response: 0.3, dampingFraction: 0.86), value: mode)
    }

    private var sendButton: some View {
        Button(action: send) {
            HStack(spacing: 5) {
                Image(systemName: asking ? "sparkles" : "paperplane").font(.system(size: 10.5, weight: .medium))
                Text(asking ? "Ask" : "Send").font(LoopReviewStyle.font(12.5, .medium))
            }
            .foregroundStyle(ready ? LoopReviewStyle.onPrimary : LoopLook.ink3)
            .padding(.horizontal, 11).frame(height: 26)
            .background(RoundedRectangle(cornerRadius: 7, style: .continuous).fill(ready ? LoopReviewStyle.primary : LoopLook.raise))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!ready)
        .animation(.easeOut(duration: 0.15), value: ready)
        .help(asking ? "Ask ChatGPT (\u{2318}\u{21A9})" : "Comment (\u{2318}\u{21A9})")
    }

    /// ⌘↵ sends from anywhere in the box, as Return does.
    private var sendShortcut: some View {
        Button("", action: send).keyboardShortcut(.return, modifiers: .command).opacity(0).allowsHitTesting(false)
    }

    /// C, or Request a Change on this file, puts the cursor here.
    private func focusIfAsked() {
        guard model.composeFor == file.path else { return }
        model.composeFor = nil
        mode = .comment
        DispatchQueue.main.async { focused = true }
    }

    private func send() {
        guard ready else { return }
        let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let anchor: [String: Any] = ["kind": "file"]
        if asking {
            model.ask(path: file.path, anchor: anchor, prompt: LoopReviewWords.isPrompt(words) ? words : "\\" + words) { _ in }
        } else {
            model.comment(path: file.path, anchor: anchor, body: words, suggestion: nil) { _ in }
        }
        text = ""
        mode = .comment
    }
}
