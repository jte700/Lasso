// The small things The Loop's sidebar says beside its rows: how long ago
// something last changed; faces for the people and AIs involved; how many
// shared links still show what they shared; Lasso's agents, each the mascot
// in its own colour with the job it does; and, inside a chosen or changing
// directory, its newest change and the review waiting on it, each a line
// that opens what it tells of.

import Cocoa
import SwiftUI

// MARK: Time

/// "4m", "3h", "2d" at the end of a row, in grey as Up's and Orca's, at 13
/// points (11 on the lines under a directory). It reads the clock again every half minute.
struct LoopSidebarAge: View {
    let date: Date?
    var size: CGFloat = 13

    var body: some View {
        if let date {
            TimelineView(.periodic(from: .now, by: 30)) { context in
                Text(LoopSidebarActivity.age(date, now: context.date))
                    .font(LoopTreeStyle.font(size)).monospacedDigit().tracking(LoopTreeStyle.tracking)
                    .foregroundStyle(LoopTreeStyle.dimInk)
                    .fixedSize()
            }
        }
    }
}

// MARK: Faces

/// Someone the sidebar shows a face for: a person, an AI, or a save seen on disk.
enum LoopFace: Hashable {
    case person(String)
    case agent(String)
    case disk

    init(_ editor: LoopSidebarActivity.Editor) {
        switch editor.id {
        case "disk": self = .disk
        default: self = editor.isAI ? .agent(editor.name) : .person(editor.name)
        }
    }

    init(_ entry: LoopHistoryEntry) {
        switch LoopChangeWords.who(entry.actor, source: entry.source) {
        case .agent(let name): self = .agent(name)
        case .person: self = .person(LoopSidebarActivity.editorName(entry))
        case .disk, .lasso: self = .disk
        }
    }

    init(_ actor: LoopReviewActor) {
        self = actor.isAI ? .agent(actor.shownName) : .person(actor.shownName)
    }

    var name: String {
        switch self {
        case .person(let name), .agent(let name): return name
        case .disk: return "Saved on this Mac"
        }
    }

    /// The colour a face's dot is drawn in: an AI's own, Lasso's blue for a person.
    var color: Color {
        switch self {
        case .person: return Color(nsColor: AIAgentStyle.person)
        case .agent(let name): return Color(nsColor: AIAgentStyle.of(agentId: nil, name: name).color)
        case .disk: return LoopTreeStyle.dimInk
        }
    }
}

/// One face: a person's orb in their colours with their initial, an AI's logo
/// from its Mac app (its colour and initial without one), or a drive for the disk.
struct LoopFaceView: View {
    let face: LoopFace
    var size: CGFloat = 16

    var body: some View {
        Group {
            switch face {
            case .person(let name):
                let (light, deep) = LoopChangeActor.orb(for: name)
                Circle()
                    .fill(LinearGradient(colors: [light, deep], startPoint: .topLeading, endPoint: .bottomTrailing))
                    .overlay(Text(Self.initial(name)).font(LoopTreeStyle.font(size * 0.5, .semibold))
                        .foregroundStyle(LoopLook.onSky))
            case .agent(let name):
                let style = AIAgentStyle.of(agentId: nil, name: name)
                if let logo = AIAgentLogo.image(for: style.key) {
                    // An app icon's tile fills about four fifths of its picture.
                    Image(nsImage: logo).resizable().interpolation(.high)
                        .frame(width: size * 1.25, height: size * 1.25)
                } else {
                    Circle().fill(Color(nsColor: style.color))
                        .overlay(Text(Self.initial(name)).font(LoopTreeStyle.font(size * 0.5, .bold)).foregroundStyle(.white))
                }
            case .disk:
                Circle().fill(LoopLook.lift)
                    .overlay(Image(systemName: "internaldrive").font(.system(size: size * 0.5, weight: .medium))
                        .foregroundStyle(LoopLook.ink2))
            }
        }
        .frame(width: size, height: size)
        .accessibilityLabel(face.name)
    }

    static func initial(_ name: String) -> String {
        String(name.trimmingCharacters(in: .whitespaces).prefix(1)).uppercased()
    }
}

/// Faces overlapping left to right, each cut clear of the one before so the
/// stack reads on any background, and "+2" for those that did not fit.
struct LoopFaceStack: View {
    let faces: [LoopFace]
    var size: CGFloat = 16
    var limit = 3
    /// How far each face sits from the one before, as a share of its size.
    var step: CGFloat = 0.68
    /// Whether the faces left out are counted, "+2".
    var counted = true

    var body: some View {
        let shown = Array(faces.prefix(limit))
        let step = size * step
        HStack(spacing: 4) {
            ZStack(alignment: .leading) {
                ForEach(Array(shown.enumerated()), id: \.offset) { index, face in
                    ZStack {
                        if index > 0 {
                            Circle().frame(width: size + 4, height: size + 4).blendMode(.destinationOut)
                        }
                        LoopFaceView(face: face, size: size)
                    }
                    .offset(x: CGFloat(index) * step)
                }
            }
            .frame(width: size + CGFloat(max(0, shown.count - 1)) * step, height: size, alignment: .leading)
            .compositingGroup()
            if counted && faces.count > limit {
                Text("+\(faces.count - limit)").font(LoopTreeStyle.font(11, .medium)).foregroundStyle(LoopTreeStyle.dimInk)
            }
        }
        .fixedSize()
        .help(faces.map(\.name).joined(separator: ", "))
    }
}

