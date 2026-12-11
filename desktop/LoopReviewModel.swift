// The review card's state and its conversation with Lasso's server: which
// folders have changes waiting, the chosen folder's review and the file open
// in it, and everything a person does there (comments, replies, suggestions
// applied, changes asked of the AI writer, files marked as looked at,
// approving). Each action answers with the file or review as it now stands.

import Foundation
import SwiftUI

final class LoopReviewModel: ObservableObject {
    @Published private(set) var folders: [LoopReviewFolder] = []
    /// Reviews asked for by name, newest first.
    @Published private(set) var requests: [LoopReviewRequest] = []
    /// The review asked for by name that is open, when one is: its files are in `chosenFolder`.
    @Published private(set) var chosenRequest: String?
    /// A new review being put together: who reviews, then its title, note and files.
    @Published var draft: LoopReviewDraft?
    @Published var chosenFolder: String? { didSet { if chosenFolder != oldValue { review = nil; files = [:]; chosenFile = nil; reverted = nil; loadReview() } } }
    @Published private(set) var review: LoopReview?
    @Published var chosenFile: String? { didSet { if chosenFile != oldValue { loadFile() } } }
    /// The chosen folder's files read so far, by path.
    @Published private(set) var files: [String: LoopReviewFileView] = [:]
    @Published private(set) var approving = false
    /// Places the AI writer is working on, by LoopReviewModel.key.
    @Published private(set) var asking: Set<String> = []
    @Published var problem: String?
    /// The file Revert last wrote back, with what Undo needs, until another review opens.
    @Published private(set) var reverted: LoopReviewRevert?
    @Published private(set) var reverting = false
    /// A file someone chose to ask a change of, shown in its folder's review even before anything is said about it.
    @Published private(set) var requested: (folder: String, path: String)?
    /// The file whose comment box opens on its own, once its changes are read.
    @Published var composeFor: String?
    /// The line or cell a suggestion was just written to, which flashes once.
    @Published private(set) var flashed: String?

    var serverURL: URL? { didSet { if serverURL != oldValue { refresh() } } }
    /// Files waiting to be looked at across the folders, for the sidebar.
    var waiting: Int { folders.filter { $0.state == "open" }.reduce(0) { $0 + $1.files } }

    private let session: URLSession
    /// The AI writer can take a minute or two to make a change.
    private let patient: URLSession
    private var refreshing = false
    /// A refresh asked for while one was on its way, run when it lands.
    private var refreshAgain = false

    static let me: [String: String] = ["id": LoopReviewActor.meID, "displayName": "Desktop", "actorType": "HUMAN_SELF"]

    init(session: URLSession = .shared) {
        self.session = session
        let configuration = URLSessionConfiguration.default
        configuration.timeoutIntervalForRequest = 300
        configuration.timeoutIntervalForResource = 300
        patient = URLSession(configuration: configuration)
    }

    /// A place's key: the file, then the line, cell or passage.
    static func key(_ path: String, _ anchor: [String: Any]) -> String {
        let parts = ["thread", "line", "sheet", "row", "column", "place", "label"].compactMap { anchor[$0].map { "\($0)" } }
        return ([path, anchor["kind"] as? String ?? ""] + parts).joined(separator: "|")
    }

    // MARK: Reading

    /// Reads the folders again, then the chosen folder's review and its open file.
    func refresh() {
        guard serverURL != nil else { return }
        guard !refreshing else { refreshAgain = true; return }
        refreshing = true
        struct Envelope: Decodable {
            let folders: [LoopReviewFolder]
            var requests: [LoopReviewRequest]? = nil
        }
        request("api/reviews", decode: { data in
            try LoopOverview.decoder().decode(Envelope.self, from: data)
        }) { [weak self] result in
            guard let self else { return }
            refreshing = false
            defer { if refreshAgain { refreshAgain = false; refresh() } }
            guard case .success(let envelope) = result else { return }
            let folders = envelope.folders
            if folders != self.folders { self.folders = folders }
            let requests = envelope.requests ?? []
            if requests != self.requests { self.requests = requests }
            if let asked = chosenRequest, requests.contains(where: { $0.id == asked }) {
                loadReview()
            } else if chosenFolder == nil || !folders.contains(where: { $0.id == self.chosenFolder }) {
                chosenRequest = nil
                chosenFolder = folders.first { $0.state == "open" }?.id ?? folders.first?.id
            } else {
                // A review asked for that is gone leaves its folder's own review open.
                if chosenRequest != nil { chosenRequest = nil }
                loadReview()
            }
        }
    }

