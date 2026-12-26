// Native half of the Twoseal automation service: approval dialog and Accessibility access.
// Called by src/mac.js with fixed subcommands. Prints one JSON value.
import AppKit
import ApplicationServices

func out(_ v: Any) -> Never {
    let d = try! JSONSerialization.data(withJSONObject: v, options: [.fragmentsAllowed, .sortedKeys])
    print(String(data: d, encoding: .utf8)!); exit(0)
}
func die(_ m: String) -> Never { FileHandle.standardError.write((m + "\n").data(using: .utf8)!); exit(1) }

func attr(_ e: AXUIElement, _ n: String) -> AnyObject? {
    var v: AnyObject?
    return AXUIElementCopyAttributeValue(e, n as CFString, &v) == .success ? v : nil
}
func label(_ e: AXUIElement) -> String {
    for n in [kAXTitleAttribute, kAXDescriptionAttribute] { if let s = attr(e, n) as? String, !s.isEmpty { return s } }
    return ""
}
func children(_ e: AXUIElement) -> [AXUIElement] { attr(e, kAXChildrenAttribute) as? [AXUIElement] ?? [] }

func root(_ bundle: String) -> AXUIElement {
    guard AXIsProcessTrusted() else { die("Accessibility permission is off. The user can grant it in System Settings > Privacy & Security > Accessibility, to the app that started Twoseal.") }
    guard let app = NSRunningApplication.runningApplications(withBundleIdentifier: bundle).first else { die("\(bundle) is not running.") }
    return AXUIElementCreateApplication(app.processIdentifier)
}

let a = Array(CommandLine.arguments.dropFirst())
switch a.first {
case "confirm" where a.count == 4:
    // confirm TITLE BODY SECONDS. Anything except a click on Allow, including a timeout, is a refusal.
    var flags: CFOptionFlags = 0
    let err = CFUserNotificationDisplayAlert(Double(a[3]) ?? 60, kCFUserNotificationCautionAlertLevel, nil, nil, nil,
        a[1] as CFString, a[2] as CFString, "Deny" as CFString, "Allow Once" as CFString, nil, &flags)
    out(["allowed": err == 0 && (flags & 3) == kCFUserNotificationAlternateResponse])
case "status":
    out(["accessibility": AXIsProcessTrusted(),
         "running": NSWorkspace.shared.runningApplications.compactMap { $0.activationPolicy == .regular ? $0.bundleIdentifier : nil }])
case "ax-tree" where a.count == 3:
    var left = 400
    func walk(_ e: AXUIElement, _ depth: Int) -> [String: Any]? {
        if left == 0 { return nil }
        left -= 1
        var n: [String: Any] = ["role": attr(e, kAXRoleAttribute) as? String ?? "?"]
        let l = label(e); if !l.isEmpty { n["label"] = String(l.prefix(200)) }
        // Field contents are left out on purpose: they can hold private text.
        if depth > 0 { let c = children(e).compactMap { walk($0, depth - 1) }; if !c.isEmpty { n["children"] = c } }
        return n
    }
    let tree = walk(root(a[1]), min(Int(a[2]) ?? 4, 12))!
    out(["tree": tree, "truncated": left == 0])
case "ax-press" where a.count == 4:
    // ax-press BUNDLE ROLE LABEL. Presses only when exactly one element matches.
    var hits: [AXUIElement] = [], budget = 5000
    func find(_ e: AXUIElement) {
        if budget == 0 { return }
        budget -= 1
        if attr(e, kAXRoleAttribute) as? String == a[2], label(e) == a[3] { hits.append(e) }
        children(e).forEach(find)
    }
    find(root(a[1]))
    guard hits.count == 1 else { die("\(hits.count) elements match \(a[2]) \"\(a[3])\". Nothing was pressed.") }
    let r = AXUIElementPerformAction(hits[0], kAXPressAction as CFString)
    r == .success ? out(["pressed": true]) : die("The app refused the press (AXError \(r.rawValue)).")
default:
    die("usage: twoseal-mac status | confirm TITLE BODY SECONDS | ax-tree BUNDLE DEPTH | ax-press BUNDLE ROLE LABEL")
}