// MARK: Library rows

/// Shared links, as two counts behind dots: lime for those that still show
/// what was shared, amber for those whose source has changed since.
struct LoopLinkCue: View {
    let links: LoopSidebarActivity.Links
    let received: Int

    var body: some View {
        HStack(spacing: 8) {
            if links.working > 0 { count(links.working, LoopTreeStyle.done) }
            if links.drifted > 0 { count(links.drifted, LoopTreeStyle.busy) }
            if links.live == 0 { LoopSidebarCount(value: received) }
        }
        .help(Self.words(links, received: received))
    }

    private func count(_ value: Int, _ color: Color) -> some View {
        HStack(spacing: 4) {
            Circle().fill(color).frame(width: 6, height: 6)
            Text(value.formatted()).font(LoopTreeStyle.font(13)).monospacedDigit().foregroundStyle(LoopTreeStyle.dimInk)
        }
    }

    /// "2 links working · 1 changed since it was shared · 3 received".
    static func words(_ links: LoopSidebarActivity.Links, received: Int) -> String {
        var parts: [String] = []
        if links.working > 0 { parts.append(links.working == 1 ? "1 link working" : "\(links.working) links working") }
        if links.drifted > 0 {
            parts.append(links.drifted == 1 ? "1 changed since it was shared" : "\(links.drifted) changed since they were shared")
        }
        if received > 0 { parts.append("\(received) received") }
        return parts.isEmpty ? "No shared links" : parts.joined(separator: " \u{00B7} ")
    }
}

/// Review Changes' end: the faces of whoever has edits waiting or was asked
/// to review, and how many files wait.
struct LoopReviewCue: View {
    @ObservedObject var model: LoopReviewModel

    var body: some View {
        let faces = Self.faces(model)
        HStack(spacing: 7) {
            if !faces.isEmpty { LoopFaceStack(faces: faces, size: 15, limit: 3, step: 0.8, counted: false) }
            LoopDotCount(value: model.waiting, color: LoopLook.sky)
        }
        .help(model.waiting == 1 ? "1 edited file waits to be approved" : "\(model.waiting) edited files wait to be approved")
    }

    static func faces(_ model: LoopReviewModel, directoryId: String? = nil) -> [LoopFace] {
        let folders = model.folders.filter { $0.state == "open" && $0.files > 0 && (directoryId == nil || $0.id == directoryId) }
        let requests = model.requests.filter { $0.state == "open" && (directoryId == nil || $0.directoryId == directoryId) }
        var seen = Set<LoopFace>()
        let all = requests.flatMap { $0.reviewers.map { LoopFace.person($0.name) } }
            + folders.flatMap { $0.people.map(LoopFace.init) }
        return all.filter { seen.insert($0).inserted }
    }

    /// One review's faces: those asked to look at it, or for a folder's own review, who edited.
    static func faces(_ model: LoopReviewModel, mark: LoopReviewMark) -> [LoopFace] {
        switch mark.kind {
        case .edits:
            return (model.folders.first { $0.id == mark.directoryId }?.people ?? []).map(LoopFace.init)
        case .request:
            return (model.requests.first { $0.id == mark.requestId }?.reviewers ?? []).map { LoopFace.person($0.name) }
        }
    }
}

// MARK: Agents

/// One of Lasso's agents: the job it does in the background, the page that
/// shows its work, its face and its colour. None of them is an AI; the writer
/// that is lives in the ⌥Tab switcher.
struct LoopAgent: Identifiable, Equatable {
    let avatar: LoopAgentAvatar
    /// What it does, said when the pointer rests on it.
    let job: String
    let section: LoopStore.Section
    let color: Color

    var id: String { avatar.id }
    var name: String { avatar.name }

    static let all: [LoopAgent] = [
        LoopAgent(avatar: .watcher, job: "Records every save in your directories, and who made it.",
                  section: .changes, color: LoopLook.sky),
        LoopAgent(avatar: .reviewer, job: "Holds edits until someone approves them, and asks people to review.",
                  section: .reviews, color: LoopLook.rgb(0xA78BFA)),
        LoopAgent(avatar: .factChecker, job: "Flags figures and passages you cited that have changed in their source since.",
                  section: .review, color: LoopLook.rgb(0xF2667A)),
        LoopAgent(avatar: .linkKeeper, job: "Keeps the links you shared showing the version you meant.",
                  section: .links, color: LoopLook.rgb(0x52D292)),
        LoopAgent(avatar: .mapper, job: "Maps which files cite, name and link to each other.",
                  section: .network, color: LoopLook.rgb(0x3CC6D0)),
    ]
}

