// The account row at the foot of The Loop's sidebar, as Orca and Up keep the
// person there: "Sign in to Lasso" while signed out, the person's tag, name and
// address once signed in, with Manage Account and Sign Out in its menu.
//
// Signing in opens mylasso.ca/account/ in the browser (the local server makes
// the address, src/account/account-link.js). While that page is open the row
// asks this Mac's own server every second and a half whether it has finished;
// the site itself is asked only once a launch, and only when signed in, to
// learn whether the account was signed out from elsewhere.

import Cocoa
import SwiftUI

final class LoopAccountModel: ObservableObject {
    @Published private(set) var status = LoopAccountStatus.signedOut
    /// The browser is open on the sign-in page and this Mac waits for it.
    @Published private(set) var waiting = false
    @Published var problem: String?

    var serverURL: URL? {
        didSet { if serverURL != oldValue, serverURL != nil { refresh(check: !checked) } }
    }

    private let session: URLSession
    private var poll: Timer?
    private var waitingSince = Date.distantPast
    /// Whether the site has been asked about the token since Lasso started.
    private var checked = false
    /// How long the row waits on the browser: the server's own limit.
    private static let longestWait: TimeInterval = 15 * 60

    init(session: URLSession = .shared) {
        self.session = session
    }

    deinit { poll?.invalidate() }

    /// What the server knows. With `check`, the server first asks the site whether the token still works.
    func refresh(check: Bool = false, then done: ((LoopAccountStatus) -> Void)? = nil) {
        guard let serverURL else { return }
        var components = URLComponents(url: serverURL.appendingPathComponent("api/account"), resolvingAgainstBaseURL: false)
        if check { components?.queryItems = [URLQueryItem(name: "check", value: "1")] }
        guard let url = components?.url else { return }
        if check { checked = true }
        LocalAPIAuth.dataTask(with: url, in: session) { [weak self] data, response, _ in
            let ok = (response as? HTTPURLResponse)?.statusCode == 200
            let status = ok ? data.flatMap(LoopAccountStatus.decode) : nil
            DispatchQueue.main.async {
                guard let self, let status else { return }
                withAnimation(LoopLook.spring) { self.status = status }
                done?(status)
            }
        }.resume()
    }

    /// Opens the site's sign-in page in the browser and waits for it to come back.
    func signIn() {
        guard let serverURL else { problem = "Lasso\u{2019}s server isn\u{2019}t ready yet."; return }
        problem = nil
        var request = URLRequest(url: serverURL.appendingPathComponent("api/account/sign-in"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "content-type")
        request.httpBody = try? JSONSerialization.data(withJSONObject: ["deviceName": Host.current().localizedName ?? "Mac"])
        request.timeoutInterval = 15
        LocalAPIAuth.dataTask(with: request, in: session) { [weak self] data, response, error in
            let ok = (response as? HTTPURLResponse)?.statusCode == 200
            let page = ok ? (data.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any])?["url"] as? String : nil
            let message = ok ? nil : WorkspaceAPI.errorMessage(data: data, response: response, error: error)
            DispatchQueue.main.async {
                guard let self else { return }
                guard let page, let url = URL(string: page), url.scheme == "https" || url.host == "localhost" || url.host == "127.0.0.1" else {
                    self.problem = message ?? "Lasso couldn\u{2019}t start signing in."
                    return
                }
                NSWorkspace.shared.open(url)
                self.startWaiting()
            }
        }.resume()
    }

    /// Stops waiting on the browser. A sign-in finished there later still counts.
    func stopWaiting() {
        poll?.invalidate()
        poll = nil
        withAnimation(LoopLook.spring) { waiting = false }
    }

    private func startWaiting() {
        waitingSince = Date()
        withAnimation(LoopLook.spring) { waiting = true }
        poll?.invalidate()
        poll = Timer.scheduledTimer(withTimeInterval: 1.5, repeats: true) { [weak self] _ in
            guard let self else { return }
            if Date().timeIntervalSince(self.waitingSince) > Self.longestWait { return self.stopWaiting() }
            self.refresh { status in
                guard status.signedIn || !status.signingIn else { return }
                self.stopWaiting()
                // Back from the browser to Lasso, with the person signed in.
                if status.signedIn { NSApp.activate(ignoringOtherApps: true) }
            }
        }
    }