    private func loadReview() {
        guard let folder = chosenFolder else { return }
        let asked = chosenRequest
        let path = asked.map { "api/reviews/requests/\($0)" } ?? "api/reviews/\(folder)"
        request(path, decode: LoopReview.decode) { [weak self] result in
            guard let self, folder == self.chosenFolder, asked == self.chosenRequest, case .success(let review) = result else { return }
            take(review)
        }
    }

    /// Opens a folder's own review: the files edited since it was last approved.
    func choose(folder: String) {
        guard chosenRequest != nil || chosenFolder != folder else { return }
        chosenRequest = nil
        reverted = nil
        // In the same folder the card stays until the other review arrives, which keeps the open file if it has it.
        if chosenFolder == folder { loadReview() } else { chosenFolder = folder }
    }

    /// Opens a review asked for by name.
    func choose(request id: String) {
        guard let asked = requests.first(where: { $0.id == id }), chosenRequest != id else { return }
        chosenRequest = id
        reverted = nil
        if chosenFolder == asked.directoryId { loadReview() } else { chosenFolder = asked.directoryId }
    }

    /// Starts putting a new review together, in a folder and with a file in it when one was chosen.
    func startReview(folder: String?, path: String? = nil) {
        withAnimation(.spring(response: 0.42, dampingFraction: 0.86)) {
            draft = LoopReviewDraft(folder: folder ?? chosenFolder ?? folders.first?.id, paths: path.map { [$0] } ?? [])
        }
    }

