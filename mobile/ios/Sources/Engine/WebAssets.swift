import Foundation
import UniformTypeIdentifiers
import WebKit

/// Serves the bundled web pages from a secure custom scheme, so they behave like an ordinary origin
/// (same-origin module scripts, a secure context for the crypto the transport needs).
final class WebAssets: NSObject, WKURLSchemeHandler {
    static let scheme = "companion"
    static let host = "app"
    private var streams: [ObjectIdentifier: Task<Void, Never>] = [:]

    static func url(_ page: String) -> URL { URL(string: "\(scheme)://\(host)/\(page)")! }

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        if let url = task.request.url, url.host == Self.host, url.path.hasPrefix("/preview-video/") {
            let key = ObjectIdentifier(task)
            streams[key] = Task { @MainActor [weak self, weak webView] in
                defer { self?.streams[key] = nil }
                guard let webView, !Task.isCancelled else { return }
                do {
                    try await Self.stream(webView, task, url)
                } catch {
                    if !Task.isCancelled { task.didFailWithError(error) }
                }
            }
            return
        }
        guard let url = task.request.url, let file = Self.file(for: url) else {
            task.didFailWithError(URLError(.fileDoesNotExist)); return
        }
        do {
            let data = try Data(contentsOf: file)
            let type = UTType(filenameExtension: file.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
            let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1",
                                           headerFields: ["Content-Type": type, "Content-Length": "\(data.count)", "Access-Control-Allow-Origin": "*"])!
            task.didReceive(response)
            task.didReceive(data)
            task.didFinish()
        } catch {
            task.didFailWithError(error)
        }
    }

    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {
        streams.removeValue(forKey: ObjectIdentifier(task))?.cancel()
    }

    // Let WebKit drive buffering and seeking. Only the transcript can resolve the opaque URL.
    @MainActor
    private static func stream(_ webView: WKWebView, _ task: any WKURLSchemeTask, _ url: URL) async throws {
        let requested = task.request.value(forHTTPHeaderField: "Range")
        var range = requested ?? ""
        var next: Int?
        repeat {
            let result = try await webView.callAsyncJavaScript(
                "return await window.companionTranscript.readVideo(token, range)",
                arguments: ["token": url.lastPathComponent, "range": range], in: nil, contentWorld: .page)
            try Task.checkCancellation()
            guard let part = result as? [String: Any], let start = part["start"] as? Int,
                  let end = part["end"] as? Int, let size = part["size"] as? Int,
                  let mime = part["mime"] as? String, let data = part["data"] as? String,
                  let bytes = Data(base64Encoded: data), !bytes.isEmpty, next == nil || next == start
            else { throw URLError(.badServerResponse) }
            if next == nil {
                var headers = ["Content-Type": mime, "Content-Length": String(end - start + 1),
                               "Accept-Ranges": "bytes", "Cache-Control": "no-store"]
                if requested != nil { headers["Content-Range"] = "bytes \(start)-\(end)/\(size)" }
                task.didReceive(HTTPURLResponse(url: url, statusCode: requested == nil ? 200 : 206,
                                               httpVersion: "HTTP/1.1", headerFields: headers)!)
            }
            try Task.checkCancellation()
            task.didReceive(bytes)
            try Task.checkCancellation()
            let offset = start + bytes.count
            if offset > end { task.didFinish(); return }
            next = offset
            range = "bytes=\(offset)-\(end)"
        } while !Task.isCancelled
    }

    /// Only files inside the bundled `Web` folder are reachable.
    private static func file(for url: URL) -> URL? {
        guard let root = Bundle.main.url(forResource: "Web", withExtension: nil) else { return nil }
        let relative = url.path.split(separator: "/").map(String.init)
        guard !relative.contains("..") else { return nil }
        let file = relative.reduce(root) { $0.appendingPathComponent($1) }
        return FileManager.default.fileExists(atPath: file.path) ? file : nil
    }
}
