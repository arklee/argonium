import AppKit
import UserNotifications
import WebKit

@main @MainActor
final class App: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate,
    WKScriptMessageHandlerWithReply, UNUserNotificationCenterDelegate
{
    let gateway = Gateway()
    let smoke = CommandLine.arguments.contains("--smoke")
    var local = false
    var fragment = ProcessInfo.processInfo.environment["ARGONIUM_OPEN_FRAGMENT"]
    var ready = false
    var window: MainWindow!
    var page: WKWebView!
    private var panel: ActionsPanel?
    private var materialMenu: NSMenuItem!
    private var shareMenu: NSMenuItem!
    private var keepMenu: NSMenuItem!
    private var presenting = false

    static func main() {
        let app = NSApplication.shared
        let delegate = App()
        if !delegate.smoke, let id = Bundle.main.bundleIdentifier,
            let running = NSRunningApplication.runningApplications(withBundleIdentifier: id)
                .first(where: { $0.processIdentifier != ProcessInfo.processInfo.processIdentifier })
        {
            running.activate(options: [])
            return
        }
        app.setActivationPolicy(delegate.smoke ? .accessory : .regular)
        app.delegate = delegate
        withExtendedLifetime(delegate) { app.run() }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        if smoke && ProcessInfo.processInfo.environment["ARGONIUM_HOME"] == nil { exit(2) }
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(Assets(), forURLScheme: "argonium")
        config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "argonium")
        if smoke { config.websiteDataStore = .nonPersistent() }
        // WebKit's macOS background switch is not a public SDK property. Fall back to solid if absent.
        let transparency =
            ProcessInfo.processInfo.environment["ARGONIUM_SOLID_SIDEBAR"] != "1"
            && config.responds(to: NSSelectorFromString("_setDrawsBackground:"))
        if transparency {
            config.setValue(false, forKey: "drawsBackground")
        }
        page = WKWebView(frame: .zero, configuration: config)
        page.underPageBackgroundColor = .clear
        page.navigationDelegate = self
        page.uiDelegate = self
        window = MainWindow(page: page, transparency: transparency)
        window.delegate = self
        if !smoke {
            window.setFrameAutosaveName("Main")
            window.fitScreen()
            UNUserNotificationCenter.current().delegate = self
            createMenus()
            NSWorkspace.shared.notificationCenter.addObserver(
                self, selector: #selector(syncMaterial),
                name: NSWorkspace.accessibilityDisplayOptionsDidChangeNotification, object: nil)
        }
        page.load(URLRequest(url: Assets.entry))
        DispatchQueue.main.asyncAfter(deadline: .now() + 30) { [weak self] in
            guard let self else { return }
            if self.smoke {
                self.fail("Smoke timeout")
            } else if !self.ready {
                self.fail("The interface did not load.")
            }
        }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if ready { show() }
        return true
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        if UserDefaults.standard.bool(forKey: "keepRunning") && gateway.ownsProcess {
            sender.orderOut(nil)
            return false
        }
        return true
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
    func applicationWillTerminate(_ notification: Notification) { gateway.shutdown() }

    func show() {
        guard !smoke else { return }
        NSApp.activate(ignoringOtherApps: true)
        if window.isMiniaturized { window.deminiaturize(nil) }
        window.makeKeyAndOrderFront(nil)
        window.alignButtons()
        window.makeFirstResponder(page)
    }

    func fail(_ message: String) {
        if smoke {
            fputs("Native test failed: \(message)\n", stderr)
            gateway.shutdown()
            exit(1)
        }
        guard !presenting else { return }
        presenting = true
        let alert = NSAlert()
        alert.messageText = "Argonium Native"
        alert.informativeText = message
        alert.addButton(withTitle: "重试")
        alert.addButton(withTitle: "退出")
        NSApp.activate(ignoringOtherApps: true)
        if alert.runModal() == .alertFirstButtonReturn {
            page.load(URLRequest(url: Assets.entry))
        } else {
            NSApp.terminate(nil)
        }
        presenting = false
    }

    func send(_ event: String, _ value: String) {
        page.callAsyncJavaScript(
            "window.argonNativeEvent?.(event, value)",
            arguments: ["event": event, "value": value], in: nil, in: .page, completionHandler: nil)
    }

    func webView(
        _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        let url = action.request.url
        // React extension slots run in sandboxed srcdoc frames. They have no access to the native bridge.
        if action.targetFrame?.isMainFrame == false
            && ["about:blank", "about:srcdoc"].contains(url?.absoluteString ?? "")
        {
            decisionHandler(.allow)
            return
        }
        if action.targetFrame?.isMainFrame == true && Assets.trusted(url) && url?.path == "/" {
            decisionHandler(.allow)
            return
        }
        decisionHandler(.cancel)
        if let url, action.sourceFrame.isMainFrame, Assets.trusted(action.sourceFrame.request.url),
            action.navigationType == .linkActivated || action.targetFrame == nil,
            ["https", "http", "mailto"].contains(url.scheme ?? "")
        {
            NSWorkspace.shared.open(url)
        }
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) { local = false }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if (error as NSError).code != NSURLErrorCancelled { fail(error.localizedDescription) }
    }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        local = false
        webView.load(URLRequest(url: Assets.entry))
    }

    func webView(
        _ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
        initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void
    ) {
        guard frame.isMainFrame, Assets.trusted(frame.request.url) else {
            completionHandler(nil)
            return
        }
        let dialog = NSOpenPanel()
        dialog.allowsMultipleSelection = parameters.allowsMultipleSelection
        dialog.canChooseDirectories = parameters.allowsDirectories
        dialog.beginSheetModal(for: window) { completionHandler($0 == .OK ? dialog.urls : nil) }
    }

    private func createMenus() {
        let bar = NSMenu()
        func group(_ title: String) -> NSMenu {
            let menu = NSMenu(title: title)
            bar.addItem(withTitle: title, action: nil, keyEquivalent: "").submenu = menu
            return menu
        }
        let app = group("Argonium Native")
        app.addItem(
            withTitle: "关于 Argonium Native", action: #selector(NSApp.orderFrontStandardAboutPanel(_:)),
            keyEquivalent: "")
        app.addItem(.separator())
        app.addItem(withTitle: "隐藏 Argonium Native", action: #selector(NSApp.hide(_:)), keyEquivalent: "h")
        app.addItem(withTitle: "退出 Argonium Native", action: #selector(NSApp.terminate(_:)), keyEquivalent: "q")
        let edit = group("编辑")
        for (label, command, key) in [
            ("撤销", "undo:", "z"), ("重做", "redo:", "Z"), ("剪切", "cut:", "x"), ("复制", "copy:", "c"),
            ("粘贴", "paste:", "v"), ("全选", "selectAll:", "a"),
        ] {
            edit.addItem(withTitle: label, action: NSSelectorFromString(command), keyEquivalent: key)
        }
        let view = group("显示")
        func item(_ menu: NSMenu, _ title: String, _ action: Selector, _ key: String = "") -> NSMenuItem {
            let entry = menu.addItem(withTitle: title, action: action, keyEquivalent: key)
            if key.first?.isUppercase == true {
                entry.keyEquivalent = key.lowercased()
                entry.keyEquivalentModifierMask = [.command, .shift]
            }
            entry.target = self
            return entry
        }
        _ = item(view, "快速操作…", #selector(quickActions), "K")
        materialMenu = item(view, "透明侧栏", #selector(toggleMaterial), "G")
        syncMaterial()
        let full = view.addItem(withTitle: "切换全屏", action: #selector(NSWindow.toggleFullScreen(_:)), keyEquivalent: "f")
        full.keyEquivalentModifierMask = [.command, .control]
        if ProcessInfo.processInfo.environment["ARGONIUM_UPDATE_FEED"] != nil {
            _ = item(view, "检查版本…", #selector(checkVersion))
        }
        let server = group("网关")
        _ = item(server, "使用本机网关", #selector(useLocal))
        _ = item(server, "连接其他网关…", #selector(useRemote))
        shareMenu = item(server, "允许局域网连接…", #selector(toggleShare))
        keepMenu = item(server, "关窗后保持自启网关运行", #selector(toggleKeep))
        keepMenu.state = UserDefaults.standard.bool(forKey: "keepRunning") ? .on : .off
        let windows = group("窗口")
        windows.addItem(withTitle: "最小化", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windows.addItem(withTitle: "缩放", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
        windows.addItem(withTitle: "关闭窗口", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        NSApp.windowsMenu = windows
        NSApp.mainMenu = bar
    }

    @objc private func toggleShare() {
        guard gateway.canShare, local || gateway.shared else { return }
        let enable = !gateway.shared
        let alert = NSAlert()
        alert.messageText = enable ? "允许局域网连接？" : "停止局域网共享？"
        alert.informativeText = (enable ? "仅在可信网络中使用。网关将监听所有 IPv4 接口，直到关闭共享或退出应用。\n" : "") + "重启网关会中断正在运行的任务和终端。"
        alert.addButton(withTitle: "取消")
        alert.addButton(withTitle: "重启网关")
        guard alert.runModal() == .alertSecondButtonReturn else { return }
        Task {
            do { try await gateway.setSharing(enable) } catch { NSAlert(error: error).runModal() }
        }
    }

    @objc private func checkVersion() {
        Task {
            do { try await VersionCheck.present() } catch { NSAlert(error: error).runModal() }
        }
    }

    @objc private func useLocal() { send("gateway", "local") }
    @objc private func useRemote() { send("gateway", "remote") }
    @objc private func toggleKeep() {
        keepMenu.state = keepMenu.state == .on ? .off : .on
        UserDefaults.standard.set(keepMenu.state == .on, forKey: "keepRunning")
    }
    @objc private func toggleMaterial() {
        UserDefaults.standard.set(window.material != "solid", forKey: "solidSidebar")
        syncMaterial()
    }
    @objc private func syncMaterial() {
        materialMenu.state = window.material == "solid" ? .off : .on
        if ready { send("material", window.material) }
    }
    @objc private func quickActions() {
        if let panel, panel.isVisible {
            panel.orderOut(nil)
            return
        }
        let actions =
            panel
            ?? ActionsPanel { [weak self] choice in
                guard let self else { return }
                self.window.makeKeyAndOrderFront(nil)
                if choice == "material" { self.toggleMaterial() } else { self.send("shortcut", choice) }
            }
        panel = actions
        actions.setFrameOrigin(
            NSPoint(
                x: window.frame.midX - actions.frame.width / 2, y: window.frame.midY - actions.frame.height / 2 + 40))
        if let screen = window.screen {
            actions.setFrame(actions.constrainFrameRect(actions.frame, to: screen), display: false)
        }
        actions.makeKeyAndOrderFront(nil)
    }
}

extension App: NSMenuItemValidation {
    func validateMenuItem(_ menuItem: NSMenuItem) -> Bool {
        if menuItem === shareMenu {
            menuItem.state = gateway.shared && gateway.ownsProcess ? .on : .off
            return gateway.canShare && (local || gateway.shared)
        }
        if menuItem === materialMenu { return window.canShowMaterial }
        return true
    }
}