    /// Asks for the review the draft describes, then opens it.
    func createRequest(folder: String, title: String, note: String, priority: LoopReviewPriority = .medium, paths: [String],
                       reviewers: [LoopInvitee], done: @escaping (Bool) -> Void) {
        guard let serverURL else { return done(false) }
        var request = URLRequest(url: serverURL.appendingPathComponent("api/reviews/\(folder)/requests"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "content-type")
        request.httpBody = try? JSONSerialization.data(withJSONObject: [
            "title": title, "note": note, "priority": priority.rawValue, "paths": paths, "actor": Self.me,
            "reviewers": reviewers.map { ["email": $0.email, "name": $0.name] },
        ] as [String: Any])
        LocalAPIAuth.dataTask(with: request, in: session) { [weak self] data, response, error in
            let review = (response as? HTTPURLResponse)?.statusCode == 200 ? data.flatMap { try? LoopReview.decode($0) } : nil
            let message = review == nil ? WorkspaceAPI.errorMessage(data: data, response: response, error: error) : nil
            DispatchQueue.main.async {
                guard let self else { return }
                if let review, let id = review.requestId {
                    self.requests.insert(LoopReviewRequest(id: id, directoryId: review.directoryId, number: review.number ?? 0,
                                                            title: review.title ?? "", state: review.state, files: review.files.count,
                                                            reviewers: review.reviewers ?? [], paths: review.files.map(\.path),
                                                            priority: priority.rawValue), at: 0)
                    withAnimation(.spring(response: 0.42, dampingFraction: 0.86)) { self.draft = nil }
                    self.choose(request: id)
                    self.refresh()
                } else if let message {
                    withAnimation(LoopLook.spring) { self.problem = message }
                }
                done(review != nil)
            }
        }.resume()
    }

    private func take(_ review: LoopReview) {
        withAnimation(LoopLook.spring) { self.review = review }
        if let asked = requested, asked.folder == review.directoryId, chosenFile == asked.path {
            loadFile()
        } else if chosenFile == nil || !review.files.contains(where: { $0.path == chosenFile }) {
            chosenFile = tabs(review).first?.path
        } else {
            loadFile()
        }
    }

    private func loadFile() {
        guard let folder = chosenFolder, let path = chosenFile else { return }
        request("api/reviews/\(folder)/file", query: [URLQueryItem(name: "path", value: path)], decode: LoopReviewFileView.decode) { [weak self] result in
            guard let self, folder == self.chosenFolder, case .success(let file) = result else { return }
            if files[path] != file { files[path] = file }
        }
    }

    /// The review's files as the list and tabs show them, grouped by what is left to do with each (J and K follow
    /// this order), with the file someone chose to ask a change of when it is not among them yet.
    func tabs(_ review: LoopReview) -> [LoopReview.File] { LoopReview.ordered(listed(review)) }

    private func listed(_ review: LoopReview) -> [LoopReview.File] {
        guard let asked = requested, asked.folder == review.directoryId, !review.files.contains(where: { $0.path == asked.path }) else {
            return review.files
        }
        return review.files + [LoopReview.File(path: asked.path, previousPath: nil, fileId: nil, fileType: nil, change: "unchanged",
                                                 kind: files[asked.path]?.kind ?? "file", viewed: false, comments: 0, openThreads: 0, editors: [])]
    }

    /// Opens a file in its folder's review with its comment box ready, to ask for a change to it.
    func request(folder: String, path: String) {
        requested = (folder, path)
        composeFor = path
        if chosenFolder != folder { chosenFolder = folder }
        chosenFile = path
        refresh()
    }

    // MARK: What a person does

    func comment(path: String, anchor: [String: Any], body: String, suggestion: [String: Any]?, done: @escaping (Bool) -> Void) {
        guard let folder = chosenFolder else { return done(false) }
        var payload: [String: Any] = ["path": path, "anchor": anchor, "body": body]
        if let suggestion { payload["suggestion"] = suggestion }
        post("api/reviews/\(folder)/threads", payload, done: done)
    }

    func reply(_ thread: LoopReviewThread, body: String, suggestion: [String: Any]?, done: @escaping (Bool) -> Void) {
        var payload: [String: Any] = ["body": body]
        if let suggestion { payload["suggestion"] = suggestion }
        post("api/reviews/threads/\(thread.id)/replies", payload, done: done)
    }

    func resolve(_ thread: LoopReviewThread, _ resolved: Bool) {
        post("api/reviews/threads/\(thread.id)/resolve", ["resolved": resolved]) { _ in }
    }

    func apply(_ thread: LoopReviewThread, done: @escaping (Bool) -> Void) {
        post("api/reviews/threads/\(thread.id)/apply", [:], done: done)
    }

    /// A backslash prompt: the AI writer makes the change at `anchor`, or at the thread's place.
    func ask(path: String, anchor: [String: Any], prompt: String, thread: LoopReviewThread? = nil, done: @escaping (Bool) -> Void) {
        guard let folder = chosenFolder else { return done(false) }
        let key = Self.key(path, anchor)
        withAnimation(LoopLook.spring) { _ = asking.insert(key) }
        var payload: [String: Any] = ["path": path, "anchor": anchor, "prompt": prompt]
        if let thread { payload["threadId"] = thread.id }
        post("api/reviews/\(folder)/ask", payload, session: patient) { [weak self] succeeded in
            withAnimation(LoopLook.spring) { _ = self?.asking.remove(key) }
            done(succeeded)
        }
    }

    /// Marks a file looked at or not. Marked viewed, the next file not yet looked at opens,
    /// once the tick has had a moment to show.
    func setViewed(_ file: LoopReview.File, _ viewed: Bool) {
        guard let folder = chosenFolder else { return }
        post("api/reviews/\(folder)/viewed", ["path": file.path, "viewed": viewed]) { _ in }
        guard viewed, let review, let next = LoopReview.nextUnviewed(in: tabs(review), after: file.path) else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.moveOnDelay) { [weak self] in
            guard let self, self.chosenFile == file.path else { return }
            withAnimation(.spring(response: 0.35, dampingFraction: 0.86)) { self.chosenFile = next }
        }
    }

    /// How long a file's tick shows before the next file opens.
    private static let moveOnDelay: TimeInterval = 0.35

