// The faces of Lasso's agents in The Loop's sidebar, designed with Open Bot
// Avatar's generate-avatar method (github.com/DominikScholz/open-bot-avatar,
// MIT): each a version 1 avatar definition, one SVG path in a 100 box
// (nonzero fill, outlines clockwise, kept within 8 to 92) and where its two
// pill eyes sit. Every agent is a different simple shape that hints at its
// job, and every one wears the same Lasso hat: a crown pinched in the middle
// and a brim whose tips turn up. The definitions were checked by hand against
// the method's rules, not with its validator; they draw in LoopSidebarCues.swift.

import Foundation

/// An avatar definition in Open Bot Avatar's format, version 1.
struct LoopAvatarDefinition: Codable, Equatable {
    struct Body: Codable, Equatable { let path: String }
    struct Eyes: Codable, Equatable {
        /// The centre of the pair, in the 100 box.
        let x: Double
        let y: Double
        /// From one eye's centre to the other's.
        let spacing: Double
        /// 1 draws each eye about 4 wide and 11 tall.
        let scale: Double
    }

    var version = 1
    let id: String
    let name: String
    let body: Body
    let eyes: Eyes
}

/// An agent's avatar: its own shape under the shared hat.
struct LoopAgentAvatar: Equatable {
    let id: String
    let name: String
    /// The shape alone, under the hat.
    let shape: String
    let eyes: LoopAvatarDefinition.Eyes

    /// The Lasso hat, fitted for these heads: its brim's underside at 35 in the 100 box.
    static let hat = "M37.2 25C37.2 19.4 40.4 15.4 44.4 15.8C46.8 16.2 48.4 18.2 50 18.2C51.6 18.2 53.2 16.2 55.6 15.8"
        + "C59.6 15.4 62.8 19.4 62.8 25L63.2 27.4C67.6 27.8 72 27 75.2 24.6C78 22.6 81.2 23.8 80.8 27"
        + "C80 31.4 74 34.6 66 35L34 35C26 34.6 20 31.4 19.2 27C18.8 23.8 22 22.6 24.8 24.6C28 27 32.4 27.8 36.8 27.4Z"

    /// The definition as Open Bot Avatar reads it: the hat and the shape as one path.
    var definition: LoopAvatarDefinition {
        LoopAvatarDefinition(id: id, name: name, body: .init(path: Self.hat + shape), eyes: eyes)
    }

    static let watcher = LoopAgentAvatar(
        id: "watcher", name: "Watcher",
        // A round clock face.
        shape: "M21 62A29 29 0 1 1 79 62A29 29 0 1 1 21 62Z",
        eyes: .init(x: 50, y: 63, spacing: 16, scale: 1.1))
    static let reviewer = LoopAgentAvatar(
        id: "reviewer", name: "Reviewer",
        // A rounded square, a stamp's face.
        shape: "M34 31H66A14 14 0 0 1 80 45V75A14 14 0 0 1 66 89H34A14 14 0 0 1 20 75V45A14 14 0 0 1 34 31Z",
        eyes: .init(x: 50, y: 61, spacing: 16, scale: 1.1))
    static let factChecker = LoopAgentAvatar(
        id: "fact-checker", name: "Fact Checker",
        // A rounded warning triangle.
        shape: "M43 31C46.5 25.5 53.5 25.5 57 31L88 80C91 85.5 88 89 82 89H18C12 89 9 85.5 12 80Z",
        eyes: .init(x: 50, y: 68, spacing: 15, scale: 1.05))
    static let linkKeeper = LoopAgentAvatar(
        id: "link-keeper", name: "Link Keeper",
        // A wide chain link.
        shape: "M37 33H63A25 25 0 0 1 63 83H37A25 25 0 0 1 37 33Z",
        eyes: .init(x: 50, y: 58, spacing: 17, scale: 1.1))
    static let mapper = LoopAgentAvatar(
        id: "mapper", name: "Mapper",
        // A map pin.
        shape: "M22 56A28 28 0 0 1 78 56C78 70 64 81 54 90.5C51.8 92.4 48.2 92.4 46 90.5C36 81 22 70 22 56Z",
        eyes: .init(x: 50, y: 56, spacing: 16, scale: 1.1))

    static let all = [watcher, reviewer, factChecker, linkKeeper, mapper]

    /// What Open Bot Avatar's validator checks of a definition that can be
    /// checked without drawing it; nil when it passes.
    static func problem(with definition: LoopAvatarDefinition) -> String? {
        let slug = definition.id.range(of: "^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$", options: .regularExpression) != nil
        if definition.version != 1 { return "version must be 1" }
        if !slug { return "id must be a lowercase slug" }
        if definition.name.isEmpty || definition.name.count > 40 { return "name must be 1 to 40 characters" }
        let eyes = definition.eyes
        if !(0.6...1.8).contains(eyes.scale) { return "eye scale must be 0.6 to 1.8" }
        if eyes.spacing < 7 * eyes.scale { return "eyes must be at least 7 times their scale apart" }
        if !(8...92).contains(eyes.x) || !(8...92).contains(eyes.y) { return "eyes must sit within 8 to 92" }
        let path = definition.body.path
        if path.count > 6000 { return "the path must be under 6000 characters" }
        if path.range(of: "[^MLHVCSQTAZmlhvcsqtaz0-9 .,eE-]", options: .regularExpression) != nil {
            return "the path may only use M L H V C S Q T A Z and numbers"
        }
        return nil
    }
}
