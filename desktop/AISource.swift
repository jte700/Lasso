// The AIs text can be copied from, for the paste watch: each frontier AI's
// Mac app (known by its bundle identifier, or by its maker's identifier
// prefix and the AI's name in the app's own name, so a maker's other apps,
// such as Word or an IDE, never count) and each AI's site in a browser.
// ChatGPT Atlas is a browser: a page copied in it is the page's, unless the
// page is an AI's site.

import Foundation

/// An AI that text can be copied from.
struct AISource: Equatable {
    let agentName: String
    let agentId: String
    /// Where it was copied from, as the card says it: the ChatGPT app, claude.ai.
    let tool: String
    let bundleIdentifier: String

    static let apps: [String: (name: String, tool: String)] = [
        "com.openai.chat": ("ChatGPT", "the ChatGPT app"),
        "com.openai.codex": ("ChatGPT", "the ChatGPT app"),
        "com.anthropic.claudefordesktop": ("Claude", "the Claude app"),
        "ai.perplexity.mac": ("Perplexity", "the Perplexity app"),
    ]

    /// Apps known by their maker and the AI's name in their own: identifier prefixes, the name, the AI.
    static let makers: [(prefixes: [String], named: String, agent: String)] = [
        (["com.openai."], "ChatGPT", "ChatGPT"),
        (["com.anthropic."], "Claude", "Claude"),
        (["com.google."], "Gemini", "Gemini"),
        (["com.microsoft."], "Copilot", "Copilot"),
        (["ai.x.", "com.x.", "com.xai.", "ai.grok."], "Grok", "Grok"),
        (["ai.perplexity."], "Perplexity", "Perplexity"),
        (["com.deepseek.", "ai.deepseek."], "DeepSeek", "DeepSeek"),
        (["ai.mistral.", "com.mistral."], "Le Chat", "Mistral"),
        (["com.meta.", "com.facebook."], "Meta AI", "Meta AI"),
        (["com.alibaba.", "ai.qwen.", "com.qwen."], "Qwen", "Qwen"),
        (["com.moonshot.", "ai.moonshot.", "com.kimi."], "Kimi", "Kimi"),
    ]

    static let browsers: Set<String> = [
        "com.apple.Safari", "com.apple.SafariTechnologyPreview", "com.google.Chrome", "com.google.Chrome.canary",
        "company.thebrowser.Browser", "company.thebrowser.dia", "com.microsoft.edgemac", "com.brave.Browser",
        "org.mozilla.firefox", "com.kagi.kagimacOS", "com.vivaldi.Vivaldi", "com.operasoftware.Opera",
        "com.openai.atlas", "ai.perplexity.comet",
    ]

    /// Sites by host; a host's subdomains count as the site.
    static let sites: [String: String] = [
        "chatgpt.com": "ChatGPT", "chat.openai.com": "ChatGPT", "claude.ai": "Claude",
        "gemini.google.com": "Gemini", "aistudio.google.com": "Gemini", "notebooklm.google.com": "Gemini",
        "copilot.microsoft.com": "Copilot", "copilot.cloud.microsoft": "Copilot", "m365.cloud.microsoft": "Copilot",
        "perplexity.ai": "Perplexity", "chat.mistral.ai": "Mistral", "grok.com": "Grok",
        "chat.deepseek.com": "DeepSeek", "meta.ai": "Meta AI", "chat.qwen.ai": "Qwen", "kimi.com": "Kimi",
        "kimi.moonshot.cn": "Kimi",
    ]

    /// Sites that are an AI only under part of their address: Grok inside x.com.
    static let sitePaths: [(host: String, path: String, agent: String)] = [("x.com", "/i/grok", "Grok")]

    /// The id the server gives an AI of this name: agent:meta-ai for Meta AI.
    static func agentId(_ name: String) -> String {
        let key = name.lowercased().split(whereSeparator: { !$0.isLetter && !$0.isNumber }).joined(separator: "-")
        return "agent:\(key)"
    }

    static func app(_ bundleIdentifier: String, name: String? = nil) -> AISource? {
        guard !browsers.contains(bundleIdentifier) else { return nil }
        if let known = apps[bundleIdentifier] {
            return AISource(agentName: known.name, agentId: agentId(known.name), tool: known.tool, bundleIdentifier: bundleIdentifier)
        }
        guard let name, let maker = makers.first(where: { maker in
            maker.prefixes.contains { bundleIdentifier.hasPrefix($0) } && name.range(of: maker.named, options: .caseInsensitive) != nil
        }) else { return nil }
        return AISource(agentName: maker.agent, agentId: agentId(maker.agent), tool: "the \(name) app", bundleIdentifier: bundleIdentifier)
    }

    static func site(_ url: URL, browser: String) -> AISource? {
        guard let host = url.host?.lowercased() else { return nil }
        let within = { (site: String) in host == site || host.hasSuffix(".\(site)") }
        if let (site, name) = sites.first(where: { within($0.key) }) {
            return AISource(agentName: name, agentId: agentId(name), tool: site, bundleIdentifier: browser)
        }
        if let part = sitePaths.first(where: { within($0.host) && url.path.hasPrefix($0.path) }) {
            return AISource(agentName: part.agent, agentId: agentId(part.agent), tool: "\(part.host)\(part.path)", bundleIdentifier: browser)
        }
        return nil
    }
}
