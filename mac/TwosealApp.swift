// The Twoseal menu bar app. It runs the background server (src/main.js) without a Terminal
// window and shows its settings. All collaboration logic is in the JavaScript sources.
import AppKit
import ServiceManagement
import SwiftUI
import UserNotifications

struct Settings: Codable, Equatable {
    var port = 4848, notifications = true, autopilot = false, runsPerTask = 12, runsPerDay = 40
}
struct Need: Codable, Identifiable { let id, title, state, detail: String; let action, label: String? }

enum Paths {
    static let data: URL = {
        if let d = ProcessInfo.processInfo.environment["TWOSEAL_DATA_DIR"] { return URL(fileURLWithPath: d) }
        return FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support/Twoseal")
    }()
    static let settings = data.appendingPathComponent("settings.json")
    static let shared = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Downloads/Twoseal Shared")
    static let log = data.appendingPathComponent("server.log")
    static let app = Bundle.main.resourceURL!.appendingPathComponent("app")
    static let node = Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/node")
}

// Splits the server's output into lines. Used only from one file handle's callback queue.
final class Lines: @unchecked Sendable {
    private var buffer = Data()
    func add(_ d: Data) -> [Data] {
        buffer.append(d); var out: [Data] = []
        while let i = buffer.firstIndex(of: 10) { out.append(Data(buffer[buffer.startIndex..<i])); buffer.removeSubrange(buffer.startIndex...i) }
        return out
    }
}

@MainActor final class Model: ObservableObject {
    static let shared = Model()
    enum Status: Equatable { case stopped, starting, running(Int), failed(String) }
    @Published var status = Status.stopped
    @Published var needs: [Need] = []
    @Published var checking = false
    @Published var busy: String?
    @Published var message: String?
    @Published var saved = Settings()
    @Published var draft = Settings()
    @Published var atLogin = SMAppService.mainApp.status
    private var server: Process?, input: Pipe?, crashes = 0, checkAgain = false

