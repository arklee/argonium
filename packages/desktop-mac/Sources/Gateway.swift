import Foundation

@MainActor
final class Gateway {
    private let env = ProcessInfo.processInfo.environment
    private let port: UInt16
    private let home: URL
    private var child: Process?
    private var launching: Task<String, Error>?
    private var closing = false
    private(set) var shared = false
    var canShare: Bool { ownsProcess && launching == nil && !closing }
    var address: String { "ws://127.0.0.1:\(port)" }
    var ownsProcess: Bool { child?.isRunning == true }

    init() {
        port = UInt16(env["ARGONIUM_PORT"] ?? "") ?? 7979
        home =
            env["ARGONIUM_HOME"].map { URL(fileURLWithPath: $0) }
            ?? FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".argonium")
    }

    private func healthy() async -> Bool {
        let url = URL(string: "http://127.0.0.1:\(port)/healthz")!
        let request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 0.8)
        guard let (data, response) = try? await URLSession.shared.data(for: request),
            response.url == url, (response as? HTTPURLResponse)?.statusCode == 200,
            let body = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        else { return false }
        return body["ok"] as? Bool == true
    }

    func ensure() async throws -> String {
        if let launching { return try await launching.value }
        let task = Task { try await start() }
        launching = task
        defer { launching = nil }
        return try await task.value
    }

    // Sharing is opt-in for this app session. Never restart a server we just discovered.
    func setSharing(_ enabled: Bool) async throws {
        guard canShare, let process = child else { throw HostError("只能重启本应用启动的网关") }
        let task = Task {
            process.terminate()
            for _ in 0..<60 where process.isRunning { try await Task.sleep(for: .milliseconds(50)) }
            guard !process.isRunning else { throw HostError("网关未正常退出，请稍后重试") }
            shared = enabled
            do {
                let token = try await start()
                guard ownsProcess else { throw HostError("端口已由其他进程占用") }
                return token
            } catch {
                shared = false
                stopChild()
                if !closing { _ = try? await start() }
                throw error
            }
        }
        launching = task
        defer { launching = nil }
        _ = try await task.value
    }

    private func start() async throws -> String {
        if !(await healthy()) {
            guard !ownsProcess, !closing else { throw HostError("Gateway is unavailable") }
            let runtime = Bundle.main.resourceURL!.appendingPathComponent("runtime")
            let process = Process()
            process.executableURL = runtime.appendingPathComponent("bin/bun")
            process.arguments = ["--no-env-file", "--no-install", "--config=" + runtime.appendingPathComponent("bunfig.toml").path,
                                 runtime.appendingPathComponent("gateway/gateway.mjs").path, "serve"]
            var environment = env
            environment["ARGONIUM_HOST"] =
                shared && !CommandLine.arguments.contains("--smoke") ? "0.0.0.0" : "127.0.0.1"
            environment["ARGONIUM_DESKTOP_STDIN"] = "1"
            environment["ARGONIUM_PORT"] = String(port)
            environment["ARGONIUM_HOME"] = home.path
            environment["ARGONIUM_WEB_ROOT"] = runtime.appendingPathComponent("web/dist").path
            environment["ARGONIUM_OPEN_FRAGMENT"] = nil
            environment["ARGONIUM_BUNDLED_TOOLS"] = runtime.appendingPathComponent("tools").path
            process.environment = environment
            process.currentDirectoryURL = FileManager.default.homeDirectoryForCurrentUser
            process.standardInput = Pipe()
            process.standardOutput = FileHandle.nullDevice
            process.standardError = FileHandle.nullDevice
            try process.run()
            child = process
            let deadline = ContinuousClock.now + .seconds(20)
            while !(await healthy()) {
                guard process.isRunning else {
                    throw HostError("Gateway exited. Check port \(port) and runtime files.")
                }
                if ContinuousClock.now > deadline {
                    stopChild()
                    throw HostError("Gateway startup timed out")
                }
                try await Task.sleep(for: .milliseconds(120))
            }
            guard process.isRunning else { throw HostError("Gateway failed to bind to port \(port)") }
        }
        let token =
            env["ARGONIUM_TOKEN"] ?? (try? String(contentsOf: home.appendingPathComponent("token"), encoding: .utf8))
        guard let token = token?.trimmingCharacters(in: .whitespacesAndNewlines), !token.isEmpty else {
            throw HostError("Missing local gateway token")
        }
        return token
    }

    private func stopChild() {
        guard let child, child.isRunning else { return }
        child.terminate()
        for _ in 0..<60 where child.isRunning { Thread.sleep(forTimeInterval: 0.05) }
        if child.isRunning { kill(child.processIdentifier, SIGKILL) }
    }

    func shutdown() {
        closing = true
        launching?.cancel()
        stopChild()
    }
}
