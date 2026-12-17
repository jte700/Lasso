// The small working demo under a tip's fur: a line being written, and what
// Lasso does beside it. Each is drawn from the moment in the page's loop, the
// clock the fur's key presses run on, with the app's own pieces where they
// can be used: the ⌥Tab switcher's pill is the real one, on the person's own
// folders and AI writers.

import SwiftUI

/// Who and what the demos show: the person's own, or stand-ins.
struct FeatureTipCast {
    var writers: [WriterAgent] = [.chatGPT, .claude]
    var folders: [SourceScopeEntry] = [.init(projectId: nil, title: "Site visits", symbol: "folder.fill"),
                                       .init(projectId: nil, title: "Budget 2026", symbol: "folder.fill")]

    init(writers: [WriterAgent] = [], folders: [SourceScopeEntry] = []) {
        if !writers.isEmpty { self.writers = writers }
        // One folder leaves nothing to switch to, so the stand-ins show instead.
        if folders.count > 1 { self.folders = folders }
    }
}

struct FeatureTipDemo: View {
    static let size = CGSize(width: 304, height: 116)

    let page: FeatureTipPage
    let time: LoopDemoTime
    let cast: FeatureTipCast

    var body: some View {
        Group {
            switch page {
            case .typing: FeatureTipTypingDemo(time: time)
            case .prompt: FeatureTipPromptDemo(time: time, writer: cast.writers[0])
            case .switchWriter, .folders: FeatureTipSwitcherDemo(page: page, time: time, cast: cast)
            case .loop: FeatureTipLoopDemo(time: time)
            }
        }
        .frame(width: Self.size.width, height: Self.size.height, alignment: .topLeading)
        .opacity(time.fade)
        .environment(\.colorScheme, .light)
    }
}

private enum FeatureTipType {
    static let size: CGFloat = 14
    static let font = LoopLook.font(size, .medium)

    /// As much of `text` as has been typed by now.
    static func typed(_ text: String, from start: Double, to end: Double, _ time: LoopDemoTime) -> String {
        String(text.prefix(Int((Double(text.count) * time.ramp(start, end, curve: .linear)).rounded(.down))))
    }
}

// MARK: Tab

private struct FeatureTipTypingDemo: View {
    let time: LoopDemoTime
    private static let words = "The main span is ", value = "184 m", tab = 4.4

    var body: some View {
        let offered = time.span(2.3, Self.tab + 0.15, edge: 0.15)
        let accepted = time.ramp(Self.tab + 0.08, Self.tab + 0.4, curve: .back)
        ZStack(alignment: .topLeading) {
            HStack(spacing: 0) {
                Text(FeatureTipType.typed(Self.words, from: 0.5, to: 1.9, time))
                ZStack(alignment: .leading) {
                    // The ghost words sit just after the caret.
                    Text(Self.value).fixedSize().padding(.leading, 4).opacity(accepted > 0 ? 0 : 0.34 * offered)
                    LoopDemoPill(text: Self.value, file: "deck-loads.xlsx")
                        .fixedSize()
                        .scaleEffect(max(0.01, accepted), anchor: .leading)
                        .opacity(accepted > 0 ? 1 : 0)
                }
                .frame(width: accepted > 0 ? LoopDemoText.width(Self.value, size: 13, weight: .medium) + 28 : 0,
                       height: 20, alignment: .leading)
                LoopDemoCaret(blinking: time.t > 1.9, time: time)
            }
            .font(FeatureTipType.font)
            .foregroundStyle(LoopTourLook.ink)
            .fixedSize()
            .frame(height: 20)
            .offset(x: 58)
            LoopDemoSuggestionCard(suggestions: [.init(file: "deck-loads.xlsx", value: "184 m", place: "span_m, G7"),
                                                 .init(file: "summary.md", value: "184 metres", place: "Findings")],
                                   tab: time.press(Self.tab))
                .fixedSize()
                .scaleEffect(0.94 + 0.06 * offered, anchor: .top)
                .opacity(offered)
                .offset(x: 41, y: 25)
        }
    }
}