    init() {
        try? FileManager.default.createDirectory(at: Paths.data, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        if let d = try? Data(contentsOf: Paths.settings), let s = try? JSONDecoder().decode(Settings.self, from: d) { saved = s; draft = s }
    }
    var running: Bool { if case .running = status { return true }; return false }
    var statusText: String {
        switch status {
        case .stopped: return "Stopped"
        case .starting: return "Starting"
        case .running(let p): return "Running on this Mac, port \(p)"
        case .failed(let m): return m
        }
    }
    var openNeeds: Int { needs.filter { $0.state == "todo" }.count }

    // MARK: server
    func start() {
        guard server == nil else { return }
        status = .starting
        let p = Process(), stdin = Pipe(), stdout = Pipe()
        p.executableURL = Paths.node
        p.arguments = [Paths.app.appendingPathComponent("src/main.js").path]
        p.environment = ProcessInfo.processInfo.environment.merging(["TWOSEAL_APP": "1", "TWOSEAL_DATA_DIR": Paths.data.path]) { $1 }
        p.standardInput = stdin; p.standardOutput = stdout
        if !FileManager.default.fileExists(atPath: Paths.log.path) { FileManager.default.createFile(atPath: Paths.log.path, contents: nil, attributes: [.posixPermissions: 0o600]) }
        let log = try? FileHandle(forWritingTo: Paths.log); _ = try? log?.seekToEnd()
        p.standardError = log ?? FileHandle.nullDevice
        let lines = Lines()
        stdout.fileHandleForReading.readabilityHandler = { h in
            let d = h.availableData
            if d.isEmpty { h.readabilityHandler = nil; return }
            for line in lines.add(d) { Task { @MainActor in Model.shared.received(line, log) } }
        }
        p.terminationHandler = { q in let code = q.terminationStatus; Task { @MainActor in Model.shared.ended(q, code) } }
        do { try p.run(); server = p; input = stdin } catch { status = .failed("The server could not start: \(error.localizedDescription)") }
    }
    private func received(_ line: Data, _ log: FileHandle?) {
        guard let o = try? JSONSerialization.jsonObject(with: line) as? [String: Any] else { try? log?.write(contentsOf: line + Data([10])); return }
        if let r = o["ready"] as? [String: Any], let port = r["port"] as? Int { status = .running(port); crashes = 0; check() }
        else if let e = o["error"] as? String { status = .failed(e) }
        else if let n = o["notify"] as? [String: String] { alert(n["title"] ?? "Twoseal", n["body"] ?? ""); check() }
    }
    private func ended(_ p: Process, _ code: Int32) {
        guard server === p else { return } // stopped on purpose
        server = nil; input = nil
        if case .failed = status { return } // it said why
        crashes += 1
        if crashes <= 3 { status = .starting; DispatchQueue.main.asyncAfter(deadline: .now() + 2) { if self.status == .starting { self.start() } } }
        else { status = .failed("The server stopped unexpectedly (code \(code)). Open the log for details.") }
    }
    func stop() {
        guard let p = server else { status = .stopped; return }
        server = nil
        try? input?.fileHandleForWriting.close(); input = nil
        p.terminate(); p.waitUntilExit()
        status = .stopped
    }
    func restart() { stop(); crashes = 0; start() }

    // MARK: settings
    func save() {
        guard (1024...65535).contains(draft.port) else { message = "The port must be between 1024 and 65535."; return }
        do {
            let e = JSONEncoder(); e.outputFormatting = [.prettyPrinted, .sortedKeys]
            try e.encode(draft).write(to: Paths.settings, options: .atomic)
            saved = draft; message = nil; restart()
        } catch { message = "The settings could not be saved: \(error.localizedDescription)" }
    }
    func setAtLogin(_ on: Bool) {
        do { if on { try SMAppService.mainApp.register() } else { try SMAppService.mainApp.unregister() } }
        catch { message = "macOS did not change this: \(error.localizedDescription)" }
        atLogin = SMAppService.mainApp.status
        if atLogin == .requiresApproval { SMAppService.openSystemSettingsLoginItems() }
    }

    // MARK: what's needed
    private func cli(_ args: [String], _ done: @escaping @MainActor (Int32, String) -> Void) {
        let p = Process(), pipe = Pipe()
        p.executableURL = Paths.node
        p.arguments = [Paths.app.appendingPathComponent("src/cli.js").path] + args
        p.environment = ProcessInfo.processInfo.environment.merging(["TWOSEAL_DATA_DIR": Paths.data.path]) { $1 }
        p.standardInput = FileHandle.nullDevice; p.standardOutput = pipe; p.standardError = pipe
        DispatchQueue.global().async {
            do { try p.run() } catch { let m = error.localizedDescription; Task { @MainActor in done(1, m) }; return }
            let d = pipe.fileHandleForReading.readDataToEndOfFile(); p.waitUntilExit()
            let code = p.terminationStatus, s = String(decoding: d, as: UTF8.self)
            Task { @MainActor in done(code, s) }
        }
    }
    func check() {
        if checking { checkAgain = true; return }
        checking = true; atLogin = SMAppService.mainApp.status
        cli(["doctor", "--json"]) { code, s in
            self.checking = false
            if let n = try? JSONDecoder().decode([Need].self, from: Data(s.utf8)) { self.needs = n } else { self.message = "The check failed. \(s.suffix(300))" }
            if self.checkAgain { self.checkAgain = false; self.check() }
        }
    }
    func act(_ action: String) {
        let web = ["get-claude": "https://claude.ai/download", "get-chatgpt": "https://chatgpt.com/download", "get-claude-code": "https://code.claude.com/docs/en/setup",
                   "open-files": "x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders",
                   "open-accessibility": "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"]
        if let u = web[action] { NSWorkspace.shared.open(URL(string: u)!); return }
        if action == "signin-chatgpt" { NSWorkspace.shared.open(URL(fileURLWithPath: "/Applications/ChatGPT.app")); return }
        let args = action == "signin-claude" ? [action] : action.split(separator: "-", maxSplits: 1).map(String.init)
        busy = action; message = nil
        cli(args) { _, s in self.busy = nil; self.message = String(s.trimmingCharacters(in: .whitespacesAndNewlines).suffix(300)); self.check() }
    }
    func alert(_ title: String, _ body: String) {
        let c = UNMutableNotificationContent(); c.title = title; c.body = body; c.sound = .default
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: UUID().uuidString, content: c, trigger: nil))
    }
    func dashboard() { if case .running(let p) = status { NSWorkspace.shared.open(URL(string: "http://127.0.0.1:\(p)/")!) } }
}

