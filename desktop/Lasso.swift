//  Lasso macOS menu bar application.
//
//  A native menu selects the directories used by the local Lasso server.
//  Source suggestions, inspectors, and sharing stay available across apps.

import Cocoa
import Carbon.HIToolbox
import Security

// MARK: - Local port allocation

/// Binds a specific loopback port when it is free, so share links stay valid
/// across restarts. Returns nil when the port is already taken.
func claimPreferredPort(_ port: Int) -> Int? {
    let fd = socket(AF_INET, SOCK_STREAM, 0)
    guard fd >= 0 else { return nil }
    defer { close(fd) }
    // Match Node's listener so recently closed connections do not make a free
    // preferred port look occupied during a restart.
    var reuse: Int32 = 1
    setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &reuse, socklen_t(MemoryLayout<Int32>.size))
    var addr = sockaddr_in()
    addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
    addr.sin_family = sa_family_t(AF_INET)
    addr.sin_port = UInt16(port).bigEndian
    addr.sin_addr.s_addr = inet_addr("127.0.0.1")
    let bound = withUnsafePointer(to: &addr) { pointer in
        pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { socketAddress in
            Darwin.bind(fd, socketAddress, socklen_t(MemoryLayout<sockaddr_in>.size))
        }
    }
    guard bound == 0 else { return nil }
    var assigned = sockaddr_in()
    var length = socklen_t(MemoryLayout<sockaddr_in>.size)
    let named = withUnsafeMutablePointer(to: &assigned) { pointer in
        pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { socketAddress in
            getsockname(fd, socketAddress, &length)
        }
    }
    guard named == 0 else { return nil }
    return Int(UInt16(bigEndian: assigned.sin_port))
}

/// Let the kernel choose an unused loopback port when the preferred one is busy.
func findFreePort() -> Int? { claimPreferredPort(0) }

// MARK: - Server supervision

enum ServerState {
    case starting
    case ready
    case failed(String)
}

/// Owns the Node child process: start, health-poll, restart, and shutdown.
final class ServerController {
    private(set) var port: Int = 0
    private(set) var state: ServerState = .starting
    private var process: Process?
    private var healthCheck: URLSessionDataTask?
    /// Recent unexpected exits. A crash restarts the server on its own, but a
    /// server that keeps failing stops retrying and asks the user to look.
    private var unexpectedExits: [Date] = []
    private static let restartWindow: TimeInterval = 120
    private static let maximumAutomaticRestarts = 3
    private static let maximumLogBytes: UInt64 = 5_000_000
    /// Polls that go unanswered for this long slow down, because the server
    /// is busy reading large folders rather than failing.
    private static let patientPollingAfter: TimeInterval = 25
    /// A server that is running but has not answered at all for this long is
    /// stuck rather than busy, so the menu offers to restart it.
    private static let unresponsiveAfter: TimeInterval = 5 * 60
    private var launchAttempt = 0
    private let appDirectory: String
    private let dataDirectory: String
    private let logURL: URL
    let driveToken = UUID().uuidString + UUID().uuidString
    let apiToken = UUID().uuidString + UUID().uuidString
    /// The Node.js the server was last started with, shown in About Lasso.
    private(set) var runtime: NodeRuntime?

    var onStateChange: ((ServerState) -> Void)?

    var url: URL? {
        guard port > 0 else { return nil }
        return URL(string: "http://127.0.0.1:\(port)/")
    }

    init(appDirectory: String, dataDirectory: String, logURL: URL) {
        self.appDirectory = appDirectory
        self.dataDirectory = dataDirectory
        self.logURL = logURL
    }

    func start() {
        stop()
        runtime = nil
        transition(.starting)
        launchAttempt += 1
        let attempt = launchAttempt
        // Finding Node can run a login shell. Keep that off the main thread so
        // the menu stays responsive while Lasso starts.
        DispatchQueue.global(qos: .userInitiated).async {
            let resolution = resolveNodeRuntime(
                bundledNode: Bundle.main.url(forAuxiliaryExecutable: "node")?.path,
                recordedNode: BuildConfig.nodePath)
            DispatchQueue.main.async { [weak self] in
                guard let self, attempt == self.launchAttempt, self.process == nil else { return }
                switch resolution {
                case .found(let runtime):
                    self.runtime = runtime
                    self.launch(runtime)
                case .tooOld(let path, let version):
                    self.transition(.failed("Lasso's own Node.js could not start, and the Node.js \(version) at \(path) "
                        + "is older than \(minimumNodeMajorVersion). Reinstall Lasso, then choose Restart Server."))
                case .missing:
                    self.transition(.failed("Lasso's own Node.js could not start, and no Node.js \(minimumNodeMajorVersion) "
                        + "or newer was found. Reinstall Lasso, then choose Restart Server."))
                }
            }
        }
    }

    /// Keeps the server log from growing without bound across launches.
    private func rotateLogIfNeeded() {
        let size = (try? FileManager.default.attributesOfItem(atPath: logURL.path)[.size] as? NSNumber)?.uint64Value ?? 0
        guard size > Self.maximumLogBytes else { return }
        let previous = logURL.appendingPathExtension("1")
        try? FileManager.default.removeItem(at: previous)
        try? FileManager.default.moveItem(at: logURL, to: previous)
    }

    /// Reads or creates a 256-bit AES-GCM master key in macOS Keychain when
    /// running a Developer ID signed build (avoiding Keychain ACL prompts on
    /// ad-hoc developer rebuilds, where Node uses its 0600 per-library key).
    private static func keychainSecretsKey() -> String? {
        var code: SecCode?
        guard SecCodeCopySelf([], &code) == errSecSuccess, let code else { return nil }
        var staticCode: SecStaticCode?
        guard SecCodeCopyStaticCode(code, [], &staticCode) == errSecSuccess, let staticCode else { return nil }
        var infoRef: CFDictionary?
        guard SecCodeCopySigningInformation(staticCode, SecCSFlags(rawValue: kSecCSSigningInformation), &infoRef) == errSecSuccess,
              let info = infoRef as? [String: Any],
              let team = info[kSecCodeInfoTeamIdentifier as String] as? String,
              !team.isEmpty else {
            return nil
        }
        let service = "ca.mylasso.secrets"
        let account = "library-master-key"
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var result: AnyObject?
        if SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
           let data = result as? Data,
           let hex = String(data: data, encoding: .utf8),
           hex.count == 64 {
            return hex
        }
        var bytes = [UInt8](repeating: 0, count: 32)
        guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else { return nil }
        let hex = bytes.map { String(format: "%02x", $0) }.joined()
        let addQuery: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
            kSecValueData as String: Data(hex.utf8),
        ]
        guard SecItemAdd(addQuery as CFDictionary, nil) == errSecSuccess else { return nil }
        return hex
    }

    private func launch(_ runtime: NodeRuntime) {
        // Share links embed the port, so a stable one is preferred: links sent
        // yesterday still resolve today. Falls back to any free port.
        guard let chosen = claimPreferredPort(4319) ?? findFreePort() else {
            transition(.failed("No free local port was available."))
            return
        }
        port = chosen
        LocalAPIAuth.configure(port: chosen, token: apiToken)

        try? FileManager.default.createDirectory(atPath: dataDirectory, withIntermediateDirectories: true)
        try? FileManager.default.createDirectory(
            at: logURL.deletingLastPathComponent(), withIntermediateDirectories: true)
        rotateLogIfNeeded()

        let child = Process()
        child.executableURL = URL(fileURLWithPath: runtime.path)
        child.arguments = ["--disable-warning=ExperimentalWarning", "src/server.js"]
        // Config resolves `public/` and `migrations/` from the working directory.
        child.currentDirectoryURL = URL(fileURLWithPath: appDirectory)

        var environment = ProcessInfo.processInfo.environment
        environment["PORT"] = String(port)
        environment["LASSO_DATA_DIR"] = dataDirectory
        environment["LASSO_DRIVE_TOKEN"] = driveToken
        environment["LASSO_API_TOKEN"] = apiToken
        if let secretsKey = Self.keychainSecretsKey() {
            environment["LASSO_SECRETS_KEY"] = secretsKey
        }
        // The server stops itself if this app crashes or is force-quit, so an
        // orphan cannot keep the preferred port and database from the next launch.
        environment["LASSO_PARENT_PID"] = String(getpid())
        // Connected apps' dates and times are written as this Mac shows them.
        environment["LASSO_LOCALE"] = Locale.current.identifier
        switch Locale.current.hourCycle {
        case .zeroToEleven: environment["LASSO_HOUR_CYCLE"] = "h11"
        case .oneToTwelve: environment["LASSO_HOUR_CYCLE"] = "h12"
        case .zeroToTwentyThree: environment["LASSO_HOUR_CYCLE"] = "h23"
        case .oneToTwentyFour: environment["LASSO_HOUR_CYCLE"] = "h24"
        @unknown default: break
        }
        // Use the hosted service unless a development origin was explicitly supplied.
        environment["SHARE_BASE_URL"] = ProcessInfo.processInfo.environment["SHARE_BASE_URL"]
            ?? "https://www.mylasso.ca"
        child.environment = environment

        if !FileManager.default.fileExists(atPath: logURL.path) {
            FileManager.default.createFile(atPath: logURL.path, contents: nil)
        }
        if let handle = try? FileHandle(forWritingTo: logURL) {
            handle.seekToEndOfFile()
            // Naming the runtime shows in the log when an installed Node stood
            // in for the bundled one.
            let started = ISO8601DateFormatter().string(from: Date())
            try? handle.write(contentsOf: Data("[\(started)] Starting the server with \(runtime.summary)\n".utf8))
            child.standardOutput = handle
            child.standardError = handle
        }

        child.terminationHandler = { [weak self] finished in
            DispatchQueue.main.async {
                guard let self, self.process === finished else { return }
                self.healthCheck?.cancel()
                self.healthCheck = nil
                self.process = nil
                self.recoverFromUnexpectedExit()
            }
        }

        do {
            try child.run()
        } catch {
            transition(.failed("The server could not be launched: \(error.localizedDescription)"))
            return
        }
        process = child
        waitUntilHealthy(child, startedAt: Date())
    }

    /// Polls the local server before enabling directory controls. A server
    /// reading large folders at startup can take a while to answer; that is
    /// not a failure. Only the process exiting is, and that restarts it.
    private func waitUntilHealthy(_ child: Process, startedAt: Date) {
        guard process === child, child.isRunning,
              let url = url?.appendingPathComponent("api/health") else { return }
        var request = URLRequest(url: url)
        request.timeoutInterval = 2
        request.cachePolicy = .reloadIgnoringLocalCacheData
        healthCheck = LocalAPIAuth.dataTask(with: request) { [weak self] _, response, _ in
            DispatchQueue.main.async {
                guard let self, self.process === child, child.isRunning else { return }
                self.healthCheck = nil
                if (response as? HTTPURLResponse)?.statusCode == 200 {
                    self.transition(.ready)
                    return
                }
                let waited = Date().timeIntervalSince(startedAt)
                if waited > Self.unresponsiveAfter {
                    self.transition(.failed("The Lasso server has not answered for 5 minutes. Check the server log, then choose Restart Server."))
                    return
                }
                let patient = waited > Self.patientPollingAfter
                DispatchQueue.main.asyncAfter(deadline: .now() + (patient ? 1 : 0.25)) { [weak self] in
                    self?.waitUntilHealthy(child, startedAt: startedAt)
                }
            }
        }
        healthCheck?.resume()
    }

    /// Suggestions depend on the server, so a crash should not leave them off
    /// until someone notices. Retries back off and give up after repeated exits.
    private func recoverFromUnexpectedExit() {
        let now = Date()
        unexpectedExits = unexpectedExits.filter { now.timeIntervalSince($0) < Self.restartWindow } + [now]
        guard unexpectedExits.count <= Self.maximumAutomaticRestarts else {
            transition(.failed("The Lasso server stopped repeatedly. Check the server log, then use Restart Server."))
            return
        }
        transition(.starting)
        let delay = pow(2, Double(unexpectedExits.count - 1))
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
            guard let self, self.process == nil, case .starting = self.state else { return }
            self.start()
        }
    }

    func restart() {
        unexpectedExits = []
        start()
    }

    func stop() {
        healthCheck?.cancel()
        healthCheck = nil
        let process = self.process
        self.process = nil
        port = 0
        guard let process, process.isRunning else { return }
        process.terminationHandler = nil
        process.terminate()
        // Give the server a moment to close SQLite cleanly before exiting.
        let deadline = Date().addingTimeInterval(3)
        while process.isRunning && Date() < deadline {
            Thread.sleep(forTimeInterval: 0.05)
        }
        if process.isRunning { kill(process.processIdentifier, SIGKILL) }
    }

    private func transition(_ next: ServerState) {
        state = next
        onStateChange?(next)
    }
}

