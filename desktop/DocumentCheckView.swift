// One file's provenance report in the Check a Document window, and the same
// report as it is saved to a PDF: the file's name, a single bar of how much
// of its text each owner holds in that owner's colour, the line about the
// record it carries and whose Lasso signed it, then each marked passage with
// the card the brackets show for it in other apps.

import Cocoa
import SwiftUI

/// The colours a report is drawn in: The Loop's dark page in the window, white paper in a PDF. The
/// activity's colours on paper are the activity panel's the design was taken from.
struct DocumentCheckPalette {
    let ink: Color
    let secondary: Color
    let faint: Color
    let panel: Color
    let line: Color
    let scheme: ColorScheme
    /// The activity's dots, the line through them, the grey boxes and the line bending into the details.
    var dot: Color = LoopLook.rgb(0xF6F4EC, 0.36)
    var rail: Color = LoopLook.rgb(0xF6F4EC, 0.1)
    var wash: Color = LoopLook.rgb(0xF6F4EC, 0.055)
    var elbow: Color = LoopLook.rgb(0xF6F4EC, 0.2)
    /// A result that holds, and one to look at.
    var done: Color = LoopLook.rgb(0x2FBF71)
    var caution: Color = LoopTheme.warning

    static let window = DocumentCheckPalette(ink: LoopLook.ink, secondary: LoopLook.ink2, faint: LoopLook.ink3,
                                             panel: LoopTheme.card, line: LoopLook.line, scheme: .dark)
    static let paper = DocumentCheckPalette(ink: LoopLook.rgb(0x141412), secondary: LoopLook.rgb(0x141412, 0.68),
                                            faint: LoopLook.rgb(0x141412, 0.45), panel: LoopLook.rgb(0x141412, 0.045),
                                            line: LoopLook.rgb(0x141412, 0.12), scheme: .light,
                                            dot: LoopLook.rgb(0xADADAD), rail: LoopLook.rgb(0xEBEBEB), wash: LoopLook.rgb(0xF5F5F5),
                                            elbow: LoopLook.rgb(0xD0D0D0), done: LoopLook.rgb(0x009A43), caution: LoopLook.rgb(0xC2620F))
}

