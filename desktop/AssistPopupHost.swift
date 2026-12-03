// The editor and window that own a transient suggestion popup. Geometry alone
// is not an identity: another window can put a caret at the same coordinates.
import Cocoa
import ApplicationServices

struct AssistPopupHost {
    let element: AXUIElement
    let window: AXUIElement
    /// What the editor names as its window. It is the window itself, except
    /// in Chrome's full screen: the toolbar is drawn in overlay windows there,
    /// and the address bar names the group that holds it, below the window.
    let container: AXUIElement
    let processIdentifier: pid_t
    /// Docs' and Slides' hidden field: its caret is checked against the page.
    let isGoogleEditor: Bool

    /// Parents walked from the editor to its window; Chrome's address bar is
    /// about eight levels below.
    static let maxWindowDepth = 40
    /// Busy Chromium processes can exceed 150 ms under load; match the reader timeout.
    private static let messagingTimeout: Float = 0.4

    init?(element: AXUIElement) {
        var pid: pid_t = 0
        AXUIElementSetMessagingTimeout(element, Self.messagingTimeout)
        guard AXUIElementGetPid(element, &pid) == .success else { return nil }
        let reported = Self.elementAttribute(element, kAXWindowAttribute as String)
        guard let window = Self.owningWindow(named: reported, above: element,
                                             parent: { Self.elementAttribute($0, kAXParentAttribute as String) },
                                             role: { Self.attribute($0, kAXRoleAttribute as String) as? String })
        else { return nil }
        self.element = element
        self.window = window
        self.container = reported ?? window
        processIdentifier = pid
        isGoogleEditor = GoogleEditorText.isTextTarget(element)
        AXUIElementSetMessagingTimeout(window, Self.messagingTimeout)
        AXUIElementSetMessagingTimeout(self.container, Self.messagingTimeout)
    }

    /// The window an editor belongs to: the one it names, or, when it names
    /// something that is not a window (or nothing), the nearest window above it.
    static func owningWindow<Node>(named reported: Node?, above editor: Node, parent: (Node) -> Node?,
                                   role: (Node) -> String?, maxDepth: Int = maxWindowDepth) -> Node? {
        if let reported, role(reported) == kAXWindowRole as String { return reported }
        var current = parent(editor)
        for _ in 0..<maxDepth {
            guard let node = current else { return nil }
            if role(node) == kAXWindowRole as String { return node }
            current = parent(node)
        }
        return nil
    }

    /// Check ownership before reading the caret, including after a network
    /// response. Closed compose boxes, minimized windows, and other apps must
    /// never inherit the old popup. While someone types in Chrome's full-screen
    /// address bar, Chrome reports the browser window as focused.
    var isCurrent: Bool {
        guard NSWorkspace.shared.frontmostApplication?.processIdentifier == processIdentifier,
              let running = NSRunningApplication(processIdentifier: processIdentifier),
              !running.isTerminated, !running.isHidden,
              Self.attribute(window, kAXRoleAttribute as String) as? String == kAXWindowRole as String,
              Self.attribute(window, kAXMinimizedAttribute as String) as? Bool != true else { return false }
        let application = AXUIElementCreateApplication(processIdentifier)
        AXUIElementSetMessagingTimeout(application, Self.messagingTimeout)
        let focused = Self.elementAttribute(application, kAXFocusedUIElementAttribute as String) ?? {
            let system = AXUIElementCreateSystemWide()
            AXUIElementSetMessagingTimeout(system, Self.messagingTimeout)
            return Self.elementAttribute(system, kAXFocusedUIElementAttribute as String)
        }()
        guard let focused,
              CFEqual(FocusedTextElement.resolve(focused), element),
              let focusedWindow = Self.elementAttribute(application, kAXFocusedWindowAttribute as String)
                  ?? Self.elementAttribute(application, kAXMainWindowAttribute as String),
              CFEqual(focusedWindow, window) else { return false }
        return true
    }

    func visibleCaret(using read: (AXUIElement) -> CGRect?) -> CGRect? {
        guard isCurrent else { return nil }
        return caretIfVisible(read(element))
    }

    /// The caret after a key typed into an editor `isCurrent` passed a moment
    /// ago: only the app in front is checked again, which asks it nothing.
    func followedCaret(using read: (AXUIElement) -> CGRect?) -> CGRect? {
        guard NSWorkspace.shared.frontmostApplication?.processIdentifier == processIdentifier else { return nil }
        return caretIfVisible(read(element))
    }

    /// A caret already measured for this editor, kept only if it lies inside
    /// the editor and its window. Callers check `isCurrent` first. Chrome's
    /// full-screen window starts below its toolbar, so the address bar is
    /// measured against the overlay that holds it.
    func caretIfVisible(_ caret: CGRect?) -> CGRect? {
        guard let caret,
              caret.minX.isFinite, caret.minY.isFinite,
              caret.width.isFinite, caret.height > 0, caret.height < 400,
              let windowFrame = Self.frame(container),
              let editorFrame = isGoogleEditor ? GoogleEditorText.pageFrame(of: element) : Self.frame(element),
              windowFrame.intersects(caret.insetBy(dx: -1, dy: 0)),
              editorFrame.insetBy(dx: -2, dy: -2).intersects(caret.insetBy(dx: -1, dy: 0)) else { return nil }
        return caret
    }

    private static func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
        var result: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, name as CFString, &result) == .success else { return nil }
        return result
    }

    private static func elementAttribute(_ element: AXUIElement, _ name: String) -> AXUIElement? {
        guard let value = attribute(element, name), CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
        return (value as! AXUIElement)
    }

    private static func frame(_ element: AXUIElement) -> CGRect? {
        guard let position = attribute(element, kAXPositionAttribute as String),
              let size = attribute(element, kAXSizeAttribute as String),
              CFGetTypeID(position) == AXValueGetTypeID(), CFGetTypeID(size) == AXValueGetTypeID() else { return nil }
        var origin = CGPoint.zero
        var dimensions = CGSize.zero
        guard AXValueGetValue(position as! AXValue, .cgPoint, &origin),
              AXValueGetValue(size as! AXValue, .cgSize, &dimensions),
              dimensions.width > 0, dimensions.height > 0 else { return nil }
        return CGRect(origin: origin, size: dimensions)
    }
}
