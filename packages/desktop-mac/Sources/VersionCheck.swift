import AppKit

struct VersionCheck: Decodable {
    let version: String
    let notes: String?
    let url: URL?

    static func components(_ text: String) throws -> [Int] {
        let value = text.hasPrefix("v") ? String(text.dropFirst()) : text
        let parts = value.split(separator: ".", omittingEmptySubsequences: false)
        let numbers = parts.compactMap { Int($0) }
        guard numbers.count == 3, parts.count == 3, numbers.allSatisfy({ $0 >= 0 }) else {
            throw HostError("需要 x.y.z 格式的版本号")
        }
        return numbers
    }

    @MainActor static func present() async throws {
        guard let feed = ProcessInfo.processInfo.environment["ARGONIUM_UPDATE_FEED"],
            let source = URL(string: feed), source.scheme == "https",
            let current = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String
        else { throw HostError("请设置 HTTPS 版本源") }
        let (data, response) = try await URLSession.shared.data(for: URLRequest(url: source, timeoutInterval: 10))
        guard (response as? HTTPURLResponse)?.statusCode == 200, response.url?.scheme == "https" else {
            throw HostError("无法读取版本源")
        }
        let info = try JSONDecoder().decode(Self.self, from: data)
        let alert = NSAlert()
        if try components(current).lexicographicallyPrecedes(components(info.version)) {
            alert.messageText = "发现新版本 " + info.version
            alert.informativeText = String((info.notes ?? "").prefix(2000))
            if let url = info.url, url.scheme == "https", url.host != nil {
                alert.addButton(withTitle: "稍后")
                alert.addButton(withTitle: "打开下载页")
                if alert.runModal() == .alertSecondButtonReturn { NSWorkspace.shared.open(url) }
                return
            }
        } else {
            alert.messageText = "当前已是最新版本 " + current
        }
        alert.runModal()
    }
}
