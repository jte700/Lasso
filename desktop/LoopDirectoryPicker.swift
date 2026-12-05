// A searchable, virtualized directory picker popover shared by Network,
// New Review, and Review Changes so workspaces with hundreds of folders
// stay fast and navigable.

import SwiftUI

struct LoopDirectoryPickerPopover: View {
    let title: String
    let directories: [LoopDirectory]
    let selectedID: String?
    var includeAll: Bool = false
    let choose: (String?) -> Void

    @State private var query = ""

    private static let width: CGFloat = 280
    private static let maxListHeight: CGFloat = 300
    private static let rowHeight: CGFloat = 32

    private var filtered: [LoopDirectory] {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return directories }
        return directories.filter {
            $0.name.localizedCaseInsensitiveContains(trimmed) || $0.rootPath.localizedCaseInsensitiveContains(trimmed)
        }
    }

    var body: some View {
        let shown = filtered
        let rowCount = shown.count + (includeAll && query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? 1 : 0)
        let listHeight = min(Self.maxListHeight, max(Self.rowHeight, CGFloat(max(1, rowCount)) * Self.rowHeight + 8))

        VStack(alignment: .leading, spacing: 0) {
            if directories.count > 8 {
                HStack(spacing: 6) {
                    LoopLucideIcon(icon: .search, size: 12, color: LoopTheme.tertiaryInk)
                    TextField("Filter \(title.lowercased())\u{2026}", text: $query)
                        .textFieldStyle(.plain)
                        .font(LoopLook.font(12.5))
                        .foregroundStyle(LoopTheme.ink)
                    if !query.isEmpty {
                        Button { query = "" } label: {
                            Image(systemName: "xmark.circle.fill").foregroundStyle(LoopTheme.tertiaryInk)
                        }.buttonStyle(.plain)
                    }
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
                .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(Color.white.opacity(0.06)))
                .padding(10)
            }
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 2) {
                    if includeAll && query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        row(id: nil, name: "All directories", color: LoopLook.ink2, chosen: selectedID == nil)
                        Divider().overlay(Color.white.opacity(0.08)).padding(.vertical, 3)
                    }
                    if shown.isEmpty {
                        Text("No matching directories")
                            .font(LoopLook.font(12.5))
                            .foregroundStyle(LoopTheme.tertiaryInk)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 8)
                    } else {
                        ForEach(shown) { directory in
                            row(id: directory.id, name: directory.name, color: directory.color, chosen: selectedID == directory.id)
                        }
                    }
                }
                .padding(6)
            }
            .frame(height: listHeight)
        }
        .frame(width: Self.width)
        .background(LoopLook.panel)
        .environment(\.colorScheme, .dark)
    }

    private func row(id: String?, name: String, color: Color, chosen: Bool) -> some View {
        Button { choose(id) } label: {
            LoopHover { hovering in
                HStack(spacing: 8) {
                    Circle().fill(color).frame(width: 7, height: 7)
                    Text(name).font(LoopLook.font(13, chosen ? .semibold : .regular))
                        .foregroundStyle(LoopTheme.ink).lineLimit(1).truncationMode(.middle)
                    Spacer(minLength: 0)
                    if chosen {
                        Image(systemName: "checkmark").font(.system(size: 11, weight: .semibold)).foregroundStyle(LoopLook.sky)
                    }
                }
                .padding(.horizontal, 10)
                .frame(height: Self.rowHeight)
                .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(hovering ? LoopTheme.cardHover : .clear))
                .contentShape(Rectangle())
            }
        }
        .buttonStyle(.plain)
    }
}
