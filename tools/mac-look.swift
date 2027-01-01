// look <url> <script to run first> <what to do once loaded> <picture>; prints what the page logged and what its WebGL can do.
import AppKit
import WebKit

let a = CommandLine.arguments
let probe = """
const c = document.createElement('canvas'), g = c.getContext('webgl2'); if (!g) return 'no webgl2';
const dbg = g.getExtension('WEBGL_debug_renderer_info'), s = g.getExtension('WEBGL_compressed_texture_s3tc'), q = g.getExtension('WEBGL_compressed_texture_s3tc_srgb');
const block = (f) => { while (g.getError()); g.bindTexture(g.TEXTURE_2D, g.createTexture()); g.texStorage2D(g.TEXTURE_2D, 1, f, 4, 4); const a = g.getError(); g.compressedTexSubImage2D(g.TEXTURE_2D, 0, 0, 0, 4, 4, f, new Uint8Array(8)); return a + '/' + g.getError() };
return JSON.stringify({ gpu: dbg && g.getParameter(dbg.UNMASKED_RENDERER_WEBGL), agent: navigator.userAgent, rgb: s && block(s.COMPRESSED_RGB_S3TC_DXT1_EXT), rgba: s && block(s.COMPRESSED_RGBA_S3TC_DXT1_EXT), srgb: q && block(q.COMPRESSED_SRGB_S3TC_DXT1_EXT), srgba: q && block(q.COMPRESSED_SRGB_ALPHA_S3TC_DXT1_EXT), all: g.getSupportedExtensions() });
"""
let app = NSApplication.shared
app.setActivationPolicy(.regular)
let conf = WKWebViewConfiguration()
conf.userContentController.addUserScript(WKUserScript(source: try! String(contentsOfFile: a[2], encoding: .utf8), injectionTime: .atDocumentStart, forMainFrameOnly: true))
let window = NSWindow(contentRect: NSRect(x: 0, y: 60, width: 1000, height: 640), styleMask: [.titled], backing: .buffered, defer: false)
let view = WKWebView(frame: window.contentLayoutRect, configuration: conf)
window.contentView = view
window.makeKeyAndOrderFront(nil)
app.activate(ignoringOtherApps: true)
view.load(URLRequest(url: URL(string: a[1])!))
@MainActor func js(_ s: String) async -> String {
    do { return String(describing: try await view.callAsyncJavaScript(s, contentWorld: .page) ?? "nothing") } catch { return "js failed: \(error)" }
}
Task { @MainActor in
    try? await Task.sleep(for: .seconds(5))
    print("==", a[4], await js(a[3]))
    for _ in 0..<25 {
        if await js("return document.querySelector('.globe.ready') ? 'yes' : 'no'") == "yes" { break }
        try? await Task.sleep(for: .seconds(1))
    }
    try? await Task.sleep(for: .seconds(4))
    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
    p.arguments = ["-x", "-o", "-l", String(window.windowNumber), a[4]]
    try? p.run()
    p.waitUntilExit()
    print(await js("return document.querySelector('.globe')?.className + ' ' + [...new Set(__log)].join('\\n')"))
    print(await js(probe))
    exit(0)
}
app.run()