struct DocumentCheckReportView: View {
    let report: DocumentCheckReport
    var palette = DocumentCheckPalette.window
    /// The PDF names what it is at its top, as the window's title does.
    var printed = false
    /// The PDF lays each passage out on its own, so a page breaks between them.
    var showsPassages = true
    var now = Date()
    @State var tab = DocumentCheckTab.general
    /// Events whose details start open.
    var openEvents: Set<String> = []

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            heading
            // Above the tabs, so how much each AI, the author and text with no
            // record hold shows beside the file's activity as well.
            shares
            if printed {
                general
            } else {
                DocumentCheckTabs(selection: $tab, palette: palette)
                switch tab {
                case .general: general
                case .activity:
                    DocumentCheckTimeline(events: report.activity, palette: palette, note: report.activityNote, open: openEvents)
                        .frame(maxWidth: DocumentCheckTimeline.width, alignment: .leading)
                        .padding(.top, 10)
                }
            }
        }
        .environment(\.colorScheme, palette.scheme)
    }

    /// The bar of who holds how much of the file, and its legend.
    @ViewBuilder private var shares: some View {
        if !report.shares.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                DocumentCheckBar(shares: report.shares, track: palette.line)
                legend
            }
        }
    }

    /// The General tab: what the file says of itself, and the marked passages.
    @ViewBuilder private var general: some View {
        facts
        Rectangle().fill(palette.line).frame(height: 1)
        if showsPassages {
            passages
        } else {
            Text(report.passagesTitle).font(LoopLook.font(12, .semibold)).foregroundStyle(palette.faint)
        }
    }

    private var heading: some View {
        VStack(alignment: .leading, spacing: 4) {
            if printed {
                Text("Provenance report").font(LoopLook.font(11.5, .semibold)).foregroundStyle(palette.faint)
            }
            Text(report.name).font(LoopLook.font(printed ? 20 : 19, .semibold)).foregroundStyle(palette.ink)
                .lineLimit(2).truncationMode(.middle)
            Text(printed ? report.path : report.summary).font(LoopLook.font(12)).foregroundStyle(palette.secondary)
                .lineLimit(2).truncationMode(.middle)
            if printed {
                Text("\(report.summary) Checked \(DocumentCheckReport.day(now)).").font(LoopLook.font(12)).foregroundStyle(palette.secondary)
            }
        }
    }

    private var legend: some View {
        // Each owner a dot, a name and a share, wrapping onto more lines when there are many.
        DocumentCheckFlow(spacing: 14, lineSpacing: 6) {
            ForEach(report.shares) { share in
                HStack(spacing: 6) {
                    Circle().fill(Color(nsColor: share.color)).frame(width: 8, height: 8)
                    Text(share.label).font(LoopLook.font(12, .medium)).foregroundStyle(palette.ink)
                    Text(DocumentCheckReport.percent(share.share)).font(LoopLook.font(12)).foregroundStyle(palette.secondary)
                }
            }
        }
    }

    private var facts: some View {
        VStack(alignment: .leading, spacing: 7) {
            fact(symbol: signerSymbol, tint: signerTint, text: report.signer.line(now: now))
            if let firstRead = report.firstRead {
                fact(symbol: "tray.and.arrow.down", tint: palette.faint, text: firstRead.line)
            }
            if let savedBy = report.lastSavedBy {
                fact(symbol: "person.crop.circle", tint: palette.faint, text: "Word says \(savedBy) saved it last.")
            }
            if report.pastedBlocks > 0 {
                fact(symbol: "doc.on.clipboard", tint: Color(nsColor: AIAgentStyle.known[AIUnrecorded.pastedId] ?? .systemOrange),
                     text: "\(report.pastedBlocks) block\(report.pastedBlocks == 1 ? "" : "s") of words appeared at once, faster than anyone types.")
            }
            if report.traceCount > 0 {
                fact(symbol: "link", tint: palette.faint,
                     text: "\(report.traceCount) link\(report.traceCount == 1 ? "" : "s") whose address says an AI cited it.")
            }
        }
    }

    private var signerSymbol: String {
        switch report.signer.state {
        case .signed: "checkmark.seal.fill"
        case .invalid: "exclamationmark.triangle.fill"
        case .library: "clock.arrow.circlepath"
        case .none: "seal"
        }
    }

    private var signerTint: Color {
        switch report.signer.state {
        case .signed: Color(nsColor: AIAgentStyle.person)
        case .invalid: LoopTheme.warning
        case .library, .none: palette.faint
        }
    }

    private func fact(symbol: String, tint: Color, text: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: symbol).font(.system(size: 11, weight: .semibold)).foregroundStyle(tint).frame(width: 16)
            Text(text).font(LoopLook.font(12.5)).foregroundStyle(palette.secondary).fixedSize(horizontal: false, vertical: true)
        }
    }

    @ViewBuilder private var passages: some View {
        if palette.scheme == .dark {
            LazyVStack(alignment: .leading, spacing: 12) {
                Text(report.passagesTitle).font(LoopLook.font(12, .semibold)).foregroundStyle(palette.faint)
                ForEach(report.passages) { passage in
                    DocumentCheckPassageRow(passage: passage, palette: palette, now: now)
                }
            }
        } else {
            VStack(alignment: .leading, spacing: 12) {
                Text(report.passagesTitle).font(LoopLook.font(12, .semibold)).foregroundStyle(palette.faint)
                ForEach(report.passages) { passage in
                    DocumentCheckPassageRow(passage: passage, palette: palette, now: now)
                }
            }
        }
    }
}

/// A marked passage: its words beside a rule in its owner's colour, and the card the brackets show for it.
struct DocumentCheckPassageRow: View {
    let passage: DocumentCheckPassage
    let palette: DocumentCheckPalette
    var now = Date()

    /// The most characters of a passage the report quotes.
    static let quoted = 600

    private var tint: Color { passage.info.map { Color(nsColor: $0.style.color) } ?? LoopLook.sky }