    /// Opens the file `offset` places along the tabs (J and K).
    func stepFile(by offset: Int) {
        guard let review, let path = LoopReview.step(in: tabs(review), from: chosenFile, by: offset), path != chosenFile else { return }
        withAnimation(.spring(response: 0.35, dampingFraction: 0.86)) { chosenFile = path }
    }

    /// Marks the open file viewed, or not viewed again (V). A removed file has nothing to look at.
    func toggleViewed() {
        guard let review, let file = tabs(review).first(where: { $0.path == chosenFile }), file.change != "removed" else { return }
        setViewed(file, !file.viewed)
    }

    /// Opens the next file not yet looked at, from Approve's question.
    func openNextUnviewed() {
        guard let review, let path = LoopReview.nextUnviewed(in: tabs(review), after: chosenFile) ?? review.viewable.first(where: { !$0.viewed })?.path else { return }
        withAnimation(.spring(response: 0.35, dampingFraction: 0.86)) { chosenFile = path }
    }

    /// Writes a file back as it read before its edits since the last approval; the banner then offers Undo.
    func revert(_ file: LoopReview.File) {
        guard let folder = chosenFolder, !reverting else { return }
        reverting = true
        post("api/reviews/\(folder)/revert", ["path": file.path], answer: { [weak self] data in
            guard let undo = try? JSONDecoder().decode(LoopReviewRevert.Answer.self, from: data).undo else { return }
            withAnimation(LoopLook.spring) { self?.reverted = LoopReviewRevert(path: undo.path, name: file.name, snapshotId: undo.snapshotId) }
        }) { [weak self] _ in self?.reverting = false }
    }

    /// Puts back the edits Revert took out, and opens the file again.
    func undoRevert() {
        guard let folder = chosenFolder, let last = reverted, !reverting else { return }
        reverting = true
        post("api/reviews/\(folder)/restore", ["path": last.path, "snapshotId": last.snapshotId]) { [weak self] ok in
            guard let self else { return }
            reverting = false
            guard ok else { return }
            withAnimation(LoopLook.spring) { self.reverted = nil }
            if review?.files.contains(where: { $0.path == last.path }) == true { chosenFile = last.path }
        }
    }

    func approve() {
        guard let folder = chosenFolder, !approving else { return }
        withAnimation(LoopLook.spring) { approving = true; reverted = nil }
        let path = chosenRequest.map { "api/reviews/requests/\($0)/approve" } ?? "api/reviews/\(folder)/approve"
        post(path, [:]) { [weak self] _ in
            withAnimation(LoopLook.spring) { self?.approving = false }
        }
    }

    func undo() {
        guard let folder = chosenFolder, let approval = review?.approval else { return }
        if let asked = chosenRequest { return post("api/reviews/requests/\(asked)/undo", [:]) { _ in } }
        post("api/reviews/\(folder)/undo", ["approvalId": approval.id]) { _ in }
    }

    /// The key a line or cell flashes under.
    static func flashKey(_ path: String, line: Int) -> String { "\(path)|line|\(line)" }
    static func flashKey(_ path: String, sheet: String?, row: Int, column: Int) -> String { "\(path)|cell|\(sheet ?? "")|\(row)|\(column)" }

    /// Flashes the place a thread's suggestion was just written to.
    func flash(_ thread: LoopReviewThread) {
        guard let position = thread.position else { return }
        let key: String
        if let line = position.line { key = Self.flashKey(thread.path, line: line) }
        else if let row = position.row, let column = position.column { key = Self.flashKey(thread.path, sheet: position.sheet, row: row, column: column) }
        else { return }
        flashed = key
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { [weak self] in
            withAnimation(.easeOut(duration: 1.1)) { if self?.flashed == key { self?.flashed = nil } }
        }
    }

    // MARK: Requests