struct NeedsView: View {
    @ObservedObject var m = Model.shared
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(m.needs.isEmpty ? "Checking this Mac" : m.openNeeds == 0 ? "Everything needed is in place" : m.openNeeds == 1 ? "1 thing needs you" : "\(m.openNeeds) things need you").font(.title3.weight(.semibold))
                Spacer()
                if m.checking || m.busy != nil { ProgressView().controlSize(.small) }
                Button("Check again") { m.check() }.disabled(m.checking)
            }.padding(.bottom, 12)
            ScrollView {
                VStack(spacing: 0) {
                    ForEach(m.needs) { n in
                        HStack(alignment: .firstTextBaseline, spacing: 12) {
                            Image(systemName: n.state == "ok" ? "checkmark.circle.fill" : n.state == "todo" ? "exclamationmark.circle.fill" : "circle.dashed")
                                .foregroundStyle(n.state == "ok" ? Color.green : n.state == "todo" ? Color.orange : Color.secondary)
                                .accessibilityLabel(n.state == "ok" ? "Done" : n.state == "todo" ? "Needs you" : "Optional")
                            VStack(alignment: .leading, spacing: 2) {
                                Text(n.title).fontWeight(.medium)
                                Text(n.detail).font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                            }
                            Spacer(minLength: 8)
                            if let a = n.action { Button(n.label ?? "Fix") { m.act(a) }.disabled(m.busy != nil) }
                        }.padding(.vertical, 10)
                        Divider()
                    }
                }
            }
            if let t = m.message { Text(t).font(.callout).textSelection(.enabled).padding(.top, 10) }
        }.padding(20)
    }
}

struct ServerView: View {
    @ObservedObject var m = Model.shared
    var body: some View {
        Form {
            Section("Server") {
                LabeledContent("Status") {
                    HStack { Circle().fill(m.running ? Color.green : m.status == .stopped ? Color.secondary : Color.orange).frame(width: 8, height: 8); Text(m.statusText) }
                }
                HStack {
                    if m.running { Button("Stop") { m.stop() }; Button("Restart") { m.restart() } } else { Button("Start") { m.restart() }.disabled(m.status == .starting) }
                    Spacer()
                    Button("Open dashboard") { m.dashboard() }.disabled(!m.running)
                    Button("Show log") { NSWorkspace.shared.open(Paths.log) }
                    Button("Show data folder") { NSWorkspace.shared.open(Paths.data) }
                }
                Toggle(isOn: Binding(get: { m.atLogin == .enabled }, set: { m.setAtLogin($0) })) {
                    Text("Open at startup")
                    Text(m.atLogin == .requiresApproval ? "macOS is waiting for you to allow this in System Settings, Login Items." : "Starts Twoseal in the menu bar when you log in.")
                }
                TextField("Port", value: $m.draft.port, format: .number.grouping(.never))
                Toggle("Show notifications", isOn: $m.draft.notifications)
            }
            Section("Autopilot") {
                Toggle(isOn: $m.draft.autopilot) {
                    Text("Let Claude and ChatGPT take their turns by themselves")
                    Text("Runs the signed-in tools of both apps. Each run counts against your own Claude and ChatGPT plan limits.")
                }
                Stepper("At most \(m.draft.runsPerTask) runs per task for each app", value: $m.draft.runsPerTask, in: 1...50).disabled(!m.draft.autopilot)
                Stepper("At most \(m.draft.runsPerDay) runs in 24 hours for each app", value: $m.draft.runsPerDay, in: 1...200).disabled(!m.draft.autopilot)
            }
            Section("Connections") {
                HStack {
                    Text("Remove Twoseal from an app's settings"); Spacer()
                    Button("Disconnect Claude") { m.act("disconnect-claude") }
                    Button("Disconnect ChatGPT") { m.act("disconnect-chatgpt") }
                }.disabled(m.busy != nil)
            }
            Section {
                HStack {
                    if let t = m.message { Text(t).font(.callout).foregroundStyle(.secondary) }
                    Spacer()
                    Button("Revert") { m.draft = m.saved }.disabled(m.draft == m.saved)
                    Button("Save and restart") { m.save() }.keyboardShortcut(.defaultAction).disabled(m.draft == m.saved)
                }
            }
        }.formStyle(.grouped)
    }
}