    var body: some View {
        HStack(alignment: .top, spacing: 14) {
            HStack(alignment: .top, spacing: 10) {
                RoundedRectangle(cornerRadius: 1.5).fill(tint).frame(width: 3)
                Text(Self.quote(passage.text)).font(LoopLook.font(13)).foregroundStyle(palette.ink)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            // The rule runs as far as the words, not the card beside them.
            .fixedSize(horizontal: false, vertical: true)
            card
                .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(palette.panel))
                .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(palette.line, lineWidth: 1))
        }
    }

    @ViewBuilder private var card: some View {
        if let info = passage.info, let part = info.unrecorded {
            AIUnrecordedCard(part: part, style: info.style, now: now)
        } else if let info = passage.info {
            AIProvenanceCard(info: info, linked: 0, now: now)
        } else {
            DocumentCheckAuthorCard(author: passage.author ?? "The author", palette: palette)
        }
    }

    static func quote(_ text: String) -> String {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.count > quoted else { return trimmed }
        return String(trimmed.prefix(quoted)).trimmingCharacters(in: .whitespaces) + "\u{2026}"
    }
}

/// One stacked bar of the shares, each in its owner's colour, in the order given.
struct DocumentCheckBar: View {
    let shares: [DocumentCheckShare]
    let track: Color
    var height: CGFloat = 14

    var body: some View {
        GeometryReader { geometry in
            HStack(spacing: 2) {
                ForEach(shares) { share in
                    Rectangle().fill(Color(nsColor: share.color))
                        .frame(width: max(2, (geometry.size.width - CGFloat(shares.count - 1) * 2) * share.share))
                }
            }
            .frame(width: geometry.size.width, alignment: .leading)
        }
        .frame(height: height)
        .background(track)
        .clipShape(RoundedRectangle(cornerRadius: height / 2, style: .continuous))
        .accessibilityElement()
        .accessibilityLabel(shares.map { "\($0.label) \(DocumentCheckReport.percent($0.share))" }.joined(separator: ", "))
    }
}

/// Lays its children in rows, wrapping when the next one does not fit.
struct DocumentCheckFlow: Layout {
    var spacing: CGFloat
    var lineSpacing: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let rows = arrange(width: proposal.width ?? .infinity, subviews: subviews)
        return CGSize(width: rows.map(\.width).max() ?? 0,
                      height: rows.map(\.height).reduce(0, +) + CGFloat(max(0, rows.count - 1)) * lineSpacing)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y = bounds.minY
        for row in arrange(width: bounds.width, subviews: subviews) {
            var x = bounds.minX
            for index in row.indices {
                let size = subviews[index].sizeThatFits(.unspecified)
                subviews[index].place(at: CGPoint(x: x, y: y + (row.height - size.height) / 2), proposal: .unspecified)
                x += size.width + spacing
            }
            y += row.height + lineSpacing
        }
    }

    private func arrange(width: CGFloat, subviews: Subviews) -> [(indices: [Int], width: CGFloat, height: CGFloat)] {
        var rows: [(indices: [Int], width: CGFloat, height: CGFloat)] = []
        for index in subviews.indices {
            let size = subviews[index].sizeThatFits(.unspecified)
            if let last = rows.last, last.width + spacing + size.width <= width {
                rows[rows.count - 1] = (last.indices + [index], last.width + spacing + size.width, max(last.height, size.height))
            } else {
                rows.append(([index], size.width, size.height))
            }
        }
        return rows
    }
}

/// The card beside words the author wrote: saved in a followed folder with no AI's record over them.
struct DocumentCheckAuthorCard: View {
    let author: String
    let palette: DocumentCheckPalette

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Label("Written by \(author)", systemImage: "person.fill")
                .font(LoopLook.font(13, .semibold)).foregroundStyle(palette.ink)
            Text("Lasso recorded these words in a save to this file, and no AI\u{2019}s record covers them.")
                .font(LoopLook.font(12)).foregroundStyle(palette.faint).fixedSize(horizontal: false, vertical: true)
        }
        .padding(14)
        .frame(width: AIProvenanceCard.width, alignment: .leading)
    }
}