// MARK: - Application

private struct WorkDirectory {
    let id: String
    let name: String
    let rootPath: String
    let active: Bool
    let available: Bool
    let error: String?
    let issue: DirectoryIssue?
    /// What the readers could not make of some files: for the tooltip, not a badge.
    let note: String?
    /// Set while the server reads the folder.
    let progress: DirectoryProgress?
    /// Chosen and being read, but not recorded yet.
    let pending: Bool
    let fileCount: Int
    /// Files its cloud drive keeps online alone, which Lasso has not read.
    let onlyInCloud: Int

    init?(_ object: [String: Any]) {
        guard let id = object["id"] as? String,
              let rootPath = object["rootPath"] as? String else { return nil }
        self.onlyInCloud = (object["onlyInCloud"] as? NSNumber)?.intValue ?? 0
        self.id = id
        self.rootPath = rootPath
        self.name = object["name"] as? String ?? (rootPath as NSString).lastPathComponent
        self.active = object["active"] as? Bool ?? false
        self.available = object["available"] as? Bool ?? true
        self.error = object["error"] as? String
        self.issue = DirectoryIssue(object["issue"])
        self.note = (object["note"] as? [String: Any])?["message"] as? String
        self.progress = DirectoryProgress(object["indexing"])
        self.pending = object["pending"] as? Bool ?? false
        self.fileCount = (object["fileCount"] as? NSNumber)?.intValue ?? 0
    }

    /// Switched on and present, but not usable for suggestions.
    var needsAttention: Bool { active && available && !(error ?? "").isEmpty }

    var additionStatus: AddedFolderStatus {
        AddedFolderStatus(name: name, rootPath: rootPath, progress: progress, fileCount: fileCount,
                          needsAttention: needsAttention)
    }
}

/// A third-party app connected in the Connect window. Its items are indexed
/// in a folder Lasso manages, so it switches on and off like a directory.
private struct ConnectedApp {
    let id: String
    let provider: String
    let name: String
    let projectId: String?
    let status: String
    let active: Bool
    let itemCount: Int
    let lastSyncedAt: Date?
    let error: String?
    let issue: DirectoryIssue?
    let progress: DirectoryProgress?
    let settings: [String: Any]
    /// Written by an earlier Lasso, so it is read again in the current format.
    let outdated: Bool
    /// "cloud" for a cloud drive, "app" for mail, calendars and pages.
    let kind: String
    /// Files iCloud keeps online alone, which Lasso has not read.
    let onlyInCloud: Int

