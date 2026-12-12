// The person's own profile picture, as every window of the Mac app draws it:
// the account row, Review Changes, Recent Changes, the sidebar's faces and a
// Check a Document report. The server keeps it (src/account/profile-picture.js,
// /api/account/picture); with none set, each place draws the person's colour
// and letters as it always has. Set and removed in Settings > Profile.

import Cocoa
import SwiftUI
import UniformTypeIdentifiers

final class ProfilePictureStore: ObservableObject {
    static let shared = ProfilePictureStore()

    /// The picture, or nil for the person's colour and letters.
    @Published private(set) var image: NSImage?
    /// Set while a picture is being sent or taken away.
    @Published private(set) var busy = false
    @Published var problem: String?

    var serverURL: URL? {
        didSet { if serverURL != oldValue, serverURL != nil { reload() } }
    }

    private let session: URLSession

    init(session: URLSession = .shared) {
        self.session = session
    }

    private var pictureURL: URL? { serverURL?.appendingPathComponent("api/account/picture") }

    /// Reads the picture the server keeps.
    func reload() {
        guard let pictureURL else { return }
        LocalAPIAuth.dataTask(with: pictureURL, in: session) { [weak self] data, response, _ in
            let status = (response as? HTTPURLResponse)?.statusCode
            DispatchQueue.main.async {
                guard let self else { return }
                switch status {
                case 200: self.image = data.flatMap(NSImage.init(data:))
                case 404: self.image = nil
                default: break // The server is restarting: keep what is shown.
                }
            }
        }.resume()
    }

    /// Asks for an image file and sends it, squared, as the picture.
    func choose() {
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [.image]
        panel.allowsMultipleSelection = false
        panel.message = "Choose a picture for your profile"
        panel.prompt = "Choose"
        NSApp.activate(ignoringOtherApps: true)
        guard panel.runModal() == .OK, let file = panel.url else { return }
        use(file: file)
    }

    /// Sends the image in `file`, squared, as the picture.
    func use(file: URL) {
        guard let picture = NSImage(contentsOf: file), let png = Self.squared(picture) else {
            problem = "Lasso couldn\u{2019}t read that picture."
            return
        }
        send(png)
    }

    func remove() {
        guard let pictureURL else { return problem = Self.notReady }
        var request = URLRequest(url: pictureURL)
        request.httpMethod = "DELETE"
        perform(request) { [weak self] in self?.image = nil }
    }

    private func send(_ png: Data) {
        guard let pictureURL else { return problem = Self.notReady }
        var request = URLRequest(url: pictureURL)
        request.httpMethod = "PUT"
        request.setValue("image/png", forHTTPHeaderField: "content-type")
        request.httpBody = png
        perform(request) { [weak self] in self?.image = NSImage(data: png) }
    }

    private func perform(_ request: URLRequest, done: @escaping () -> Void) {
        var request = request
        request.timeoutInterval = 15
        busy = true
        problem = nil
        LocalAPIAuth.dataTask(with: request, in: session) { [weak self] data, response, error in
            let ok = (response as? HTTPURLResponse)?.statusCode == 200
            let message = ok ? nil : WorkspaceAPI.errorMessage(data: data, response: response, error: error)
            DispatchQueue.main.async {
                guard let self else { return }
                self.busy = false
                if ok { withAnimation(LoopLook.spring) { done() } } else { self.problem = message }
            }
        }.resume()
    }

    private static let notReady = "Lasso\u{2019}s server isn\u{2019}t ready yet."
    /// The side of the square sent: sharp at every size Lasso draws a face.
    static let side = 512

    /// The middle square of `image`, `side` pixels across, as PNG.
    static func squared(_ image: NSImage, side: Int = side) -> Data? {
        guard let source = image.cgImage(forProposedRect: nil, context: nil, hints: nil) else { return nil }
        let edge = min(source.width, source.height)
        guard edge > 0, let middle = source.cropping(to: CGRect(x: (source.width - edge) / 2, y: (source.height - edge) / 2,
                                                                width: edge, height: edge)),
              let context = CGContext(data: nil, width: side, height: side, bitsPerComponent: 8, bytesPerRow: 0,
                                      space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        context.interpolationQuality = .high
        context.draw(middle, in: CGRect(x: 0, y: 0, width: side, height: side))
        guard let squared = context.makeImage() else { return nil }
        return NSBitmapImageRep(cgImage: squared).representation(using: .png, properties: [:])
    }
}

/// The person at this Mac: their picture in a circle when they set one,
/// otherwise `fallback`, the colour and letters each place draws.
struct YouFace<Fallback: View>: View {
    var size: CGFloat
    @ViewBuilder var fallback: () -> Fallback
    @ObservedObject private var store = ProfilePictureStore.shared

    init(size: CGFloat, @ViewBuilder fallback: @escaping () -> Fallback) {
        self.size = size
        self.fallback = fallback
    }

    var body: some View {
        if let image = store.image {
            Image(nsImage: image).resizable().interpolation(.high).aspectRatio(contentMode: .fill)
                .frame(width: size, height: size)
                .clipShape(Circle())
                .accessibilityLabel("Your picture")
        } else {
            fallback()
        }
    }
}

extension View {
    /// This face, or the person's picture in its place when `isYou` and they set one.
    @ViewBuilder func youFace(_ isYou: Bool, size: CGFloat) -> some View {
        if isYou { YouFace(size: size) { self } } else { self }
    }
}
