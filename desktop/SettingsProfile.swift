// Settings > Profile: the person's picture, shown wherever Lasso shows them
// (ProfilePicture.swift). Choose Picture… or a picture dropped on the face
// sets it; Remove Picture brings back their colour and letters.

import SwiftUI
import UniformTypeIdentifiers

struct SettingsProfilePage: View {
    @ObservedObject private var store = ProfilePictureStore.shared
    @State private var dropping = false

    private static let faceSize: CGFloat = 88

    var body: some View {
        SettingsPageBody(page: .profile) {
            VStack(spacing: 10) {
                LoopFaceView(face: .you(LoopReviewWords.myName), size: Self.faceSize)
                    .overlay(Circle().strokeBorder(LoopLook.sky, lineWidth: 2).opacity(dropping ? 1 : 0))
                    .onDrop(of: [.fileURL], isTargeted: $dropping, perform: drop)
                    .help("Drop a picture here")
                Text(LoopReviewWords.myName)
                    .font(LoopLook.font(17, .semibold))
                    .foregroundStyle(LoopLook.ink)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 6)
            SettingsGroup(footer: store.problem ?? "Shown for you in The Loop, Review Changes and Check a Document.") {
                SettingsLink(store.image == nil ? "Choose Picture\u{2026}" : "Change Picture\u{2026}", action: store.choose)
                if store.image != nil {
                    SettingsDivider()
                    Button(action: store.remove) {
                        SettingsRowLayout(title: "Remove Picture") { EmptyView() } trailing: { EmptyView() }
                    }
                    .buttonStyle(SettingsRowButtonStyle())
                    .help("Go back to your colour and letters")
                }
            }
            .disabled(store.busy)
        }
    }

    private func drop(_ providers: [NSItemProvider]) -> Bool {
        guard let provider = providers.first(where: { $0.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) }) else { return false }
        _ = provider.loadObject(ofClass: URL.self) { url, _ in
            guard let url else { return }
            DispatchQueue.main.async { store.use(file: url) }
        }
        return true
    }
}