    private static let dates: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter
    }()

    init?(_ object: [String: Any]) {
        guard let id = object["id"] as? String, let provider = object["provider"] as? String else { return nil }
        self.id = id
        self.provider = provider
        name = object["name"] as? String ?? provider
        projectId = object["projectId"] as? String
        status = object["status"] as? String ?? "ready"
        active = object["active"] as? Bool ?? false
        itemCount = (object["itemCount"] as? NSNumber)?.intValue ?? 0
        lastSyncedAt = (object["lastSyncedAt"] as? String).flatMap(Self.dates.date(from:))
        error = object["error"] as? String
        issue = DirectoryIssue(object["issue"])
        progress = DirectoryProgress(object["indexing"])
        settings = object["settings"] as? [String: Any] ?? [:]
        outdated = object["outdated"] as? Bool ?? false
        kind = object["kind"] as? String ?? "app"
        onlyInCloud = (object["onlyInCloud"] as? NSNumber)?.intValue ?? 0
    }

    /// Signing in, reading the app or indexing what it read.
    var isBusy: Bool { status == "connecting" || status == "syncing" || progress != nil }
    var isNative: Bool { provider == "apple-calendar" }

    /// A cloud drive, listed as a cloud connector with its logo, never as a folder.
    var isCloud: Bool { kind == "cloud" }

    var symbol: String {
        if let logo = ConnectorLogo.symbolName(for: provider) { return logo }
        switch provider {
        case "outlook": return "envelope"
        case "notion": return "doc.text"
        case "ics": return "calendar.badge.plus"
        default: return "calendar"
        }
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate {
    private var statusItem: NSStatusItem!
    private var server: ServerController!
    private let statusMenu = NSMenu()
    private let statusPopover = StatusPopoverController()
    private let driveMonitor = ExternalDriveMonitor()
    private let driveMenu = ExternalDriveMenu()
    private var hasUnreadDriveChange = false
    /// How many things wait on the person, shown as a dot on the mascot.
    private let notificationCounter = StatusNotificationCounter()
    private let statusDot = StatusDotView()
    private var pendingDriveDialog = false
    private var driveNotice: ExternalDriveNoticePanel?
    private var driveNoticeDismissal: DispatchWorkItem?
    private var drivePulseTimer: Timer?

    private let inspector = SourceInspectorPanel()
    private var directories: [WorkDirectory] = []
    private var connections: [ConnectedApp] = []
    /// The cloud drives the panel offers to connect, from the workspace's state.
    private var cloudOffers: [CloudDriveOffer] = []
    private lazy var connectApps: ConnectAppsWindowController = {
        let controller = ConnectAppsWindowController()
        controller.onChange = { [weak self] in self?.refreshWorkspace() }
        controller.onClose = { [weak self] in self?.returnToMenuBar() }
        controller.calendar.onSynced = { [weak self] in self?.refreshWorkspace() }
        return controller
    }()
    /// The Loop, the library window that took the browser workspace's place on the Mac.
    private var loopLoaded = false
    /// ⇧⌘L opens The Loop from any app, as the launcher's ⌘L starts Lasso.
    private var loopHotKey: GlobalHotKey?
    private lazy var loop: LoopWindowController = {
        let controller = LoopWindowController(actions: LoopActions(
            createShareLink: { [weak self] target, anchor in self?.composeLoopShare(target, near: anchor) },
            addDirectories: { [weak self] in self?.addDirectories() },
            openSettings: { [weak self] in self?.showSettings() },
            setDirectoriesActive: { [weak self] changes in self?.setDirectoriesActive(changes) }))
        controller.onClose = { [weak self] in self?.returnToMenuBar() }
        return controller
    }()
    /// Check a Document, the provenance report for files dropped on the menu bar icon or chosen.
    private var documentCheckLoaded = false
    private var statusDrop: StatusItemDrop?
    private lazy var documentCheck: DocumentCheckWindowController = {
        let controller = DocumentCheckWindowController()
        controller.onClose = { [weak self] in self?.returnToMenuBar() }
        return controller
    }()
    /// Add Work Directories, drawn as an island that morphs while chosen folders are read.
    private let addIsland = MorphIslandRow()
    /// The folders chosen last, until the island has shown how adding them went.
    private var folderAddition: FolderAddition?
    /// Adding from the panel brings the panel back, so the island is seen at work.
    private var addingFromPanel = false
    private var workspaceRevision = ""
    private var workspaceError: String?
    private var busyMessage: String?
    private var workspaceRequest: URLSessionDataTask?
    private var workspaceGeneration = 0
    private var workspaceTimer: Timer?
    private var assistPermissionTimer: Timer?
    /// Reads how far the server has got while a directory request runs.
    private var progressTimer: Timer?
    private var progressRequest: URLSessionDataTask?
    private static let progressInterval: TimeInterval = 0.25
    private var progressFollowUp = false
    /// A switch flipped in the panel usually answers at once; its bar and busy
    /// line wait this long, so a quick change does not make the panel jump.
    private static let switchProgressDelay: TimeInterval = 5
    /// Whether the running request's busy line and bar are on show yet.
    private var isBusyShown = true
    private var busyRevealTimer: Timer?
    /// Changes asked for while a request runs unseen, sent in turn once it answers.
    private var queuedChanges: [() -> Void] = []
    /// Where a folder's or app's switch was flipped to, kept until the server answers.
    private var flippedSwitches: [String: Bool] = [:]
    /// The panel's controls stay lit while a request runs unseen; changes made then wait their turn.
    private var areControlsLocked: Bool { busyMessage != nil && isBusyShown }
    /// Folders show selection circles until Cancel, Escape, a removal or the
    /// panel closes. Chosen folders are removed together in one step.
    private var isRemovingDirectories = false
    private var removalSelection = DirectorySelection()
    private var assistActivation = AssistActivation(
        requested: UserDefaults.standard.bool(forKey: "AssistEnabled"))
    private lazy var settings: SettingsWindowController = {
        let controller = SettingsWindowController(actions: SettingsActions(
            version: { [weak self] in self?.versionLine ?? "" },
            didChange: { [weak self] in self?.rebuildMenu() }))
        // The menu bar and Dock icon show only while Settings is open, as a
        // regular app window. Closing it returns Lasso to the menu bar.
        controller.onClose = { [weak self] in self?.returnToMenuBar() }
        return controller
    }()
    private var settingsLoaded = false

    /// Lasso's online guide, opened from Help > Lasso Help.
    private static let helpURL = URL(string: "https://www.mylasso.ca/")!

    private var directoryListCollapsed: Bool {
        get { UserDefaults.standard.bool(forKey: "WorkDirectoriesCollapsed") }
        set { UserDefaults.standard.set(newValue, forKey: "WorkDirectoriesCollapsed") }
    }

    private var connectedListCollapsed: Bool {
        get { UserDefaults.standard.bool(forKey: "ConnectedAppsCollapsed") }
        set { UserDefaults.standard.set(newValue, forKey: "ConnectedAppsCollapsed") }
    }

    private var cloudListCollapsed: Bool {
        get { UserDefaults.standard.bool(forKey: "CloudDrivesCollapsed") }
        set { UserDefaults.standard.set(newValue, forKey: "CloudDrivesCollapsed") }
    }

    private func toggleColor(for directoryID: String) -> DirectoryToggleColor {
        DirectoryColorPreferences.color(for: directoryID) ?? .blue
    }

    private func setToggleColor(_ color: DirectoryToggleColor, for directoryID: String) {
        DirectoryColorPreferences.set(color, for: directoryID)
        rebuildMenu()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        LoopRename.carryOver()
        // Record only switches suggestions off; switching it off brings them back as they were asked for.
        NotificationCenter.default.addObserver(forName: RecordOnlyMode.changed, object: nil, queue: .main) { [weak self] _ in
            guard let self else { return }
            if RecordOnlyMode.isOn { GlobalAssistant.shared.disable() } else { self.reconcileAssistant() }
            self.rebuildMenu()
        }
        DispatchQueue.global(qos: .utility).async { LoopRename.removeOldCache() }
        MainMenu.install(MainMenu.Commands(
            target: self, about: #selector(showAbout), settings: #selector(showSettings),
            addDirectories: #selector(addDirectories), openLoop: #selector(openLoop),
            help: #selector(openHelp)))
        LassoTransientUI.shared.register(self, priority: 5,
            isOpen: { NSApp.modalWindow != nil || NSApp.keyWindow?.attachedSheet != nil },
            dismiss: { [weak self] in
                self?.statusMenu.cancelTrackingWithoutAnimation()
                if let sheet = NSApp.keyWindow?.attachedSheet { NSApp.endSheet(sheet, returnCode: NSApplication.ModalResponse.cancel.rawValue) }
                if NSApp.modalWindow != nil { NSApp.abortModal() }
            })
        LassoTransientUI.shared.start()
        AppearancePreference.apply()
        if ProcessInfo.processInfo.environment["LASSO_SHARE_FIXTURE"] == "1" {
            ShareComposerController.shared.showFixture()
            return
        }
        if ProcessInfo.processInfo.environment["LASSO_OVERLAY_FIXTURE"] == "1" {
            GlobalAssistant.shared.showDesignFixture()
            return
        }
        TerminalCommand.placeAtLaunch()
        // Lasso's hook in the AI coding tools on this Mac, unless switched off in Settings.
        if AIToolHooks.isOn { AIToolHooks.apply() }

        let resources = Bundle.main.resourceURL!.appendingPathComponent("app", isDirectory: true)
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Lasso", isDirectory: true)
        let data = support.appendingPathComponent("data", isDirectory: true)
        let previousData = support.deletingLastPathComponent()
            .appendingPathComponent("CoLab Dry/data", isDirectory: true)
        if !FileManager.default.fileExists(atPath: data.path),
           FileManager.default.fileExists(atPath: previousData.path) {
            do {
                try FileManager.default.createDirectory(at: support, withIntermediateDirectories: true)
                try FileManager.default.copyItem(at: previousData, to: data)
            } catch {
                NSLog("Lasso could not copy previous app history: %@", error.localizedDescription)
            }
        }
        let logs = FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Logs/Lasso/server.log")
        removeTypingLog(beside: logs)
        IdentityCarryOver.quitOldLauncher()
        LaunchHelper.start()

        loopHotKey = GlobalHotKey(keyCode: kVK_ANSI_L, modifiers: Loop.modifiers, id: 1) { [weak self] in
            FeatureTipController.shared.learned(.loop)
            self?.showLoop()
        }
        buildStatusItem()
        let tips = FeatureTipController.shared
        tips.iconFrame = { [weak self] in self?.statusItem.button?.window?.frame }
        tips.cast = { GlobalAssistant.shared.tipCast }
        tips.isActive = true
        GlobalAssistant.shared.onStateChange = { [weak self] in
            DispatchQueue.main.async { self?.rebuildMenu() }
        }
        GlobalAssistant.shared.onWorkspaceChange = { [weak self] in
            self?.refreshWorkspace()
        }
        server = ServerController(
            appDirectory: resources.path,
            dataDirectory: data.path,
            logURL: logs)
        // Drive choices are made in the menu bar panel; the monitor reports what is mounted.
        driveMonitor.onInventorySynced = { [weak self] change in
            guard let self else { return }
            self.driveMenu.refresh(base: self.server?.url)
            if let notice = change.notice { self.announceDriveChange(notice) }
        }
        driveMenu.onChange = { [weak self] in self?.rebuildMenu() }
        driveMenu.perform = { [weak self] path, body, message in
            self?.mutateWorkspace(path: path, body: body, message: message,
                                  failureTitle: "External Drive Couldn\u{2019}t Be Updated", answersWithWorkspace: false)
        }
        driveMenu.confirm = { [weak self] alert in self?.confirm(alert) ?? false }
        server.onStateChange = { [weak self] state in self?.render(state) }
        server.start()
        assistPermissionTimer = Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { [weak self] _ in
            self?.reconcileAssistant()
        }
        startHighlighting()
        workspaceTimer = Timer.scheduledTimer(withTimeInterval: 15, repeats: true) { [weak self] _ in
            self?.refreshWorkspace()
        }
    }

    /// Local dependency highlights remain available without a workspace window.
    private func startHighlighting() {
        // Text an AI wrote is bracketed in its colour; copies from AI apps are remembered for where they are pasted.
        AIAuthorshipHighlighter.shared.start()
        AIPasteWatch.shared.start()
        // Linked words copied from one document keep their sources where they are pasted.
        ReferencePasteWatch.shared.start()
        let highlighter = DependencyHighlighter.shared
        highlighter.onInspect = { [weak self] reference, rect in
            guard let self, let url = self.server.url else { return }
            self.inspector.show(reference, near: rect, serverURL: url)
        }
        GlobalAssistant.shared.inspector = inspector
        inspector.onUnlink = { reference in DependencyHighlighter.shared.unlink(id: reference.id) }
        inspector.onOpenSource = { [weak self] _ in
            self?.showError("The source file could not be opened at its recorded location.",
                            title: "The Source Couldn\u{2019}t Be Opened")
        }
        inspector.onShare = { [weak self] reference in
            guard let self, let url = self.server.url else { return }
            self.inspector.composeShare(reference, serverURL: url) { configuration, finished in
                // Persisted highlights may belong to any registered directory.
                // Resolve the object's owner instead of borrowing a menu selection.
                RecommendationUsageClient.resolveProject(serverURL: url, objectId: reference.objectId) { projectId in
                    guard let projectId else {
                        finished(.failure(NSError(domain: "LassoSharing", code: 1,
                            userInfo: [NSLocalizedDescriptionKey: "The source directory could not be resolved."])))
                        return
                    }
                    ShareClient.createShare(
                        serverURL: url, projectId: projectId, objectId: reference.objectId,
                        versionId: reference.versionId, snapshotId: reference.snapshotId, configuration: configuration
                    ) { result in finished(result) }
                }
            }
        }
        highlighter.start()
    }

    func applicationWillTerminate(_ notification: Notification) {
        LassoTransientUI.shared.stop()
        // The Loop's lasso shell outlives its window, not Lasso.
        if loopLoaded { loop.store.terminal.stop() }
        workspaceTimer?.invalidate()
        assistPermissionTimer?.invalidate()
        stopProgressPolling()
        workspaceRequest?.cancel()
        driveMonitor.stop()
        drivePulseTimer?.invalidate()
        dismissDriveNotice()
        GlobalAssistant.shared.disable()
        server?.stop()
    }

    // MARK: Native status menu

    private func buildStatusItem() {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        if let button = statusItem.button {
            button.image = StatusBadge.image(waiting: false)
            statusDot.frame = button.bounds
            statusDot.autoresizingMask = [.width, .height]
            button.addSubview(statusDot)
            button.toolTip = "Lasso work directories"
            button.target = self
            button.action = #selector(toggleStatusPopover(_:))
            button.sendAction(on: [.leftMouseUp, .rightMouseUp])
            statusDrop = StatusItemDrop(button: button) { [weak self] paths in self?.showDocumentCheck(paths: paths) }
        }
        notificationCounter.onChange = { [weak self] _ in self?.updateStatusBadge() }
        statusMenu.autoenablesItems = false
        addIsland.onHoldEnded = { [weak self] in
            self?.folderAddition = nil
            self?.rebuildMenu()
        }
        statusPopover.onWillShow = { [weak self] in self?.rebuildMenuIfNeeded() }
        statusPopover.onEscape = { [weak self] in self?.endRemovingDirectories() ?? false }
        statusPopover.onClose = { [weak self] in
            guard let self else { return }
            _ = self.endRemovingDirectories()
            self.sortSwitchedOnFirst()
        }
        updateStatusBadge()
        rebuildMenu()
    }

    /// A blue dot on the mascot while anything The Loop's bell lists, or an
    /// unread drive change, waits on the person.
    private func updateStatusBadge() {
        guard let button = statusItem?.button else { return }
        let count = notificationCounter.count + (hasUnreadDriveChange ? 1 : 0)
        if statusDot.showing != (count > 0) {
            button.image = StatusBadge.image(waiting: count > 0)
            statusDot.showing = count > 0
        }
        button.setAccessibilityTitle(count == 0 ? "Lasso" : "Lasso, \(count) waiting")
    }

    /// Directories switched off while the menu was open move below the ones
    /// that are on, ready for the next time it opens.
    private func sortSwitchedOnFirst() {
        directories = WorkspaceAPI.switchedOnFirst(directories, isOn: \.active)
        connections = WorkspaceAPI.switchedOnFirst(connections, isOn: \.active)
        rebuildMenu()
    }

    @objc private func toggleStatusPopover(_ sender: NSStatusBarButton) {
        // An unread drive change goes to its decision first.
        if hasUnreadDriveChange { openDrives(); return }
        statusPopover.toggle(relativeTo: sender)
        refreshWorkspace()
        if isServerReady { driveMenu.refresh(base: server.url) }
    }

    private var isServerReady: Bool {
        if case .ready = server?.state { return true }
        return false
    }

    private func command(_ title: String, action: Selector, key: String = "", modifiers: NSEvent.ModifierFlags = .command,
                         enabled: Bool = true) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
        item.keyEquivalentModifierMask = modifiers
        item.target = self
        item.isEnabled = enabled
        return item
    }

    private func label(_ title: String) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: nil, keyEquivalent: "")
        item.isEnabled = false
        return item
    }

    /// The panel's group for what most people rarely need: drives, other
    /// apps and removing several folders at once. It starts collapsed.
    private static let moreGroupTitle = "More"
    private static let relativeDateFormatter = RelativeDateTimeFormatter()
    /// Defers full NSView menu rebuilds while the popover is closed.
    private var menuNeedsRebuild = true

    private func rebuildMenuIfNeeded() {
        guard menuNeedsRebuild else { return }
        rebuildMenu(force: true)
    }

    private func rebuildMenu(force: Bool = false) {
        if settingsLoaded { settings.refresh() }
        guard force || statusPopover.popover.isShown else {
            menuNeedsRebuild = true
            return
        }
        menuNeedsRebuild = false
        statusMenu.removeAllItems()
        let activeCount = directories.filter { $0.active && $0.available && ($0.error ?? "").isEmpty }.count
        // An addition whose request was dropped, as when the server restarted, is over.
        if folderAddition?.outcome == .running && busyMessage == nil { folderAddition = nil }
        // While folders are added, the add control is the panel's one progress:
        // their rows and the header show no bar of their own.
        let adding = folderAddition?.outcome == .running ? folderAddition : nil
        let reading = directories.contains { $0.progress != nil && adding?.includes(rootPath: $0.rootPath) != true }
            || connections.contains { $0.progress != nil }
        // A folder being read shows its own bar; the header has one only for
        // requests no folder reports, such as a removal.
        statusMenu.addItem(headerItem(activeCount: activeCount,
                                      busy: busyMessage != nil && isBusyShown && !reading && adding == nil))
        addPermissionCommands()
        if let workspaceError {
            let item = label(workspaceError)
            item.toolTip = workspaceError
            statusMenu.addItem(item)
        }
        // Recovery belongs next to the problem, not three levels down.
        if case .failed = server?.state {
            statusMenu.addItem(command("Restart Server", action: #selector(restartServer)))
        }
        if directories.isEmpty {
            // The header says to add a folder.
            isRemovingDirectories = false
        } else {
            statusMenu.addItem(.separator())
            if isRemovingDirectories { addRemovalCommands() }
            addDirectoryRows(reading: reading, adding: adding)
        }
        addConnectedApps()
        statusMenu.addItem(.separator())
        statusMenu.addItem(addDirectoriesItem())
        statusMenu.addItem(moreGroup())
        statusMenu.addItem(.separator())
        statusMenu.addItem(command("Open \(Loop.title)", action: #selector(openLoop), key: Loop.key, modifiers: Loop.modifiers,
                                   enabled: isServerReady))
        let check = command("\(DocumentCheckWindowController.title)\u{2026}", action: #selector(openDocumentCheck), enabled: isServerReady)
        check.toolTip = "Drop a file or folder on Lasso\u{2019}s menu bar icon to check it too."
        statusMenu.addItem(check)
        // Look, Tab, apps and startup options live in Settings, not here.
        statusMenu.addItem(command("Settings\u{2026}", action: #selector(showSettings), key: ","))
        let quit = command("Quit Lasso", action: #selector(quit), key: "q")
        if LaunchHelper.state == .on {
            quit.toolTip = "Turns Lasso off. Press \(LaunchHelper.shortcut) to start it again."
        }
        statusMenu.addItem(quit)
        statusPopover.update(menu: statusMenu)
    }

    /// Add Work Directories as the island, showing how the last addition is going.
    private func addDirectoriesItem() -> NSMenuItem {
        let add = command("Add Work Directories\u{2026}", action: #selector(addDirectoriesFromPanel),
                          enabled: isServerReady && !areControlsLocked)
        add.toolTip = "Choose folders for Lasso to read. Command-click to choose several."
        addIsland.actionItem = add
        addIsland.show(folderAddition?.state(folders: directories.map(\.additionStatus)) ?? .idle)
        add.view = addIsland
        return add
    }

    /// Lasso's name and state, with Suggest While Typing as the panel's one switch.
    private func headerItem(activeCount: Int, busy: Bool) -> NSMenuItem {
        let recordOnly = RecordOnlyMode.isOn
        let assist = command("Suggest While Typing", action: #selector(toggleGlobalAssist), enabled: isServerReady && !recordOnly)
        assist.state = assistActivation.requested && !recordOnly ? .on : .off
        assist.toolTip = recordOnly ? "Record only is on in Settings: Lasso records AI writing and suggests nothing." : "Suggest While Typing"
        assist.view = StatusHeaderRow(item: assist, title: "Lasso",
                                      subtitle: statusSubtitle(activeCount: activeCount), busy: busy)
        return assist
    }

    /// What is missing before suggestions can work, next to the switch that needs it.
    private func addPermissionCommands() {
        guard assistActivation.requested, isServerReady else { return }
        if GlobalAssistant.shared.isEnabled && GlobalAssistant.shared.isAwaitingInput && !AssistPermission.hasInputMonitoring {
            statusMenu.addItem(command("Allow Input Monitoring\u{2026}", action: #selector(openAssistSettings)))
        } else if !GlobalAssistant.shared.isEnabled {
            if !AssistPermission.hasAccessibility {
                statusMenu.addItem(command(PermissionGuide.current.menuTitle, action: #selector(openAssistSettings)))
            } else if !AssistPermission.hasInputMonitoring {
                statusMenu.addItem(command("Allow Input Monitoring\u{2026}", action: #selector(openAssistSettings)))
            } else {
                statusMenu.addItem(command("Retry Suggestions", action: #selector(retryGlobalAssist)))
            }
        }
    }

    private func addDirectoryRows(reading: Bool, adding: FolderAddition?) {
        // A folder being read stays in view even in a collapsed list.
        let expanded = !directoryListCollapsed || isRemovingDirectories || reading
        let heading = command("Work Directories", action: #selector(toggleDirectoryList))
        heading.view = NativeMenuDisclosureRow(item: heading, expanded: expanded, count: directories.count)
        statusMenu.addItem(heading)
        guard expanded else { return }
        let titles = WorkspaceAPI.distinctNames(directories.map { (name: $0.name, path: $0.rootPath) })
        for (directory, title) in zip(directories, titles) {
            let note = !directory.available ? " (unavailable)"
                : directory.needsAttention ? " (needs attention)" : ""
            let item = command(title + note, action: #selector(toggleDirectory(_:)),
                               enabled: isServerReady && !areControlsLocked && directory.progress == nil)
            item.state = (flippedSwitches[directory.id] ?? directory.active) ? .on : .off
            item.representedObject = directory.id
            let usage = directory.progress != nil ? "Lasso is reading this folder."
                : directory.needsAttention ? "Click to try this folder again."
                : directory.active ? "On: suggestions include this folder." : "Off: this folder is paused."
            item.toolTip = [directory.rootPath, directory.error, directory.note,
                            CloudOnlyFiles.note(directory.onlyInCloud, in: "the cloud"), usage].compactMap { $0 }
                .joined(separator: "\n")
            item.image = NSImage(systemSymbolName: "folder", accessibilityDescription: nil)
            let id = directory.id
            let row = NativeMenuToggleRow(item: item, color: toggleColor(for: directory.id),
                                          selecting: isRemovingDirectories,
                                          selected: removalSelection.ids.contains(id)) { [weak self] color in
                self?.setToggleColor(color, for: directory.id)
            }
            row.issue = directory.issue
            row.progress = adding?.includes(rootPath: directory.rootPath) == true ? nil : directory.progress
            row.onFix = { [weak self] in self?.fixDirectory(id) }
            row.onSelect = { [weak self] extend in self?.toggleRemovalSelection(id, extendingRange: extend) }
            row.onReveal = { [weak self] in self?.revealDirectory(id) }
            let cloudOnly = directory.onlyInCloud
            row.extraActions = cloudOnly > 0 ? { [weak self] in
                [RowAction(title: CloudOnlyFiles.action(cloudOnly), enabled: self?.isServerReady == true,
                           help: CloudOnlyFiles.actionHelp) { self?.downloadCloudFiles(projectId: id) }]
            } : nil
            row.onRemove = { [weak self] in
                let remove = NSMenuItem()
                remove.representedObject = id
                self?.removeDirectory(remove)
            }
            item.view = row
            statusMenu.addItem(item)
        }
    }

    /// External drives, other apps and removing folders, collapsed until opened.
    private func moreGroup() -> NSMenuItem {
        let group = NSMenuItem(title: Self.moreGroupTitle, action: nil, keyEquivalent: "")
        group.toolTip = "External drives, mail and calendar apps, and removing work directories."
        let items = NSMenu()
        items.autoenablesItems = false
        items.addItem(driveMenu.item(ready: isServerReady, idle: !areControlsLocked))
        let connect = command("Connect 3rd Party Apps\u{2026}", action: #selector(showConnectApps), enabled: isServerReady)
        connect.toolTip = "Bring in mail, calendars and notes from Outlook, Google Calendar, Notion and more."
        items.addItem(connect)
        if !directories.isEmpty && !isRemovingDirectories {
            let remove = command("Remove Work Directories\u{2026}", action: #selector(toggleRemovingDirectories))
            remove.toolTip = "Choose one or more folders to remove from Lasso. The folders and their files are not changed."
            items.addItem(remove)
        }
        group.submenu = items
        return group
    }

    /// Cloud drives, then other connected apps, each in its own section below
    /// the folders, with the same switch and colour as a folder.
    private func addConnectedApps() {
        // The drives not connected yet are offered in the section, so it shows before any is connected.
        addConnectionSection("Cloud Drives", connections.filter(\.isCloud), collapsed: cloudListCollapsed,
                             toggle: #selector(toggleCloudList), offers: isServerReady ? CloudDriveOffer.unconnected(cloudOffers) : [])
        addConnectionSection("Connected Apps", connections.filter { !$0.isCloud }, collapsed: connectedListCollapsed,
                             toggle: #selector(toggleConnectedList))
    }

    /// A Connect row for each cloud drive not connected yet, with its logo.
    private func addCloudOffers(_ offers: [CloudDriveOffer]) {
        for offer in offers {
            let item = command(offer.title, action: #selector(connectCloudDrive(_:)), enabled: !areControlsLocked)
            item.representedObject = offer.provider
            item.image = ConnectorLogo.image(for: offer.provider)
            item.toolTip = offer.help
            statusMenu.addItem(item)
        }
    }

    private func addConnectionSection(_ title: String, _ list: [ConnectedApp], collapsed: Bool, toggle: Selector,
                                      offers: [CloudDriveOffer] = []) {
        guard !list.isEmpty || !offers.isEmpty else { return }
        statusMenu.addItem(.separator())
        // An app being read stays in view even in a collapsed list.
        let expanded = !collapsed || list.contains { $0.progress != nil }
        let heading = command(title, action: toggle)
        heading.view = NativeMenuDisclosureRow(item: heading, expanded: expanded, count: list.count)
        statusMenu.addItem(heading)
        guard expanded else { return }
        defer { addCloudOffers(offers) }
        for connection in list {
            let id = connection.id
            let signingIn = connection.status == "connecting"
            let item = command(connection.name + (signingIn ? " (signing in)" : ""), action: #selector(toggleConnection(_:)),
                               enabled: isServerReady && !areControlsLocked && connection.projectId != nil
                                && connection.progress == nil && !signingIn)
            item.state = (flippedSwitches[id] ?? connection.active) ? .on : .off
            item.representedObject = id
            let synced = connection.lastSyncedAt.map {
                "Synced " + Self.relativeDateFormatter.localizedString(for: $0, relativeTo: Date()) + "."
            }
            let usage = signingIn ? "Finish signing in, in your browser."
                : connection.progress != nil ? "Lasso is bringing in this app’s items."
                : connection.active ? "On: suggestions include this app." : "Off: this app is paused."
            item.toolTip = ["\(connection.itemCount) items.", synced, connection.error,
                            CloudOnlyFiles.note(connection.onlyInCloud, in: "iCloud"), usage].compactMap { $0 }.joined(separator: "\n")
            item.image = ConnectorLogo.menuImage(symbol: connection.symbol)
            // Inserted text is highlighted by the project it came from.
            let colorKey = connection.projectId ?? id
            let row = NativeMenuToggleRow(item: item, color: toggleColor(for: colorKey)) { [weak self] color in
                self?.setToggleColor(color, for: colorKey)
            }
            row.issue = connection.issue
            row.progress = connection.progress
            row.onFix = { [weak self] in self?.syncConnection(id) }
            row.contextActions = { [weak self] in
                let current = self?.connections.first { $0.id == id }
                let ready = self?.isServerReady == true && current?.isBusy == false
                let cloudOnly = current?.onlyInCloud ?? 0
                let download = cloudOnly > 0 ? RowAction(title: CloudOnlyFiles.action(cloudOnly), enabled: ready,
                                                         help: CloudOnlyFiles.actionHelp) {
                    if let projectId = current?.projectId { self?.downloadCloudFiles(projectId: projectId) }
                } : nil
                return (download.map { [$0, nil] } ?? []) + [
                    RowAction(title: "Sync Now", enabled: ready, help: "Read the app again now.") { self?.syncConnection(id) },
                    RowAction(title: "Open Connect Window…") { self?.showConnectApps() },
                    nil,
                    RowAction(title: "Disconnect…", enabled: self?.isServerReady == true,
                              help: "Lasso stops reading this app and forgets its items. Nothing changes in the app.") {
                        self?.disconnectConnection(id)
                    },
                ]
            }
            item.view = row
            statusMenu.addItem(item)
        }
    }

    /// The header's line: what Lasso is doing, or what it needs.
    private func statusSubtitle(activeCount: Int) -> String {
        // The add control says which folders are being added.
        if let busyMessage, isBusyShown, folderAddition?.outcome != .running { return busyMessage }
        switch server?.state {
        case .ready: break
        case .failed: return "The server is unavailable."
        default: return "Starting\u{2026}"
        }
        if directories.isEmpty { return "Add a folder of your work files to get source suggestions." }
        guard assistActivation.requested else { return "Suggestions are off." }
        if !RecordOnlyMode.isOn && !AssistPermission.hasAccessibility { return PermissionGuide.missing }
        if activeCount == 0 { return "Switch on a work directory to get suggestions." }
        return activeCount == 1 ? "Suggesting from 1 directory" : "Suggesting from \(activeCount) directories"
    }

    // MARK: Shared workspace state

    private func render(_ state: ServerState) {
        workspaceGeneration += 1
        workspaceRequest?.cancel()
        workspaceRequest = nil
        stopProgressPolling()
        busyMessage = nil
        queuedChanges = []
        flippedSwitches = [:]
        switch state {
        case .ready:
            GlobalAssistant.shared.serverURL = server.url
            DependencyHighlighter.shared.serverURL = server.url
            AIAuthorshipHighlighter.shared.serverURL = server.url
            ProfilePictureStore.shared.serverURL = server.url
            if loopLoaded { loop.store.serverURL = server.url } else { prepareLoop() }
            if documentCheckLoaded { documentCheck.store.serverURL = server.url }
            if let url = server.url { driveMonitor.start(serverURL: url, token: server.driveToken) }
            driveMenu.refresh(base: server.url)
            refreshWorkspace()
            reconcileAssistant()
        case .starting:
            driveMonitor.stop()
            GlobalAssistant.shared.serverURL = nil
            GlobalAssistant.shared.suspendWorkspace()
            workspaceError = nil
        case .failed(let message):
            driveMonitor.stop()
            GlobalAssistant.shared.serverURL = nil
            GlobalAssistant.shared.suspendWorkspace()
            workspaceError = message
        }
        rebuildMenu()
    }

    private func refreshWorkspace() {
        if isServerReady { notificationCounter.refresh(base: server.url) }
        guard isServerReady, busyMessage == nil, workspaceRequest == nil,
              let base = server.url, let url = WorkspaceAPI.stateURL(base: base) else { return }
        workspaceGeneration += 1
        let token = workspaceGeneration
        var request = URLRequest(url: url)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.timeoutInterval = 5
        workspaceRequest = LocalAPIAuth.dataTask(with: request) { [weak self] data, response, error in
            DispatchQueue.main.async {
                guard let self, token == self.workspaceGeneration else { return }
                self.workspaceRequest = nil
                if let state = self.readWorkspace(data: data, response: response) {
                    self.applyWorkspace(state)
                } else {
                    self.workspaceError = WorkspaceAPI.errorMessage(data: data, response: response, error: error)
                    self.rebuildMenu()
                }
            }
        }
        workspaceRequest?.resume()
    }

    // MARK: External drive attention

    /// Drive choices are in the menu bar panel. A review opens it on the drive
    /// waiting for a decision; the badge and notice only point the way there.
    @objc private func openDrives() {
        hasUnreadDriveChange = false
        drivePulseTimer?.invalidate()
        drivePulseTimer = nil
        statusItem.button?.alphaValue = 1
        updateStatusBadge()
        statusItem.button?.toolTip = "Lasso work directories"
        statusItem.button?.setAccessibilityLabel("Lasso")
        dismissDriveNotice()
        guard let button = statusItem.button else { return }
        statusPopover.expand(path: [Self.moreGroupTitle] + driveMenu.attentionPath)
        rebuildMenu()
        statusPopover.show(relativeTo: button)
        refreshWorkspace()
        // The list may have changed since the notice; open the drive it is about.
        driveMenu.refresh(base: isServerReady ? server.url : nil) { [weak self] in
            guard let self else { return }
            self.statusPopover.expand(path: [Self.moreGroupTitle] + self.driveMenu.attentionPath)
            self.rebuildMenu()
        }
    }

    private func announceDriveChange(_ message: String) {
        hasUnreadDriveChange = true
        guard let button = statusItem.button else { return }
        updateStatusBadge()
        button.toolTip = "Lasso — " + message
        button.setAccessibilityLabel("Lasso. " + message)
        drivePulseTimer?.invalidate()
        button.alphaValue = 1
        if !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
            var ticks = 0
            drivePulseTimer = Timer.scheduledTimer(withTimeInterval: 0.55, repeats: true) { [weak self] timer in
                ticks += 1
                self?.statusItem.button?.alphaValue = ticks.isMultiple(of: 2) ? 1 : 0.45
                if ticks >= 6 {
                    timer.invalidate()
                    self?.drivePulseTimer = nil
                    self?.statusItem.button?.alphaValue = 1
                }
            }
        }
        showDriveNotice(message)
    }

    private func showDriveNotice(_ message: String) {
        dismissDriveNotice()
        guard let button = statusItem.button, let host = button.window else { return }
        let anchor = host.convertToScreen(button.convert(button.bounds, to: nil))
        let panel = ExternalDriveNoticePanel(contentRect: NSRect(x: 0, y: 0, width: 336, height: 146),
            styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.isFloatingPanel = true
        panel.level = .statusBar
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .transient]
        panel.hidesOnDeactivate = false
        panel.isReleasedWhenClosed = false
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        let content = NSVisualEffectView(frame: panel.contentView!.bounds)
        content.material = .popover
        content.blendingMode = .behindWindow
        content.state = .active
        content.wantsLayer = true
        content.layer?.cornerRadius = 12
        content.layer?.masksToBounds = true
        let title = NSTextField(labelWithString: "External drive update")
        title.font = .systemFont(ofSize: 13, weight: .semibold)
        title.frame = NSRect(x: 16, y: 111, width: 270, height: 20)
        content.addSubview(title)
        let detail = NSTextField(wrappingLabelWithString: message)
        detail.font = .systemFont(ofSize: 12)
        detail.textColor = .secondaryLabelColor
        detail.frame = NSRect(x: 16, y: 46, width: 304, height: 60)
        content.addSubview(detail)
        let open = NSButton(title: "Review", target: self, action: #selector(openDrives))
        open.bezelStyle = .rounded
        open.frame = NSRect(x: 214, y: 12, width: 106, height: 28)
        content.addSubview(open)
        let close = NSButton(image: NSImage(systemSymbolName: "xmark", accessibilityDescription: "Dismiss")!,
            target: self, action: #selector(dismissDriveNotice))
        close.isBordered = false
        close.frame = NSRect(x: 300, y: 111, width: 20, height: 20)
        content.addSubview(close)
        panel.contentView = content
        let screen = host.screen?.visibleFrame ?? NSScreen.main?.visibleFrame ?? anchor
        let x = max(screen.minX + 8, min(anchor.maxX - 336, screen.maxX - 344))
        panel.setFrameOrigin(NSPoint(x: x, y: anchor.minY - 152))
        driveNotice = panel
        panel.orderFrontRegardless()
        let dismissal = DispatchWorkItem { [weak self] in self?.dismissDriveNotice() }
        driveNoticeDismissal = dismissal
        DispatchQueue.main.asyncAfter(deadline: .now() + 12, execute: dismissal)
    }

    @objc private func dismissDriveNotice() {
        driveNoticeDismissal?.cancel()
        driveNoticeDismissal = nil
        driveNotice?.orderOut(nil)
        driveNotice = nil
    }

    private func readWorkspace(data: Data?, response: URLResponse?) -> [String: Any]? {
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode),
              let data, let state = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              state["directories"] is [[String: Any]] else { return nil }
        return state
    }

    /// A menu bar app has no window, so a new user could miss it entirely.
    /// The first time Lasso runs with no folders, open the menu once.
    private static let welcomedKey = "WelcomedOnce"

    private func welcomeIfNeeded() {
        guard directories.isEmpty, !UserDefaults.standard.bool(forKey: Self.welcomedKey),
              let button = statusItem.button else { return }
        UserDefaults.standard.set(true, forKey: Self.welcomedKey)
        statusPopover.show(relativeTo: button)
    }

    /// Once suggestions are on and a folder can answer, the first tip shows how
    /// they work. It waits for the menu to close and for The Loop's own
    /// first-time tour, which may be on screen then.
    private func offerFirstTip(acceptedBefore: Bool) {
        let tips = FeatureTipController.shared
        tips.begin(acceptedBefore: acceptedBefore, writerChosen: GlobalAssistant.shared.writer.choice.chosenId != nil)
        guard GlobalAssistant.shared.isEnabled, !sourceScopeEntries().isEmpty, !statusPopover.popover.isShown,
              LoopTour.finished() || !(loopLoaded && loop.window?.isVisible == true) else { return }
        tips.suggestionsAreOn()
    }

    /// A directory or app was just switched from the menu: ⌥Tab is the quicker
    /// way, once there is more than one to choose from. It waits for the switch
    /// to have visibly moved.
    private func offerSwitcherTip() {
        guard GlobalAssistant.shared.isEnabled, directories.count + connections.count > 1 else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { [weak self] in
            guard let popover = self?.statusPopover.popover else { return }
            FeatureTipController.shared.switchedFromMenu(popover.isShown ? popover.contentViewController?.view.window?.frame : nil)
        }
    }

    /// Opening Lasso again while it runs shows its menu instead of nothing.
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if let button = statusItem.button { statusPopover.show(relativeTo: button) }
        return true
    }

    private func applyWorkspace(_ state: [String: Any]) {
        // Rows stay put while the menu is open; they re-sort when it closes.
        let open = statusPopover.popover.isShown
        directories = WorkspaceAPI.listed(
            (state["directories"] as? [[String: Any]] ?? []).compactMap(WorkDirectory.init), isOn: \.active,
            id: \.id, holding: open ? directories.map(\.id) : nil)
        connections = WorkspaceAPI.listed(
            (state["connections"] as? [[String: Any]] ?? []).compactMap(ConnectedApp.init), isOn: \.active,
            id: \.id, holding: open ? connections.map(\.id) : nil)
        cloudOffers = CloudDriveOffer.listed(state)
        removalSelection = removalSelection.pruned(to: directories.map(\.id))
        ConnectedSourceLinks.refresh(serverURL: server.url, signature: connections
            .map { "\($0.id):\($0.lastSyncedAt?.timeIntervalSince1970 ?? 0)" }.joined(separator: ","))
        // The Calendar app's events are read here and sent to the server.
        let calendars = connections.filter { $0.isNative && $0.active && $0.projectId != nil }
        if !calendars.isEmpty || connectAppsLoaded {
            for calendar in calendars where !calendar.outdated {
                if let date = calendar.lastSyncedAt { connectApps.calendar.noteSynced(calendar.id, at: date) }
            }
            connectApps.calendar.track(calendars.map { (id: $0.id, settings: $0.settings) }, serverURL: server.url)
            connectAppsLoaded = true
        }
        if let revision = state["revision"] as? String {
            workspaceRevision = revision
        } else if let revision = state["revision"] as? NSNumber {
            workspaceRevision = revision.stringValue
        }
        workspaceError = nil
        let activeIds = state["activeProjectIds"] as? [String]
            ?? directories.filter { $0.active && $0.available && ($0.error ?? "").isEmpty }.map(\.id)
        let uses = (state["projectUses"] as? [String: Any] ?? [:]).compactMapValues { ($0 as? NSNumber)?.intValue }
        GlobalAssistant.shared.updateSourceScope(sourceScopeEntries(), uses: uses)
        GlobalAssistant.shared.updateWorkspace(projectIds: activeIds, revision: workspaceRevision)
        rebuildMenu()
        welcomeIfNeeded()
        offerFirstTip(acceptedBefore: uses.values.contains { $0 > 0 })
        followProgress()
    }

    /// What ⌥Tab offers after All: the folders, then the connected apps, that
    /// are switched on and can answer, titled and drawn as the menu lists them.
    /// A folder Lasso is still reading for the first time cannot answer yet.
    private func sourceScopeEntries() -> [SourceScopeEntry] {
        let titles = WorkspaceAPI.distinctNames(directories.map { (name: $0.name, path: $0.rootPath) })
        let folders = zip(directories, titles).compactMap { directory, title -> SourceScopeEntry? in
            guard directory.active, directory.available, !directory.pending, (directory.error ?? "").isEmpty else { return nil }
            return SourceScopeEntry(projectId: directory.id, title: title, symbol: "folder.fill")
        }
        let apps = connections.compactMap { connection -> SourceScopeEntry? in
            guard connection.active, let projectId = connection.projectId else { return nil }
            return SourceScopeEntry(projectId: projectId, title: connection.name, symbol: connection.symbol)
        }
        return folders + apps
    }

    /// A folder the server reads on its own, such as one brought up to date
    /// at startup, is followed as closely as one the user just added.
    private func followProgress() {
        guard busyMessage == nil, !progressFollowUp,
              directories.contains(where: { $0.progress != nil }) || connections.contains(where: \.isBusy) else { return }
        progressFollowUp = true
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.progressInterval) { [weak self] in
            self?.progressFollowUp = false
            self?.refreshWorkspace()
        }
    }

    /// While a request reads folders, asks how far it has got. The request
    /// itself answers only when it is done.
    private func startProgressPolling(token: Int) {
        stopProgressPolling()
        let timer = Timer(timeInterval: Self.progressInterval, repeats: true) { [weak self] _ in
            self?.pollProgress(token: token)
        }
        RunLoop.main.add(timer, forMode: .common)
        progressTimer = timer
    }

    private func pollProgress(token: Int) {
        guard token == workspaceGeneration, busyMessage != nil, progressRequest == nil,
              let base = server.url, let url = WorkspaceAPI.stateURL(base: base) else { return }
        var request = URLRequest(url: url)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.timeoutInterval = 5
        progressRequest = LocalAPIAuth.dataTask(with: request) { [weak self] data, response, _ in
            DispatchQueue.main.async {
                guard let self else { return }
                self.progressRequest = nil
                guard token == self.workspaceGeneration, self.busyMessage != nil,
                      let state = self.readWorkspace(data: data, response: response) else { return }
                let revealing = !self.directories.contains { $0.progress != nil }
                self.applyWorkspace(state)
                if revealing { self.statusPopover.revealProgress() }
            }
        }
        progressRequest?.resume()
    }

    private func stopProgressPolling() {
        busyRevealTimer?.invalidate()
        busyRevealTimer = nil
        progressTimer?.invalidate()
        progressTimer = nil
        progressRequest?.cancel()
        progressRequest = nil
    }

    /// Adding a large folder reads and indexes every file before answering.
    private static let indexingRequestTimeout: TimeInterval = 30 * 60

    /// A drive request answers with the drive, not the workspace
    /// (`answersWithWorkspace` false); the workspace is read again afterwards.
    private func mutateWorkspace(path: String, method: String = "POST", body: [String: Any]? = nil, message: String,
                                 failureTitle: String = "Work Directories Couldn\u{2019}t Be Updated",
                                 answersWithWorkspace: Bool = true, showsProgressAfter delay: TimeInterval = 0,
                                 finished: ((Bool) -> Void)? = nil) {
        if isServerReady, busyMessage != nil, !isBusyShown {
            queuedChanges = queuedChanges + [{ [weak self] in
                self?.mutateWorkspace(path: path, method: method, body: body, message: message, failureTitle: failureTitle,
                                      answersWithWorkspace: answersWithWorkspace, showsProgressAfter: delay, finished: finished)
            }]
            return
        }
        guard isServerReady, busyMessage == nil, let base = server.url else {
            if let finished {
                finished(false)
                rebuildMenu()
            }
            return
        }
        workspaceGeneration += 1
        let token = workspaceGeneration
        workspaceRequest?.cancel()
        busyMessage = message
        isBusyShown = delay <= 0
        workspaceError = nil
        // In-flight predictions cannot outlive a directory selection change.
        GlobalAssistant.shared.suspendWorkspace()
        rebuildMenu()
        // The issue card closes when its button is pressed. Bring the progress
        // header into view even when that folder was below the menu's fold.
        if isBusyShown { statusPopover.revealProgress() }
        var request = URLRequest(url: base.appendingPathComponent(path))
        request.httpMethod = method
        request.timeoutInterval = method == "DELETE" ? 120 : Self.indexingRequestTimeout
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "content-type")
            request.httpBody = try? JSONSerialization.data(withJSONObject: body)
        }
        workspaceRequest = LocalAPIAuth.dataTask(with: request) { [weak self] data, response, error in
            DispatchQueue.main.async {
                guard let self, token == self.workspaceGeneration else { return }
                self.workspaceRequest = nil
                self.stopProgressPolling()
                self.busyMessage = nil
                let succeeded = error == nil && (response as? HTTPURLResponse).map { (200..<300).contains($0.statusCode) } == true
                if !answersWithWorkspace { self.driveMenu.refresh(base: self.server.url) }
                if answersWithWorkspace, let state = self.readWorkspace(data: data, response: response) {
                    finished?(true)
                    self.applyWorkspace(state)
                } else if !answersWithWorkspace && succeeded {
                    finished?(true)
                    self.rebuildMenu()
                    self.refreshWorkspace()
                } else {
                    finished?(false)
                    let message = WorkspaceAPI.errorMessage(data: data, response: response, error: error)
                    self.workspaceError = message
                    self.rebuildMenu()
                    self.showError(message, title: failureTitle)
                    self.refreshWorkspace()
                }
                self.sendQueuedChange()
            }
        }
        workspaceRequest?.resume()
        if isBusyShown {
            startProgressPolling(token: token)
        } else {
            revealBusy(token: token, after: delay)
        }
    }

    /// Sends the next change made while the last request ran, once nothing else runs.
    private func sendQueuedChange() {
        guard busyMessage == nil, let next = queuedChanges.first else { return }
        queuedChanges = Array(queuedChanges.dropFirst())
        next()
    }

    /// Keeps a flipped switch where it was flipped to until its request answers.
    private func flipSwitch(_ id: String, to active: Bool) -> (Bool) -> Void {
        flippedSwitches = flippedSwitches.merging([id: active]) { _, new in new }
        return { [weak self] _ in
            // A later flip of the same switch keeps its own position.
            guard let self, self.flippedSwitches[id] == active else { return }
            self.flippedSwitches = self.flippedSwitches.filter { $0.key != id }
        }
    }

    /// Shows a request's busy line and bar once it has run longer than `delay`.
    private func revealBusy(token: Int, after delay: TimeInterval) {
        stopProgressPolling()
        let timer = Timer(timeInterval: delay, repeats: false) { [weak self] _ in
            guard let self, token == self.workspaceGeneration, self.busyMessage != nil else { return }
            self.isBusyShown = true
            self.rebuildMenu()
            self.statusPopover.revealProgress()
            self.startProgressPolling(token: token)
        }
        RunLoop.main.add(timer, forMode: .common)
        busyRevealTimer = timer
    }

    @objc private func addDirectoriesFromPanel() {
        addingFromPanel = true
        addDirectories()
    }

    @objc private func addDirectories() {
        let fromPanel = addingFromPanel
        addingFromPanel = false
        guard isServerReady, !areControlsLocked else { return }
        let panel = NSOpenPanel()
        panel.title = "Add Work Directories"
        panel.message = "Choose the folders Lasso should use. Command-click to select several, or Shift-click to select a range."
        panel.prompt = "Add Directories"
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.allowsMultipleSelection = true
        panel.canCreateDirectories = false
        NSApp.activate(ignoringOtherApps: true)
        panel.begin { [weak self] response in
            guard let self, response == .OK else { return }
            let urls = panel.urls
            // The panel is open before the request starts, so the island is seen to morph.
            if fromPanel, let button = self.statusItem.button { self.statusPopover.show(relativeTo: button) }
            self.folderAddition = FolderAddition(paths: urls.map(\.path))
            self.mutateWorkspace(path: "api/workspace/directories",
                                 body: WorkspaceAPI.addDirectoriesBody(urls.map(\.path)),
                                 message: urls.count == 1 ? "Adding \(urls[0].lastPathComponent)\u{2026}"
                                     : "Adding \(urls.count) directories\u{2026}") { [weak self] succeeded in
                self?.folderAddition?.outcome = succeeded ? .succeeded : .failed
            }
        }
    }

    @objc private func toggleDirectory(_ sender: NSMenuItem) {
        guard let id = sender.representedObject as? String,
              let directory = directories.first(where: { $0.id == id }) else { return }
        // A folder that is on but failed to start is retried, not paused:
        // pausing it would take a second click to get it working.
        // A switch flipped while an earlier change runs turns from where it was flipped to.
        let activate = flippedSwitches[id].map { !$0 } ?? (!directory.active || directory.needsAttention)
        mutateWorkspace(path: "api/workspace/directories/" + id,
                        body: WorkspaceAPI.toggleDirectoryBody(active: activate),
                        message: activate ? "Activating and indexing directory…" : "Pausing directory…",
                        showsProgressAfter: Self.switchProgressDelay, finished: flipSwitch(id, to: activate))
        offerSwitcherTip()
    }

    /// Pauses and resumes all changed directories in a single batched server request
    /// and refreshes The Loop once on completion.
    private func setDirectoriesActive(_ changes: [LoopDirectoryChange]) {
        guard !changes.isEmpty else { return }
        let message = changes.count == 1
            ? (changes[0].active ? "Activating and indexing directory\u{2026}" : "Pausing directory\u{2026}")
            : "Updating \(changes.count) directories\u{2026}"
        let payload = WorkspaceAPI.batchToggleDirectoriesBody(changes.map { (id: $0.id, active: $0.active) })
        mutateWorkspace(path: "api/workspace/directories/batch",
                        body: payload,
                        message: message,
                        showsProgressAfter: Self.switchProgressDelay) { [weak self] _ in
            self?.loop.store.reload()
        }
    }

    /// Applies the fix Lasso offers for a folder's issue, such as re-reading its files.
    private func fixDirectory(_ id: String) {
        guard let directory = directories.first(where: { $0.id == id }),
              let fix = directory.issue?.fixLabel else { return }
        let action = fix == "Re-read Files" ? "Re-reading" : "Retrying"
        mutateWorkspace(path: WorkspaceAPI.fixDirectoryPath(id), body: WorkspaceAPI.fixDirectoryBody(),
                        message: "\(action) \(directory.name)…")
    }

    /// Takes a folder out of Lasso. Nothing on disk changes, and its history
    /// is kept, so adding the same folder again restores it.
    @objc private func removeDirectory(_ sender: NSMenuItem) {
        guard let id = sender.representedObject as? String,
              let index = directories.firstIndex(where: { $0.id == id }) else { return }
        let directory = directories[index]
        let name = WorkspaceAPI.distinctNames(directories.map { (name: $0.name, path: $0.rootPath) })[index]
        guard confirmRemoval(of: [name]) else { return }
        mutateWorkspace(path: "api/workspace/directories/" + id, method: "DELETE",
                        message: "Removing \(directory.name)…")
    }

    /// Selection mode puts its commands where "Remove Work Directories…" was,
    /// above the list, so they stay in view while the list scrolls.
    private func addRemovalCommands() {
        let order = directories.map(\.id)
        let count = removalSelection.ordered(order).count
        let ready = isServerReady && !areControlsLocked
        let remove = command(WorkspaceAPI.removalCommandTitle(count: count),
                             action: #selector(removeSelectedDirectories), enabled: ready && count > 0)
        remove.toolTip = count == 0 ? "Click folders below to select them. Shift-click selects a range."
            : "The folders and their files are not changed."
        statusMenu.addItem(remove)
        let everySelected = removalSelection.containsAll(order)
        statusMenu.addItem(command(everySelected ? "Deselect All" : "Select All",
                                   action: #selector(toggleSelectAllForRemoval)))
        statusMenu.addItem(command("Cancel", action: #selector(toggleRemovingDirectories)))
    }

    private func toggleRemovalSelection(_ id: String, extendingRange: Bool) {
        guard isRemovingDirectories else { return }
        removalSelection = removalSelection.toggling(id, in: directories.map(\.id), extendingRange: extendingRange)
        rebuildMenu()
    }

    @objc private func toggleSelectAllForRemoval() {
        let order = directories.map(\.id)
        removalSelection = removalSelection.containsAll(order) ? DirectorySelection() : removalSelection.selectingAll(order)
        rebuildMenu()
    }

    /// Removes every selected folder in one request, after one confirmation.
    @objc private func removeSelectedDirectories() {
        let ids = removalSelection.ordered(directories.map(\.id))
        let shown = Dictionary(uniqueKeysWithValues: zip(directories.map(\.id),
            WorkspaceAPI.distinctNames(directories.map { (name: $0.name, path: $0.rootPath) })))
        let names = ids.compactMap { shown[$0] }
        guard !ids.isEmpty, isServerReady, !areControlsLocked, confirmRemoval(of: names) else { return }
        isRemovingDirectories = false
        removalSelection = DirectorySelection()
        mutateWorkspace(path: "api/workspace/directories", method: "DELETE",
                        body: WorkspaceAPI.removeDirectoriesBody(ids),
                        message: ids.count == 1 ? "Removing \(names[0])…" : "Removing \(ids.count) directories…")
    }

    /// Asks before removing. The panel stays open behind the alert.
    private func confirmRemoval(of names: [String]) -> Bool {
        let text = WorkspaceAPI.removalConfirmation(names: names)
        let alert = NSAlert()
        alert.messageText = text.message
        alert.informativeText = text.details
        alert.alertStyle = .warning
        let remove = alert.addButton(withTitle: "Remove")
        remove.hasDestructiveAction = true
        alert.addButton(withTitle: "Cancel")
        return confirm(alert)
    }

    /// True when the alert's first button is chosen. The panel stays open behind it.
    private func confirm(_ alert: NSAlert) -> Bool {
        NSApp.activate(ignoringOtherApps: true)
        return statusPopover.holdingOpen { alert.runModal() } == .alertFirstButtonReturn
    }

    private func revealDirectory(_ id: String) {
        guard let directory = directories.first(where: { $0.id == id }), directory.available else { return }
        NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: directory.rootPath)])
    }

    @objc private func toggleRemovingDirectories() {
        isRemovingDirectories.toggle()
        removalSelection = DirectorySelection()
        rebuildMenu()
    }

    /// Leaves selection mode. Returns false when it was not on.
    private func endRemovingDirectories() -> Bool {
        guard isRemovingDirectories else { return false }
        isRemovingDirectories = false
        removalSelection = DirectorySelection()
        rebuildMenu()
        return true
    }

    @objc private func toggleDirectoryList() {
        directoryListCollapsed.toggle()
        rebuildMenu()
    }

    // MARK: Connected apps

    /// Whether the Connect window's controller exists, so tracking Calendar
    /// does not create it for someone who never connected one.
    private var connectAppsLoaded = false

    @objc private func showConnectApps() { openConnectApps(starting: nil) }

    /// Opens the Connect window, at one provider's flow when `provider` is given.
    private func openConnectApps(starting provider: String?) {
        guard isServerReady, let url = server.url else { return }
        connectAppsLoaded = true
        statusPopover.popover.performClose(nil)
        // Like Settings, the window is a regular app window while it is open.
        NSApp.setActivationPolicy(.regular)
        DispatchQueue.main.async { [weak self] in self?.connectApps.show(serverURL: url, starting: provider) }
    }

    /// A Cloud Drives Connect row: iCloud Drive connects at once, a drive whose
    /// sign-in is ready opens it in the browser, and one without its app
    /// registration opens the Connect window at that provider's setup.
    @objc private func connectCloudDrive(_ sender: NSMenuItem) {
        guard let provider = sender.representedObject as? String,
              let offer = cloudOffers.first(where: { $0.provider == provider }) else { return }
        switch offer.step {
        case .setUp:
            openConnectApps(starting: provider)
        case .addFolder:
            mutateWorkspace(path: "api/connections", body: ["provider": provider], message: "Connecting \(offer.name)\u{2026}",
                            failureTitle: "\(offer.name) Couldn\u{2019}t Be Connected", answersWithWorkspace: false)
        case .signIn:
            startCloudSignIn(offer)
        }
    }

    /// Starts the sign-in the Connect window would, and opens its page in the browser.
    private func startCloudSignIn(_ offer: CloudDriveOffer) {
        guard isServerReady, let base = server.url else { return }
        var request = URLRequest(url: base.appendingPathComponent("api/connections"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "content-type")
        request.httpBody = try? JSONSerialization.data(withJSONObject: ["provider": offer.provider])
        LocalAPIAuth.dataTask(with: request) { [weak self] data, response, error in
            DispatchQueue.main.async {
                guard let self else { return }
                let status = (response as? HTTPURLResponse)?.statusCode ?? 0
                let answer = data.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]
                if let text = answer?["authorizeUrl"] as? String, let url = URL(string: text),
                   ["http", "https"].contains(url.scheme?.lowercased() ?? "") {
                    self.statusPopover.popover.performClose(nil)
                    NSWorkspace.shared.open(url)
                } else if status == 409 {
                    // The registration went missing meanwhile: set it up in the window.
                    self.openConnectApps(starting: offer.provider)
                } else {
                    self.showError(WorkspaceAPI.errorMessage(data: data, response: response, error: error),
                                   title: "\(offer.name) Sign-In Couldn\u{2019}t Start")
                }
                self.refreshWorkspace()
            }
        }.resume()
    }

    /// Has macOS download a folder's files kept only in the cloud; the server reads them once they arrive.
    private func downloadCloudFiles(projectId: String) {
        guard isServerReady, let base = server.url else { return }
        var request = URLRequest(url: base.appendingPathComponent("api/workspace/directories/\(projectId)/download"))
        request.httpMethod = "POST"
        LocalAPIAuth.dataTask(with: request) { [weak self] data, response, error in
            DispatchQueue.main.async {
                guard let self else { return }
                let status = (response as? HTTPURLResponse)?.statusCode ?? 0
                if !(200..<300).contains(status) {
                    self.showError(WorkspaceAPI.errorMessage(data: data, response: response, error: error),
                                   title: "The Files Couldn\u{2019}t Be Downloaded")
                }
                self.refreshWorkspace()
            }
        }.resume()
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [weak self] in self?.refreshWorkspace() }
    }

    /// Back to the menu bar alone once no Lasso window is open.
    private func returnToMenuBar() {
        // A window still counts as visible while it closes, so look once it has gone.
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            let settingsOpen = self.settingsLoaded && self.settings.window?.isVisible == true
            let connectOpen = self.connectAppsLoaded && self.connectApps.isVisible
            let loopOpen = self.loopLoaded && self.loop.isVisible
            let checkOpen = self.documentCheckLoaded && self.documentCheck.isVisible
            if !settingsOpen && !connectOpen && !loopOpen && !checkOpen { NSApp.setActivationPolicy(.accessory) }
        }
    }

    @objc private func toggleConnectedList() {
        connectedListCollapsed.toggle()
        rebuildMenu()
    }

    @objc private func toggleCloudList() {
        cloudListCollapsed.toggle()
        rebuildMenu()
    }

    @objc private func toggleConnection(_ sender: NSMenuItem) {
        guard let id = sender.representedObject as? String,
              let connection = connections.first(where: { $0.id == id }) else { return }
        let activate = !(flippedSwitches[id] ?? connection.active)
        mutateWorkspace(path: "api/connections/" + id, body: ["active": activate],
                        message: activate ? "Switching on \(connection.name)…" : "Pausing \(connection.name)…",
                        failureTitle: "The Connected App Couldn\u{2019}t Be Updated",
                        showsProgressAfter: Self.switchProgressDelay, finished: flipSwitch(id, to: activate))
        offerSwitcherTip()
    }

    /// Reads the app again. Its row shows how far that has got.
    private func syncConnection(_ id: String) {
        guard isServerReady, let base = server.url, let connection = connections.first(where: { $0.id == id }) else { return }
        if connection.isNative {
            connectAppsLoaded = true
            connectApps.calendar.sync(connectionId: id, settings: connection.settings, serverURL: base) { [weak self] result in
                if case .failure(let error) = result {
                    self?.showError(error.localizedDescription, title: "Calendar Couldn\u{2019}t Be Read")
                }
                self?.refreshWorkspace()
            }
        } else {
            var request = URLRequest(url: base.appendingPathComponent("api/connections/\(id)/sync"))
            request.httpMethod = "POST"
            request.timeoutInterval = Self.indexingRequestTimeout
            // The row follows the sync through the workspace; the answer only ends it.
            LocalAPIAuth.dataTask(with: request) { [weak self] _, _, _ in
                DispatchQueue.main.async { self?.refreshWorkspace() }
            }.resume()
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [weak self] in self?.refreshWorkspace() }
    }

    /// Stops reading the app and forgets what Lasso brought in from it.
    private func disconnectConnection(_ id: String) {
        guard let connection = connections.first(where: { $0.id == id }) else { return }
        let alert = NSAlert()
        alert.messageText = "Disconnect \(connection.name)?"
        alert.informativeText = "Lasso stops reading it and removes the copy of its items from this Mac. Nothing changes in the app itself, and you can connect it again any time."
        alert.alertStyle = .warning
        let disconnect = alert.addButton(withTitle: "Disconnect")
        disconnect.hasDestructiveAction = true
        alert.addButton(withTitle: "Cancel")
        NSApp.activate(ignoringOtherApps: true)
        guard statusPopover.holdingOpen({ alert.runModal() }) == .alertFirstButtonReturn else { return }
        mutateWorkspace(path: "api/connections/" + id, method: "DELETE", message: "Disconnecting \(connection.name)…",
                        failureTitle: "The App Couldn\u{2019}t Be Disconnected")
    }

    @objc private func toggleGlobalAssist() {
        let assistant = GlobalAssistant.shared
        assistActivation.setRequested(!assistActivation.requested)
        UserDefaults.standard.set(assistActivation.requested, forKey: "AssistEnabled")
        if !assistActivation.requested {
            assistant.disable()
        } else {
            reconcileAssistant(userInitiated: true)
        }
        rebuildMenu()
    }

    private func reconcileAssistant(userInitiated: Bool = false) {
        guard assistActivation.requested, !RecordOnlyMode.isOn else { return }
        let assistant = GlobalAssistant.shared
        let accessibility = AssistPermission.hasAccessibility
        if assistant.isEnabled && !accessibility {
            assistant.disable()
        }
        guard assistActivation.shouldAttempt(
            serverReady: isServerReady, accessibility: accessibility,
            inputMonitoring: AssistPermission.hasInputMonitoring,
            running: assistant.isEnabled, userInitiated: userInitiated) else { return }
        assistant.serverURL = server?.url
        let guide = PermissionGuide.current
        if userInitiated && !accessibility && guide.offersChosenApps && !explainPermission(guide, proceed: "Continue") {
            rebuildMenu()
            return
        }
        let problem = assistant.enable(requestPermissions: userInitiated)
        // macOS shows its own prompt for a first request. A stale approval from
        // an earlier build, or a missing Input Monitoring grant, needs steps
        // that only this message explains.
        if userInitiated, let problem,
           (assistant.lastProblem?.stale == true && !guide.offersChosenApps) || assistant.lastProblem?.service == "Input Monitoring" {
            showError(problem, title: "Suggestions Need Permission")
        }
        rebuildMenu()
    }

    @objc private func retryGlobalAssist() {
        reconcileAssistant(userInitiated: true)
    }

    /// Says why Lasso asks and which of macOS's choices lets it work. True to go on.
    private func explainPermission(_ guide: PermissionGuide, proceed: String) -> Bool {
        let alert = NSAlert()
        alert.messageText = PermissionGuide.title
        alert.informativeText = guide.explanation
        alert.addButton(withTitle: proceed)
        alert.addButton(withTitle: "Not Now")
        return confirm(alert)
    }

    @objc private func openAssistSettings() {
        if !AssistPermission.hasAccessibility {
            let guide = PermissionGuide.current
            guard !guide.offersChosenApps || explainPermission(guide, proceed: "Open System Settings") else { return }
            AssistPermission.openSettings("Privacy_Accessibility")
        } else {
            // One path at a time: the system prompt while macOS can still show
            // it, otherwise Settings. Both at once ask for the same thing twice.
            AssistPermission.askForInputMonitoring()
        }
    }

    /// The title says what happened; macOS already shows Lasso's icon.
    private func showError(_ message: String, title: String) {
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = message
        alert.alertStyle = .warning
        alert.addButton(withTitle: "OK")
        NSApp.activate(ignoringOtherApps: true)
        alert.runModal()
    }

    @objc private func openLoop() {
        // Clicked rather than by its shortcut, and not into its first-time tour.
        let clicked = [.leftMouseUp, .leftMouseDown].contains(NSApp.currentEvent?.type)
        showLoop()
        guard clicked, LoopTour.finished() else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { FeatureTipController.shared.openedLoopByHand() }
    }

    @objc private func openDocumentCheck() { showDocumentCheck(paths: []) }

    /// Check a Document opens as a regular app window, checking `paths` when given.
    private func showDocumentCheck(paths: [String]) {
        documentCheckLoaded = true
        statusPopover.popover.performClose(nil)
        NSApp.setActivationPolicy(.regular)
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.documentCheck.show(paths: paths, serverURL: self.isServerReady ? self.server.url : nil)
        }
    }

    /// A moment after the server is ready, The Loop's window is made and its
    /// library read, hidden, so opening it later shows it at once: made on
    /// demand, it held the screen for about a second.
    private func prepareLoop() {
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.loopPrepareDelay) { [weak self] in
            guard let self, !self.loopLoaded, self.isServerReady, let url = self.server.url else { return }
            self.loopLoaded = true
            self.loop.prepare(serverURL: url)
        }
    }

    /// Long enough for Lasso's own start to settle first.
    private static let loopPrepareDelay: TimeInterval = 3

    /// The Loop opens as a regular app window, like Settings, on `section` when given.
    private func showLoop(section: LoopStore.Section? = nil) {
        loopLoaded = true
        statusPopover.popover.performClose(nil)
        NSApp.setActivationPolicy(.regular)
        // As for Settings: the window shows on the next turn, once the policy has applied.
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.loop.show(section: section, serverURL: self.isServerReady ? self.server.url : nil)
        }
    }

    /// A share link for a whole file, from The Loop, through the same composer as suggestions.
    private func composeLoopShare(_ target: LoopShareTarget, near anchor: NSRect) {
        guard isServerReady, let url = server.url else { return }
        ShareComposerController.shared.show(
            objectId: target.objectId, versionId: target.versionId, label: target.label, sourcePath: target.path,
            near: anchor, serverURL: url, projectId: target.projectId,
            copyAction: { [weak self] configuration, finished in
                ShareClient.createShare(serverURL: url, projectId: target.projectId, objectId: target.objectId,
                                        versionId: target.versionId, configuration: configuration) { result in
                    finished(result)
                    DispatchQueue.main.async { self?.loop.store.reload() }
                }
            })
    }

    @objc private func restartServer() { server.restart() }

    @objc private func showAbout() {
        NSApp.activate(ignoringOtherApps: true)
        let credits = ["Source-backed suggestions from your own files. Everything stays on this Mac.",
                       server.runtime.map { "Server: \($0.summary)" }].compactMap { $0 }
        NSApp.orderFrontStandardAboutPanel(options: [
            .credits: NSAttributedString(string: credits.joined(separator: "\n\n"),
                                         attributes: [.font: NSFont.systemFont(ofSize: 11),
                                                      .foregroundColor: NSColor.secondaryLabelColor]),
        ])
    }

    /// The bottom line of Settings, which takes the place of About in the panel.
    private var versionLine: String {
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "?"
        return ["\(MainMenu.appName) \(version)", server?.runtime.map { "Server: \($0.summary)" }]
            .compactMap { $0 }.joined(separator: " \u{00B7} ")
    }

    /// Lasso no longer records a typing log; an old one is only taking space.
    private func removeTypingLog(beside serverLog: URL) {
        let folder = serverLog.deletingLastPathComponent()
        for name in ["assist.log", "assist.log.1"] {
            let file = folder.appendingPathComponent(name)
            guard FileManager.default.fileExists(atPath: file.path) else { continue }
            do { try FileManager.default.removeItem(at: file) } catch {
                NSLog("Lasso could not remove its old typing log: %@", error.localizedDescription)
            }
        }
        UserDefaults.standard.removeObject(forKey: "AssistDebug")
    }

    @objc private func showSettings() {
        settingsLoaded = true
        NSApp.setActivationPolicy(.regular)
        // Activating in the same turn as the policy change can leave the menu
        // bar without the app in front, so show the window on the next turn.
        DispatchQueue.main.async { [weak self] in self?.settings.show() }
    }

    @objc private func openHelp() { NSWorkspace.shared.open(Self.helpURL) }

    @objc private func quit() { NSApp.terminate(nil) }
}

@main
struct LassoApp {
    static func main() {
        let application = NSApplication.shared
        #if BROWSER_GEOMETRY_TEST
        if BrowserGeometryRegression.run(arguments: CommandLine.arguments) { return }
        #endif
        // Before anything reads a setting, the delegate's own properties included.
        IdentityCarryOver.settings()
        // Held for the lifetime of run(), which only returns on quit.
        let delegate = AppDelegate()
        application.delegate = delegate
        application.setActivationPolicy(.accessory)
        application.run()
    }
}
