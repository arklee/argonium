import AppKit
import UserNotifications
import WebKit

extension App {
    func userContentController(
        _ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
        replyHandler: @escaping (Any?, String?) -> Void
    ) {
        guard message.webView === page, message.frameInfo.isMainFrame, Assets.trusted(message.frameInfo.request.url),
            let args = message.body as? [String: Any], let action = args["action"] as? String
        else {
            replyHandler(nil, "Untrusted request")
            return
        }
        Task { @MainActor in
            do { replyHandler(try await handle(action, args), nil) } catch {
                replyHandler(nil, error.localizedDescription)
            }
        }
    }

    private func handle(_ action: String, _ args: [String: Any]) async throws -> Any {
        switch action {
        case "bootstrap":
            local = false
            let active = args["active"] as? String
            var result: [String: Any] = [
                "local": gateway.address, "material": window.material, "smoke": smoke,
                "preview": CommandLine.arguments.contains("--preview-zh"),
            ]
            if let fragment {
                result["fragment"] = fragment
                self.fragment = nil
            } else if args["remote"] as? Bool != true && (active == nil || active == gateway.address) {
                do {
                    result["token"] = try await gateway.ensure()
                    local = true
                } catch { result["error"] = error.localizedDescription }
            }
            return result
        case "theme":
            switch args["theme"] as? String {
            case "light": NSApp.appearance = NSAppearance(named: .aqua)
            case "dark": NSApp.appearance = NSAppearance(named: .darkAqua)
            default: NSApp.appearance = nil
            }
        case "drag": window.dragHeader()
        case "ready":
            ready = true
            show()
        case "failed": fail(args["message"] as? String ?? "Failed to load")
        case "warning":
            if !smoke {
                let alert = NSAlert()
                alert.messageText = "本机网关连接失败"
                alert.informativeText = args["message"] as? String ?? ""
                _ = await alert.beginSheetModal(for: window)
            }
        case "files":
            guard local else { throw HostError("Local gateway required") }
            return try await files(args["op"] as? String, args["path"] as? String)
        case "notify":
            guard !smoke, let id = args["id"] as? String, let title = args["title"] as? String else { return false }
            let center = UNUserNotificationCenter.current()
            guard try await center.requestAuthorization(options: [.alert, .sound]) else { return false }
            let content = UNMutableNotificationContent()
            content.title = title
            content.body = args["body"] as? String ?? ""
            if args["silent"] as? Bool != true { content.sound = .default }
            try await center.add(UNNotificationRequest(identifier: id, content: content, trigger: nil))
        case "dismiss":
            if let id = args["id"] as? String {
                UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: [id])
            }
        case "smokeClick" where smoke:
            _ = try await page.evaluateJavaScript("window.argonNativeEvent('notification', 'smoke')")
        case "smoke" where smoke:
            var result = args["result"] as? [String: Any] ?? [:]
            let owned = gateway.ownsProcess
            result["owned"] = owned
            if owned {
                try await gateway.setSharing(true)
                try await gateway.setSharing(false)
            }
            result["ownership"] = owned == gateway.canShare && !gateway.shared
            result["version"] = try VersionCheck.components("v0.9.9").lexicographicallyPrecedes(
                VersionCheck.components("0.10.0"))
            result["transparent"] = window.material != "solid"
            if let button = window.standardWindowButton(.closeButton) {
                result["buttonY"] = window.frame.height - button.convert(button.bounds, to: nil).midY
            }
            print(
                "ARGONIUM_NATIVE", String(decoding: try JSONSerialization.data(withJSONObject: result), as: UTF8.self))
            gateway.shutdown()
            exit(0)
        default: throw HostError("Unsupported desktop request")
        }
        return true
    }

    private func files(_ op: String?, _ path: String?) async throws -> Any {
        let url = path.flatMap { $0.hasPrefix("/") ? URL(fileURLWithPath: $0).resolvingSymlinksInPath() : nil }
        if op == "pick" {
            let dialog = NSOpenPanel()
            dialog.canChooseFiles = false
            dialog.canChooseDirectories = true
            dialog.directoryURL = url
            if await dialog.beginSheetModal(for: window) == .OK, let path = dialog.url?.path { return path }
            return NSNull()
        }
        guard let url, FileManager.default.fileExists(atPath: url.path) else { throw HostError("Invalid local path") }
        switch op {
        case "reveal": NSWorkspace.shared.activateFileViewerSelecting([url])
        case "open":
            let workspace = NSWorkspace.shared
            if workspace.isFilePackage(atPath: url.path)
                || FileManager.default.isExecutableFile(atPath: url.path) && !url.hasDirectoryPath
                || ["command", "sh", "scpt", "pkg", "workflow", "webloc", "url"].contains(
                    url.pathExtension.lowercased())
            {
                workspace.activateFileViewerSelecting([url])
            } else if !workspace.open(url) {
                throw HostError("Could not open file")
            }
        case "trash":
            guard let path, url.path != "/",
                url != FileManager.default.homeDirectoryForCurrentUser.resolvingSymlinksInPath()
            else { throw HostError("Invalid local path") }
            try FileManager.default.trashItem(at: URL(fileURLWithPath: path), resultingItemURL: nil)
        default: throw HostError("Unknown file action")
        }
        return NSNull()
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        let id = response.notification.request.identifier
        Task { @MainActor in
            show()
            send("notification", id)
            completionHandler()
        }
    }
}
