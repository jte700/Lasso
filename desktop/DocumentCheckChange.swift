// What a save in Check a Document's activity changed in the file, opened in
// place under its event: the same panel The Loop's Recent Changes opens to
// (changed lines with three around each, a table's cells, or the values read
// from a workbook, PDF or deck), read from `/api/loop/change`.

import SwiftUI

/// Lasso's server, for the activity's changes to be read from; nil before it is ready.
private struct DocumentCheckServerKey: EnvironmentKey {
    static let defaultValue: URL? = nil
}

extension EnvironmentValues {
    var documentCheckServer: URL? {
        get { self[DocumentCheckServerKey.self] }
        set { self[DocumentCheckServerKey.self] = newValue }
    }
}

/// Reads one recorded change, keeping the few read last so opening one again is immediate.
enum DocumentCheckChanges {
    /// How many changes are kept read.
    static let kept = 40
    private static var read: [String: LoopChangeDetail] = [:]

    static func known(_ id: String) -> LoopChangeDetail? { read[id] }

    /// Asks the server for the change; `completion` runs on the main queue, never for a cancelled request.
    static func load(_ id: String, from server: URL?,
                     completion: @escaping (Result<LoopChangeDetail, Error>) -> Void) -> URLSessionDataTask? {
        if let known = read[id] { completion(.success(known)); return nil }
        guard let server,
              var components = URLComponents(url: server.appendingPathComponent("api/loop/change"), resolvingAgainstBaseURL: false) else {
            completion(.failure(failure("Lasso\u{2019}s server isn\u{2019}t ready yet.")))
            return nil
        }
        components.queryItems = [URLQueryItem(name: "id", value: id)]
        guard let url = components.url else { completion(.failure(failure("Lasso couldn\u{2019}t ask for this change."))); return nil }
        let task = LocalAPIAuth.dataTask(with: url) { data, response, error in
            if (error as NSError?)?.code == NSURLErrorCancelled { return }
            let result: Result<LoopChangeDetail, Error>
            if let data, (response as? HTTPURLResponse)?.statusCode == 200 {
                result = Result { try LoopChangeDetail.decode(data) }
            } else {
                result = .failure(failure(WorkspaceAPI.errorMessage(data: data, response: response, error: error)))
            }
            DispatchQueue.main.async {
                if case .success(let detail) = result {
                    if read.count >= kept { read.removeAll() }
                    read[id] = detail
                }
                completion(result)
            }
        }
        task.resume()
        return task
    }

    private static func failure(_ message: String) -> NSError {
        NSError(domain: "DocumentCheckChanges", code: 1, userInfo: [NSLocalizedDescriptionKey: message])
    }
}

/// The button on an event that opens what its save changed.
struct DocumentCheckChangeButton: View {
    let open: Bool
    let palette: DocumentCheckPalette
    let toggle: () -> Void

    var body: some View {
        Button(action: toggle) {
            HStack(spacing: 5) {
                Image(systemName: "plus.forwardslash.minus").font(.system(size: 10, weight: .semibold))
                Text(open ? "Hide change" : "View change").font(LoopLook.font(12, .medium))
            }
            .foregroundStyle(palette.secondary)
            .padding(.horizontal, 8).frame(height: 22)
            .background(Capsule().fill(palette.wash))
            .overlay(Capsule().strokeBorder(palette.line, lineWidth: 1))
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .help(open ? "Hide what this save changed" : "Show what this save changed in the document")
        .accessibilityLabel(open ? "Hide change" : "View change")
    }
}

/// What one save changed, read when it opens.
struct DocumentCheckChangePanel: View {
    let changeId: String
    @Environment(\.documentCheckServer) private var server
    @State private var detail: LoopChangeDetail?
    @State private var failure: String?
    @State private var task: URLSessionDataTask?

    var body: some View {
        Group {
            if let detail {
                LoopChangeBody(detail: detail)
            } else if let failure {
                Text(failure).font(LoopLook.font(12.5)).foregroundStyle(LoopLook.ink3)
            } else {
                Text("Reading the change\u{2026}").font(LoopLook.font(12.5)).foregroundStyle(LoopLook.ink3)
                    .frame(minHeight: 38, alignment: .leading)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .onAppear(perform: load)
        .onDisappear { task?.cancel() }
    }

    private func load() {
        if let known = DocumentCheckChanges.known(changeId) { detail = known; return }
        task = DocumentCheckChanges.load(changeId, from: server) { result in
            switch result {
            case .success(let found): withAnimation(.easeOut(duration: 0.2)) { detail = found }
            case .failure(let error): failure = error.localizedDescription
            }
        }
    }
}