struct RootView: View {
    @State var tab = ProcessInfo.processInfo.environment["TWOSEAL_TAB"] ?? "needs"
    var body: some View {
        TabView(selection: $tab) {
            NeedsView().tabItem { Text("What's needed") }.tag("needs")
            ServerView().tabItem { Text("Server settings") }.tag("server")
        }.padding(12).frame(minWidth: 640, minHeight: 560)
    }
}

@MainActor final class AppDelegate: NSObject, NSApplicationDelegate, NSMenuDelegate, UNUserNotificationCenterDelegate {
    var item: NSStatusItem!, window: NSWindow?
    func applicationDidFinishLaunching(_ n: Notification) {
        item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        let icon = Bundle.main.image(forResource: "menubar") ?? NSImage(systemSymbolName: "circle.lefthalf.filled", accessibilityDescription: nil)!
        icon.isTemplate = true; icon.size = NSSize(width: 18, height: 18)
        item.button?.image = icon; item.button?.setAccessibilityLabel("Twoseal"); item.button?.toolTip = "Twoseal"
        let menu = NSMenu(); menu.delegate = self; item.menu = menu
        let center = UNUserNotificationCenter.current(); center.delegate = self
        center.requestAuthorization(options: [.alert, .sound]) { _, _ in }
        Model.shared.start()
        // Opened by macOS at login: stay in the menu bar. Opened by the person: show the window.
        let e = NSAppleEventManager.shared().currentAppleEvent
        let atLogin = e?.eventID == kAEOpenApplication && e?.paramDescriptor(forKeyword: keyAEPropData)?.enumCodeValue == keyAELaunchedAsLogInItem
        if !atLogin { showWindow() }
    }
    func applicationShouldHandleReopen(_ s: NSApplication, hasVisibleWindows f: Bool) -> Bool { showWindow(); return false }
    func applicationWillTerminate(_ n: Notification) { Model.shared.stop() }
    nonisolated func userNotificationCenter(_ c: UNUserNotificationCenter, willPresent n: UNNotification) async -> UNNotificationPresentationOptions { [.banner, .sound] }
    nonisolated func userNotificationCenter(_ c: UNUserNotificationCenter, didReceive r: UNNotificationResponse) async { await MainActor.run { Model.shared.dashboard() } }

    func menuNeedsUpdate(_ menu: NSMenu) {
        let m = Model.shared; menu.removeAllItems()
        menu.addItem(withTitle: m.statusText, action: nil, keyEquivalent: "")
        if m.openNeeds > 0 { add(menu, m.openNeeds == 1 ? "1 thing needs you" : "\(m.openNeeds) things need you", #selector(showWindow)) }
        menu.addItem(.separator())
        if m.running { add(menu, "Open Dashboard", #selector(openDashboard)) }
        add(menu, "Open Shared Folder", #selector(openShared))
        add(menu, "Settings…", #selector(showWindow), ",")
        add(menu, m.running ? "Stop Server" : "Start Server", #selector(toggle))
        menu.addItem(.separator())
        add(menu, "Quit Twoseal", #selector(quit), "q")
    }
    private func add(_ menu: NSMenu, _ t: String, _ s: Selector, _ k: String = "") { let i = NSMenuItem(title: t, action: s, keyEquivalent: k); i.target = self; menu.addItem(i) }
    @objc func openDashboard() { Model.shared.dashboard() }
    @objc func openShared() { try? FileManager.default.createDirectory(at: Paths.shared, withIntermediateDirectories: true); NSWorkspace.shared.open(Paths.shared) }
    @objc func toggle() { Model.shared.running ? Model.shared.stop() : Model.shared.restart() }
    @objc func quit() { NSApp.terminate(nil) }
    @objc func showWindow() {
        if window == nil {
            let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 700, height: 620), styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
            w.title = "Twoseal"; w.contentView = NSHostingView(rootView: RootView()); w.isReleasedWhenClosed = false; w.center(); window = w
        }
        Model.shared.check()
        window?.makeKeyAndOrderFront(nil); NSApp.activate(ignoringOtherApps: true)
    }
}

@main struct Main {
    @MainActor static func main() {
        signal(SIGPIPE, SIG_IGN)
        let app = NSApplication.shared, d = AppDelegate()
        app.delegate = d; app.setActivationPolicy(.accessory)
        withExtendedLifetime(d) { app.run() }
    }
}