    func signOut() {
        guard let serverURL else { return }
        var request = URLRequest(url: serverURL.appendingPathComponent("api/account/sign-out"))
        request.httpMethod = "POST"
        request.timeoutInterval = 15
        LocalAPIAuth.dataTask(with: request, in: session) { [weak self] data, response, _ in
            let status = (response as? HTTPURLResponse)?.statusCode == 200 ? data.flatMap(LoopAccountStatus.decode) : nil
            DispatchQueue.main.async {
                guard let self else { return }
                if let status { withAnimation(LoopLook.spring) { self.status = status } } else { self.refresh() }
            }
        }.resume()
    }

    func manage() {
        if let page = status.accountPage { NSWorkspace.shared.open(page) }
    }
}

/// The row itself, above the foot's icons.
struct LoopAccountRow: View {
    @ObservedObject var account: LoopAccountModel

    var body: some View {
        Group {
            if account.status.signedIn {
                Menu {
                    Button("Manage Account\u{2026}", action: account.manage)
                    Divider()
                    Button("Sign Out", action: account.signOut)
                } label: {
                    LoopHover { hovering in
                        label.background(RoundedRectangle(cornerRadius: 9, style: .continuous)
                            .fill(hovering ? Color.white.opacity(0.07) : .clear))
                            .contentShape(Rectangle())
                    }
                }
                .modifier(LoopPlainMenuStyle())
                .menuIndicator(.hidden)
                .help(account.status.user?.email ?? "")
            } else if account.waiting {
                HStack(spacing: 8) {
                    label
                    Button("Cancel", action: account.stopWaiting)
                        .buttonStyle(.plain)
                        .font(LoopTreeStyle.font(12, .medium))
                        .foregroundStyle(LoopTreeStyle.dimInk)
                        .padding(.trailing, 8)
                }
            } else {
                Button(action: account.signIn) { label }
                    .buttonStyle(LoopAccountRowStyle())
                    .help("Sign in to your Lasso account in your browser")
            }
        }
        .padding(.horizontal, LoopTreeStyle.margin)
    }

    private var signingIn: Bool { account.waiting && !account.status.signedIn }

    private var label: some View {
        HStack(spacing: 9) {
            tag
            VStack(alignment: .leading, spacing: 1) {
                Text(signingIn ? "Signing in\u{2026}" : account.status.title)
                    .font(LoopTreeStyle.font(13, .medium))
                    .foregroundStyle(LoopTreeStyle.restInk)
                    .lineLimit(1)
                if let detail = account.problem ?? (signingIn ? "Finish in your browser" : account.status.detail) {
                    Text(detail)
                        .font(LoopTreeStyle.font(11.5))
                        .foregroundStyle(account.problem == nil ? LoopTreeStyle.dimInk : LoopTreeStyle.busy)
                        .lineLimit(1)
                }
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, LoopTreeStyle.lead)
        .frame(height: 40)
    }

    @ViewBuilder private var tag: some View {
        if account.status.signedIn {
            Text(account.status.initials)
                .font(.system(size: 10.5, weight: .bold)).tracking(0.2)
                .foregroundStyle(LoopLook.onSky)
                .frame(width: 26, height: 26)
                .background(Circle().fill(LoopLook.sky))
                .accessibilityHidden(true)
                .youFace(true, size: 26)
        } else if account.waiting {
            ProgressView().controlSize(.small).frame(width: 26, height: 26)
        } else {
            LoopLucideIcon(icon: .circleUser, size: 20, color: LoopTreeStyle.toolInk)
                .frame(width: 26, height: 26)
        }
    }
}

/// The account row's hover, as the sidebar's rows have.
struct LoopAccountRowStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        LoopHover { hovering in
            configuration.label
                .background(RoundedRectangle(cornerRadius: 9, style: .continuous)
                    .fill(hovering ? Color.white.opacity(0.07) : .clear))
                .opacity(configuration.isPressed ? 0.75 : 1)
                .contentShape(Rectangle())
        }
    }
}
