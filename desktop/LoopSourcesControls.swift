// The row of choices at the top of a sources page: which files by use, the
// Filter menu of file types, and two buttons with counts that go to the
// files edited this week and to the shared links. Counted by
// LoopLibrarySummary from what The Loop already holds.

import Cocoa
import SwiftUI

struct LoopSourcesControls: View {
    @ObservedObject var store: LoopStore
    let actions: LoopActions
    let directory: LoopDirectory?
    @Binding var use: LoopUseFilter
    let summary: LoopLibrarySummary
    /// The room the row has; below `roomy` the two count buttons drop their names.
    let width: CGFloat

    private static let roomy: CGFloat = 900

    var body: some View {
        let named = width >= Self.roomy
        HStack(spacing: 10) {
            LoopSegments(selection: $use, options: [
                .init(value: .all, title: directory == nil ? "All sources" : "All files"),
                .init(value: .used, title: "In use"),
                .init(value: .shared, title: "Shared"),
            ])
            LoopKindMenu(filter: $store.kindFilter, summary: summary)
            Button { store.section = .changes } label: {
                LoopCountLabel(title: named ? "Edited" : nil, symbol: "pencil", count: summary.changedThisWeek)
            }
            .buttonStyle(LoopPageButtonStyle())
            .help(editedHelp)
            Button { store.section = .links } label: {
                LoopCountLabel(title: named ? "Active links" : nil, symbol: "link", count: summary.activeLinks,
                               warns: summary.driftedLinks > 0 || summary.expiringLinks > 0)
            }
            .buttonStyle(LoopPageButtonStyle())
            .help(linksHelp)
            Spacer(minLength: 8)
            if let directory, !directory.isApp, directory.available, !directory.offline {
                Button {
                    NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: directory.rootPath)])
                } label: {
                    Image(systemName: "folder")
                }
                .buttonStyle(LoopRoundButtonStyle())
                .help("Show in Finder")
                .accessibilityLabel("Show in Finder")
            }
            Button(action: actions.addDirectories) {
                Label("Add directory", systemImage: "plus.circle.fill")
            }
            .buttonStyle(LoopPageButtonStyle(filled: true))
            .help("Choose folders for Lasso to read; their files appear here")
        }
        .padding(.top, 22)
    }

    private var editedHelp: String {
        let count = summary.changedThisWeek
        let files = count == 1 ? "1 file" : "\(count.formatted()) files"
        return "\(files) edited this week \u{00B7} Show recent changes"
    }

    private var linksHelp: String {
        var parts = [summary.activeLinks == 1 ? "1 working link" : "\(summary.activeLinks.formatted()) working links"]
        if summary.allLinks > summary.activeLinks { parts[0] += " of \(summary.allLinks.formatted())" }
        if summary.driftedLinks > 0 { parts.append("\(summary.driftedLinks.formatted()) drifted") }
        if summary.expiringLinks > 0 {
            parts.append(summary.expiringLinks == 1 ? "1 expires soon" : "\(summary.expiringLinks.formatted()) expire soon")
        }
        return parts.joined(separator: " \u{00B7} ") + " \u{00B7} Show links"
    }
}

/// An icon, an optional name and a count in a small capsule, for a button in the top row.
private struct LoopCountLabel: View {
    let title: String?
    let symbol: String
    let count: Int
    /// A terracotta dot on the count, for links that drifted or end soon.
    var warns = false

    var body: some View {
        HStack(spacing: 7) {
            Image(systemName: symbol).font(.system(size: 11.5, weight: .semibold))
            if let title { Text(title).lineLimit(1) }
            Text(count.formatted())
                .font(LoopLook.font(12, .medium)).monospacedDigit()
                .padding(.horizontal, 7)
                .frame(minWidth: 22, minHeight: 20)
                .background(Capsule().fill(LoopLook.lift))
                .overlay(alignment: .topTrailing) {
                    if warns {
                        Circle().fill(LoopLook.terracottaSoft).frame(width: 7, height: 7).offset(x: 2, y: -2)
                    }
                }
        }
    }
}

/// The Filter button: which type of file the list shows, each with how many there are.
private struct LoopKindMenu: View {
    @Binding var filter: LoopKindFilter
    let summary: LoopLibrarySummary

    var body: some View {
        Menu {
            Picker("File Type", selection: $filter) {
                ForEach(offered) { kind in
                    Label("\(kind.title) \u{00B7} \(summary.count(of: kind).formatted())", systemImage: kind.symbol).tag(kind)
                }
            }
            .pickerStyle(.inline)
        } label: {
            LoopHover { hovering in
                HStack(spacing: 7) {
                    Image(systemName: "line.3.horizontal.decrease").font(.system(size: 11.5, weight: .bold))
                    Text(filter == .all ? "Filter" : filter.title).lineLimit(1)
                }
                .font(LoopLook.font(13, .medium))
                .foregroundStyle(LoopLook.ink)
                .padding(.horizontal, 15)
                .frame(height: 36)
                .background(Capsule().fill(hovering ? LoopLook.raise : LoopLook.panel))
                .overlay(Capsule().strokeBorder(filter == .all ? LoopLook.line2 : LoopLook.sky.opacity(0.55), lineWidth: 1))
                .contentShape(Capsule())
            }
        }
        .modifier(LoopPlainMenuStyle())
        .menuIndicator(.hidden)
        .fixedSize()
        .help(filter == .all ? "Show one type of file" : "Showing \(filter.title.lowercased())")
    }

    /// Every file, the types there are files of, and the one chosen even if none are left.
    private var offered: [LoopKindFilter] {
        LoopKindFilter.allCases.filter { $0 == .all || $0 == filter || summary.count(of: $0) > 0 }
    }
}
