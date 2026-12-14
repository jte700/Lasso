// A LandXML file as The Loop shows it whole: the plan when the file states
// coordinates, and every property table its values fill, as Civil 3D's
// Prospector lists them (pipes, structures, parcels, alignments, points).
// Served by the snapshot preview route (`src/sharing/landxml-preview.js`
// `buildLandXmlOverview`).

import SwiftUI

struct LoopPropertyTable: Equatable, Identifiable {
    let title: String
    let headers: [String]
    let rows: [[String]]
    /// Rows past those sent.
    let moreRows: Int

    var id: String { title }

    init?(json: [String: Any]) {
        guard let title = json["title"] as? String, let headers = json["headers"] as? [String], !headers.isEmpty else { return nil }
        self.title = title
        self.headers = headers
        self.rows = (json["rows"] as? [[Any]] ?? []).map { row in
            headers.indices.map { index in index < row.count ? String(describing: row[index]) : "" }
        }
        self.moreRows = (json["moreRows"] as? NSNumber)?.intValue ?? 0
    }
}

struct LoopLandXml {
    let title: String
    let plan: AssistModelPreview?
    let tables: [LoopPropertyTable]

    init?(json: [String: Any]) {
        let tables = (json["tables"] as? [[String: Any]] ?? []).compactMap(LoopPropertyTable.init(json:))
        let plan = json["kind"] as? String == "model-plan" ? AssistModelPreview(json: json) : nil
        guard plan != nil || !tables.isEmpty else { return nil }
        self.title = json["title"] as? String ?? ""
        self.plan = plan
        self.tables = tables
    }
}

/// Property tables one under another, each scrolling sideways when it is wider than the pane.
struct LoopPropertyTablesView: View {
    let tables: [LoopPropertyTable]

    var body: some View {
        ScrollView(.vertical) {
            LazyVStack(alignment: .leading, spacing: 26) {
                ForEach(tables) { LoopPropertyTableView(table: $0) }
            }
            .padding(.horizontal, 22).padding(.vertical, 20)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

struct LoopPropertyTableView: View {
    let table: LoopPropertyTable

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Text(table.title).font(LoopLook.font(14, .medium)).foregroundStyle(LoopLook.ink)
                Text((table.rows.count + table.moreRows).formatted()).font(LoopLook.font(12.5)).foregroundStyle(LoopLook.ink3)
            }
            ScrollView(.horizontal, showsIndicators: false) {
                Grid(alignment: .leading, horizontalSpacing: 28, verticalSpacing: 0) {
                    GridRow {
                        ForEach(Array(table.headers.enumerated()), id: \.offset) { index, header in
                            Text(header).font(LoopLook.font(12.5, .medium)).foregroundStyle(LoopLook.ink2)
                                .gridColumnAlignment(index == 0 ? .leading : .trailing)
                        }
                    }
                    .padding(.bottom, 8)
                    ForEach(Array(table.rows.enumerated()), id: \.offset) { _, row in
                        LoopLook.line2.frame(height: 1).gridCellUnsizedAxes(.horizontal)
                        GridRow {
                            ForEach(Array(row.enumerated()), id: \.offset) { index, value in
                                Text(value.isEmpty ? "\u{2013}" : value)
                                    .font(LoopLook.font(13, index == 0 ? .medium : .regular))
                                    .foregroundStyle(value.isEmpty ? LoopLook.ink3 : LoopLook.ink)
                                    .monospacedDigit().lineLimit(1).textSelection(.enabled)
                            }
                        }
                        .padding(.vertical, 7)
                    }
                }
            }
            if table.moreRows > 0 {
                Text("\(table.moreRows.formatted()) more in the file").font(LoopLook.font(12.5)).foregroundStyle(LoopLook.ink3)
            }
        }
    }
}