// MARK: The backslash

private struct FeatureTipPromptDemo: View {
    let time: LoopDemoTime
    let writer: WriterAgent
    private static let prompt = "\\Sum up the site visit", tab = 3.7
    private static let answer = ["Pier", "3", "has", "two", "new", "cracks,", "both", "under"]
    private static let cited = "0.2 mm"

    var body: some View {
        let erased = time.t >= Self.tab + 0.15
        let answering = time.ramp(5.0, 6.5, curve: .linear)
        let shown = Int((Double(Self.answer.count) * answering).rounded(.down))
        let citation = time.ramp(6.5, 6.8, curve: .back)
        VStack(spacing: 0) {
            HStack(spacing: 0) {
                if erased {
                    Text(Self.answer.prefix(shown).joined(separator: " ") + (shown > 0 ? " " : ""))
                    if citation > 0 {
                        LoopDemoPill(text: Self.cited, file: "visit-notes.docx").fixedSize()
                            .scaleEffect(citation, anchor: .leading)
                    }
                } else {
                    Text(FeatureTipType.typed(Self.prompt, from: 0.5, to: 2.2, time))
                }
                LoopDemoCaret(blinking: !erased && time.t > 2.2, time: time)
            }
            .font(erased ? LoopLook.font(13, .medium) : FeatureTipType.font)
            .foregroundStyle(LoopTourLook.ink)
            .fixedSize()
            .frame(height: 22)
            .padding(.top, 12)
            pill
                .opacity(time.span(2.4, 5.3, edge: 0.18))
                .scaleEffect(0.92 + 0.08 * time.ramp(2.4, 2.65, curve: .back))
                .padding(.top, 14)
        }
        .frame(maxWidth: .infinity)
    }

    /// The writer's pill as the app draws it: offering, then at work.
    private var pill: some View {
        let working = time.t >= Self.tab + 0.15
        return HStack(spacing: 8) {
            LassoSymbol(name: writer.symbol, size: 12, weight: .semibold).frame(width: 16)
            if working {
                ThinkingLetters(text: "Reading your files", elapsed: time.t - Self.tab - 0.15,
                                font: .systemFont(ofSize: 13, weight: .semibold), reduceMotion: false)
            } else {
                Text("Write with \(writer.title)").font(.system(size: 13, weight: .medium))
            }
            Text(working ? "esc" : "\u{21E5}")
                .font(.system(size: 11, weight: .semibold)).foregroundStyle(LoopTourLook.ink2)
                .padding(.horizontal, 7)
                .frame(height: 22)
                .background(Capsule().fill(LoopTourLook.ink.opacity(0.07 + 0.2 * time.press(Self.tab))))
                .scaleEffect(1 - 0.1 * time.press(Self.tab))
        }
        .foregroundStyle(LoopTourLook.ink)
        .padding(.leading, 12)
        .padding(.trailing, 8)
        .frame(height: 36)
        .background(Capsule().fill(Color.white))
        .shadow(color: .black.opacity(0.12), radius: 9, y: 4)
        .fixedSize()
    }
}

// MARK: The switcher

/// ⌥Tab's own pill, driven through the page's keys.
private struct FeatureTipSwitcherDemo: View {
    private struct Shown: Equatable {
        var row = ScopeSwitcherRow.folders
        var entry = SourceScopeEntry.all
        var isCurrent = true
    }

    let page: FeatureTipPage
    let time: LoopDemoTime
    let cast: FeatureTipCast
    @StateObject private var model = ScopeSwitcherModel()

    var body: some View {
        let shown = self.shown
        let keys = page.presses
        let open = time.span(keys[0] + 0.05, keys[keys.count - 1] + 0.45, edge: 0.16)
        VStack(spacing: 0) {
            HStack(spacing: 0) {
                Text("The inspection found ")
                LoopDemoCaret(blinking: true, time: time)
            }
            .font(FeatureTipType.font)
            .foregroundStyle(LoopTourLook.ink)
            .fixedSize()
            .frame(height: 22)
            .padding(.top, 12)
            ScopeSwitcherView(model: model)
                .background(Capsule().fill(Color.white))
                .shadow(color: .black.opacity(0.12), radius: 9, y: 4)
                .scaleEffect(0.92 + 0.08 * open)
                .opacity(open)
                .padding(.top, 12)
        }
        .frame(maxWidth: .infinity)
        .onAppear { show(shown) }
        .onChange(of: shown) { show($0) }
    }

