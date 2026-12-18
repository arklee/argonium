import UniformTypeIdentifiers
import WebKit

struct HostError: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

// Use the existing desktop origin accepted by the gateway. Never load remote HTML in the privileged view.
final class Assets: NSObject, WKURLSchemeHandler {
    static let entry = URL(string: "argonium://app/")!
    static func trusted(_ url: URL?) -> Bool {
        guard let url else { return false }
        return url.scheme == "argonium" && url.host == "app" && url.port == nil && url.user == nil
            && url.password == nil
    }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url, Self.trusted(url) else {
            task.didFailWithError(URLError(.unsupportedURL))
            return
        }
        let path = url.path == "/" ? "/index.html" : url.path
        let res = Bundle.main.resourceURL!
        let isHost = ["/host.js", "/native.css", "/index.html"].contains(path)
        let root = isHost ? res : res.appendingPathComponent("runtime/web/dist")
        let file = root.appendingPathComponent(path).standardizedFileURL.resolvingSymlinksInPath()
        guard file.path.hasPrefix(root.resolvingSymlinksInPath().path + "/"),
            let data = try? Data(contentsOf: file, options: .mappedIfSafe)
        else {
            task.didFailWithError(URLError(.fileDoesNotExist))
            return
        }
        let ext = file.pathExtension
        let mime =
            ext == "js"
            ? "text/javascript" : UTType(filenameExtension: ext)?.preferredMIMEType ?? "application/octet-stream"
        let response = HTTPURLResponse(
            url: url, statusCode: 200, httpVersion: "HTTP/1.1",
            headerFields: [
                "Content-Type": mime, "Cache-Control": "no-store", "Access-Control-Allow-Origin": "argonium://app",
            ])!
        task.didReceive(response)
        task.didReceive(data)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}