    private func request<T>(_ path: String, query: [URLQueryItem] = [], decode: @escaping (Data) throws -> T,
                            completion: @escaping (Result<T, Error>) -> Void) {
        guard let serverURL, var components = URLComponents(url: serverURL.appendingPathComponent(path), resolvingAgainstBaseURL: false) else {
            return completion(.failure(NSError(domain: "LassoReview", code: 2, userInfo: [NSLocalizedDescriptionKey: "Lasso\u{2019}s server isn\u{2019}t ready yet."])))
        }
        if !query.isEmpty { components.queryItems = query }
        guard let url = components.url else {
            return completion(.failure(NSError(domain: "LassoReview", code: 3, userInfo: [NSLocalizedDescriptionKey: "Lasso couldn\u{2019}t ask for this."])))
        }
        LocalAPIAuth.dataTask(with: url, in: session) { data, response, error in
            let result: Result<T, Error>
            if let data, (response as? HTTPURLResponse)?.statusCode == 200 {
                result = Result { try decode(data) }
            } else {
                result = .failure(NSError(domain: "LassoReview", code: 1, userInfo: [NSLocalizedDescriptionKey:
                    WorkspaceAPI.errorMessage(data: data, response: response, error: error)]))
            }
            DispatchQueue.main.async { completion(result) }
        }.resume()
    }

    /// Sends what the person did; the answer is the file or review as it now stands.
    private func post(_ path: String, _ body: [String: Any], session chosen: URLSession? = nil,
                      answer: ((Data) -> Void)? = nil, done: @escaping (Bool) -> Void) {
        guard let serverURL else { return done(false) }
        var request = URLRequest(url: serverURL.appendingPathComponent(path))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "content-type")
        var payload = body
        payload["actor"] = Self.me
        request.httpBody = try? JSONSerialization.data(withJSONObject: payload)
        LocalAPIAuth.dataTask(with: request, in: chosen ?? session) { [weak self] data, response, error in
            let ok = (response as? HTTPURLResponse)?.statusCode == 200
            let decodedFile = ok ? data.flatMap { try? LoopReviewFileView.decode($0) } : nil
            let decodedReview = ok ? data.flatMap { try? LoopReview.decode($0) } : nil
            let message = ok ? nil : WorkspaceAPI.errorMessage(data: data, response: response, error: error)
            DispatchQueue.main.async {
                guard let self else { return }
                if let data, ok {
                    self.absorb(file: decodedFile, review: decodedReview)
                    answer?(data)
                }
                if let message { withAnimation(LoopLook.spring) { self.problem = message } }
                done(ok)
                if ok { self.refresh() }
            }
        }.resume()
    }

    /// Takes in a file or review an action answered with.
    private func absorb(file: LoopReviewFileView?, review: LoopReview?) {
        if let file {
            files[file.path] = file
        }
        if let review, review.directoryId == chosenFolder, review.requestId == chosenRequest {
            withAnimation(LoopLook.spring) { self.review = review }
        }
    }
}

/// A file Revert wrote back: where, and the folder's version Undo writes it back from.
struct LoopReviewRevert: Equatable {
    let path: String
    let name: String
    let snapshotId: String

    /// The server's answer to Revert.
    struct Answer: Decodable {
        struct Undo: Decodable {
            let path: String
            let snapshotId: String
        }
        let undo: Undo
    }
}

/// A new review being put together.
struct LoopReviewDraft: Equatable {
    var folder: String?
    var paths: [String]
}

/// J and K move between a review's files, V marks the open one viewed and C opens a comment on it,
/// on the Review Changes page and never while a field is being typed in.
final class LoopReviewKeys {
    private var monitor: Any?

    func attach(_ model: LoopReviewModel) {
        detach()
        monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak model] event in
            let plain = event.modifierFlags.intersection([.command, .control, .option, .shift]).isEmpty
            guard plain, let model, model.draft == nil, event.window?.title == Loop.title,
                  !LoopSearchShortcut.typing(in: event.window) else { return event }
            switch event.charactersIgnoringModifiers?.lowercased() {
            case "j": model.stepFile(by: 1)
            case "k": model.stepFile(by: -1)
            case "v" where !event.isARepeat: model.toggleViewed()
            case "c" where !event.isARepeat: model.composeFor = model.chosenFile
            default: return event
            }
            return nil
        }
    }

    func detach() {
        if let monitor { NSEvent.removeMonitor(monitor) }
        monitor = nil
    }

    deinit { detach() }
}