    /// What the pill shows after the keys pressed so far.
    private var shown: Shown {
        let pressed = page.presses.filter { $0 <= time.t }.count
        if page == .folders {
            // ⌥Tab, then an arrow to each folder, then Return.
            let entries = [.all] + cast.folders
            let index = min(max(0, pressed - 1), 2)
            return Shown(entry: entries[min(index, entries.count - 1)], isCurrent: pressed < 2 || pressed > 3)
        }
        // ⌥Tab, Tab to the writers, an arrow to each, then Return.
        guard pressed > 1 else { return Shown() }
        let entries = [WriterAgent.none] + cast.writers
        let index = min(pressed - 2, 2, entries.count - 1)
        return Shown(row: .writers, entry: entries[index].scopeEntry, isCurrent: pressed == 2 || pressed > 4)
    }

    private func show(_ shown: Shown) {
        model.row = shown.row
        model.entry = shown.entry
        model.isCurrent = shown.isCurrent
    }
}

// MARK: The Loop

private struct FeatureTipLoopDemo: View {
    let time: LoopDemoTime
    private static let rows: [(file: String, note: String)] = [
        ("deck-loads.xlsx", "2 cells changed"), ("Design basis.pdf", "Read just now"), ("summary.md", "3 links"),
    ]

    var body: some View {
        let open = time.ramp(1.55, 2.0, curve: .back)
        ZStack(alignment: .topLeading) {
            VStack(alignment: .leading, spacing: 8) {
                ForEach([230, 190, 214, 120], id: \.self) { width in
                    Capsule().fill(LoopTourLook.ink.opacity(0.08)).frame(width: CGFloat(width), height: 7)
                }
            }
            .offset(x: 37, y: 22)
            HStack(alignment: .top, spacing: 0) {
                VStack(alignment: .leading, spacing: 7) {
                    HStack(spacing: 4) {
                        ForEach([0xF26A5E, 0xF5BF4F, 0x62C554], id: \.self) { Circle().fill(LoopLook.rgb($0)).frame(width: 5, height: 5) }
                    }
                    ForEach([40, 48, 34], id: \.self) { width in
                        Capsule().fill(LoopLook.ink.opacity(0.2)).frame(width: CGFloat(width), height: 5)
                    }
                }
                .padding(10)
                .frame(width: 70, alignment: .leading)
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(Array(Self.rows.enumerated()), id: \.offset) { index, row in
                        let risen = time.ramp(1.85 + 0.12 * Double(index), 2.2 + 0.12 * Double(index), curve: .out)
                        HStack(spacing: 7) {
                            LoopFileIcon(url: nil, fileExtension: (row.file as NSString).pathExtension, size: 14)
                            Text(row.file).font(LoopLook.font(10.5, .medium)).foregroundStyle(LoopLook.ink)
                            Spacer(minLength: 4)
                            Text(row.note).font(LoopLook.font(9)).foregroundStyle(LoopLook.ink3)
                        }
                        .frame(height: 29)
                        .opacity(risen)
                        .offset(y: 8 * (1 - risen))
                    }
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
                .background(LoopLook.page)
            }
            .frame(width: 280, height: 100, alignment: .topLeading)
            .background(LoopLook.panel)
            .clipShape(RoundedRectangle(cornerRadius: 11, style: .continuous))
            .shadow(color: .black.opacity(0.25), radius: 12, y: 6)
            .scaleEffect(max(0.01, 0.86 + 0.14 * open))
            .opacity(min(1, open * 1.4))
            .offset(x: 12, y: 6)
        }
    }
}