/// An agent's face, drawn as Open Bot Avatar draws a still in its flat
/// material: its whole definition (the shape and the Lasso hat it wears) in
/// one colour, with two white pill eyes a little larger than the definition's
/// size, as its renderer draws them.
struct LoopAgentFace: View {
    let avatar: LoopAgentAvatar
    let color: Color
    var size: CGFloat = 22

    /// How much larger than the definition's size the eyes are drawn.
    static let eyeGrowth: CGFloat = 1.35

    var body: some View {
        ZStack {
            LoopAvatarShape(path: avatar.definition.body.path).fill(color)
            LoopAvatarEyes(eyes: avatar.eyes, growth: Self.eyeGrowth).fill(Color.white)
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

/// SVG path data in Open Bot Avatar's 100 box, scaled to the frame.
struct LoopAvatarShape: Shape {
    let path: String

    func path(in rect: CGRect) -> Path {
        let scale = min(rect.width, rect.height) / 100
        return LoopSVGPath.parse(path).applying(CGAffineTransform(scaleX: scale, y: scale)
            .concatenating(CGAffineTransform(translationX: rect.midX - 50 * scale, y: rect.midY - 50 * scale)))
    }
}

/// A definition's two eyes: upright pills, 4 by 11 at scale 1, grown by `growth`.
struct LoopAvatarEyes: Shape {
    let eyes: LoopAvatarDefinition.Eyes
    var growth: CGFloat = 1

    func path(in rect: CGRect) -> Path {
        let unit = min(rect.width, rect.height) / 100
        let origin = CGPoint(x: rect.midX - 50 * unit, y: rect.midY - 50 * unit)
        let width = 4 * eyes.scale * growth * unit, height = 11 * eyes.scale * growth * unit
        var path = Path()
        for side in [-1.0, 1.0] {
            let x = origin.x + (eyes.x + side * eyes.spacing / 2) * unit
            let y = origin.y + eyes.y * unit
            path.addRoundedRect(in: CGRect(x: x - width / 2, y: y - height / 2, width: width, height: height),
                                cornerSize: CGSize(width: width / 2, height: width / 2))
        }
        return path
    }
}

// MARK: Under a directory

/// A directory's newest change from the last day, a line under its row as
/// Orca's line under a workspace: under the name, the face of who made it,
/// the file, what changed and its age, with an amber ring while it is
/// happening. A click opens the change in Recent Changes.
struct LoopDirectoryPreview: View {
    let entry: LoopHistoryEntry
    let directory: LoopDirectory
    let live: Bool
    let open: () -> Void
    @State private var hovering = false

    var body: some View {
        let face = LoopFace(entry)
        let name = entry.path.map { ($0 as NSString).lastPathComponent } ?? directory.name
        HStack(spacing: 5) {
            if live { LoopBusyGlyph(size: 9) }
            LoopFaceView(face: face, size: 14)
            Text(name).font(LoopTreeStyle.font(12))
                .foregroundStyle(hovering ? LoopTreeStyle.ink : LoopTreeStyle.secondaryInk)
                .lineLimit(1).truncationMode(.middle)
                .layoutPriority(1)
            Text(Self.detail(entry, in: directory)).font(LoopTreeStyle.font(11))
                .foregroundStyle(LoopTreeStyle.dimInk)
                .lineLimit(1).truncationMode(.tail)
            Spacer(minLength: 4)
            LoopSidebarAge(date: entry.at, size: 11)
        }
        .frame(height: 24)
        .contentShape(Rectangle())
        .onHover { hovering = $0 }
        .onTapGesture(perform: open)
        .padding(.leading, LoopTreeStyle.slot + LoopTreeStyle.gap)
        .help("\(face.name) \u{00B7} \(LoopFormat.ago(entry.at)). Click to see what changed.")
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isButton)
        .accessibilityAction { open() }
    }

    /// What changed, in the few words a sidebar has room for: "1 paragraph
    /// added", "TOTAL 19,100 → 19,250", "2 values changed", "removed".
    static func detail(_ entry: LoopHistoryEntry, in directory: LoopDirectory) -> String {
        guard let detail = LoopChangeLog.detail(entry, directory: directory.name) else {
            return LoopChangeLog.status(entry).title.lowercased()
        }
        // Several values name their directory, which the row above already does.
        let suffix = " \u{00B7} \(directory.name)"
        return detail.hasSuffix(suffix) ? String(detail.dropLast(suffix.count)) : detail
    }
}

// MARK: Files in the outline

/// A file's mark in the outline: amber when a Needs Review item is about it,
/// otherwise a dot in the colour of whoever changed it in the last day.
struct LoopFileCue: View {
    let source: LoopSource
    let activity: LoopSidebarActivity

    var body: some View {
        if activity.waitingFiles.contains(source.id) {
            LoopLucideIcon(icon: .triangleAlert, size: 12, color: LoopTreeStyle.busy)
                .help("Needs review: something it cites has changed")
        } else if let entry = activity.recentChange(to: source.id) {
            let face = LoopFace(entry)
            Circle().fill(face.color).frame(width: 6, height: 6)
                .padding(.horizontal, 2)
                .help("\(LoopChangeLog.status(entry).title) \(LoopFormat.ago(entry.at)) by \(face.name)")
        }
    }
}

