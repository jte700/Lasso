// This Lasso's Lasso account as The Loop shows it at the foot of its sidebar:
// what the local server says (src/http/account-routes.js) and the words for it.
// Signing in happens in the person's browser on mylasso.ca/account/; the token
// stays with the server, so nothing here ever holds it. The row and the model
// that asks the server are in LoopAccountRow.swift.

import Foundation

/// GET /api/account: who is signed in, never the token.
struct LoopAccountStatus: Decodable, Equatable {
    struct User: Decodable, Equatable {
        let id: String
        let email: String
        let name: String
    }

    let signedIn: Bool
    let signingIn: Bool
    /// The site accounts live on, as https://www.mylasso.ca.
    let site: String
    let user: User?
    /// Set when the site could not be reached to check the token.
    let offline: Bool

    static let signedOut = LoopAccountStatus(signedIn: false, signingIn: false, site: "https://www.mylasso.ca", user: nil, offline: false)

    init(signedIn: Bool, signingIn: Bool, site: String, user: User?, offline: Bool) {
        self.signedIn = signedIn
        self.signingIn = signingIn
        self.site = site
        self.user = user
        self.offline = offline
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        signedIn = try values.decodeIfPresent(Bool.self, forKey: .signedIn) ?? false
        signingIn = try values.decodeIfPresent(Bool.self, forKey: .signingIn) ?? false
        site = try values.decodeIfPresent(String.self, forKey: .site) ?? Self.signedOut.site
        user = signedIn ? try values.decodeIfPresent(User.self, forKey: .user) : nil
        offline = try values.decodeIfPresent(Bool.self, forKey: .offline) ?? false
    }

    private enum CodingKeys: String, CodingKey { case signedIn, signingIn, site, user, offline }

    static func decode(_ data: Data) -> LoopAccountStatus? {
        try? JSONDecoder().decode(LoopAccountStatus.self, from: data)
    }

    /// The account page on the site, where the person manages their account.
    var accountPage: URL? {
        URL(string: site).map { $0.appendingPathComponent("account").appendingPathComponent("") }
    }

    /// The row's first line: the person's name, or their address when they gave none.
    var title: String {
        guard let user else { return "Sign in to Lasso" }
        let name = user.name.trimmingCharacters(in: .whitespacesAndNewlines)
        return name.isEmpty ? user.email : name
    }

    /// The row's second line.
    var detail: String? {
        guard let user else { return nil }
        return user.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : user.email
    }

    /// Two letters for the round tag: a name's first and last initials, or an address's first letter.
    var initials: String {
        guard let user else { return "" }
        let words = user.name.split(whereSeparator: { $0.isWhitespace }).filter { $0.first?.isLetter == true }
        if let first = words.first {
            let last = words.count > 1 ? words.last?.first.map(String.init) ?? "" : ""
            return (String(first.first!) + last).uppercased()
        }
        return user.email.first.map { String($0).uppercased() } ?? "?"
    }
}
