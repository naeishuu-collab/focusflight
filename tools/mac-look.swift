// look <url> <script to run first> <what to do once loaded> <picture>; prints what the page logged and what its WebGL can do.
import AppKit
import WebKit

let a = CommandLine.arguments
let probe = """
const c = document.createElement('canvas'), g = c.getContext('webgl2'); if (!g) return 'no webgl2';
const dbg = g.getExtension('WEBGL_debug_renderer_info'), s = g.getExtension('WEBGL_compressed_texture_s3tc'), q = g.getExtension('WEBGL_compressed_texture_s3tc_srgb');
const block = (f) => { while (g.getError()); g.bindTexture(g.TEXTURE_2D, g.createTexture()); g.texStorage2D(g.TEXTURE_2D, 1, f, 4, 4); const a = g.getError(); g.compressedTexSubImage2D(g.TEXTURE_2D, 0, 0, 0, 4, 4, f, new Uint8Array(8)); return a + '/' + g.getError() };
return JSON.stringify({ gpu: dbg && g.getParameter(dbg.UNMASKED_RENDERER_WEBGL), agent: navigator.userAgent, rgb: s && block(s.COMPRESSED_RGB_S3TC_DXT1_EXT), rgba: s && block(s.COMPRESSED_RGBA_S3TC_DXT1_EXT), srgb: q && block(q.COMPRESSED_SRGB_S3TC_DXT1_EXT), srgba: q && block(q.COMPRESSED_SRGB_ALPHA_S3TC_DXT1_EXT) });
"""
// What the page drew, read from the canvas itself: it may differ from what reaches the screen.
let drawn = """
const c = document.querySelector('.globe canvas'); if (!c) return '';
return await new Promise((ok) => { let n = 0; const f = () => requestAnimationFrame(() => { if (n++ < 20) return f(); ok(c.toDataURL('image/jpeg', 0.8)) }); dispatchEvent(new Event('resize')); f() });
"""
// A plain red square beside it: whether any WebGL reaches the screen at all.
let red = """
const c = document.createElement('canvas'); c.width = c.height = 80; c.style = 'position:fixed;right:0;bottom:0;z-index:99;width:80px;height:80px'; document.body.append(c);
const g = c.getContext('webgl2'); g.clearColor(1, 0, 0, 1); g.clear(g.COLOR_BUFFER_BIT); return 'red';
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
    _ = await js(red)
    try? await Task.sleep(for: .seconds(4))
    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
    p.arguments = ["-x", "-o", "-l", String(window.windowNumber), a[4]]
    try? p.run()
    p.waitUntilExit()
    let own = await js(drawn)
    if let comma = own.firstIndex(of: ","), let d = Data(base64Encoded: String(own[own.index(after: comma)...])) { try? d.write(to: URL(fileURLWithPath: a[4].replacingOccurrences(of: ".png", with: "-canvas.jpg"))) } else { print("no canvas:", own.prefix(200)) }
    if let shot = try? await view.takeSnapshot(configuration: nil), let t = shot.tiffRepresentation, let png = NSBitmapImageRep(data: t)?.representation(using: .png, properties: [:]) { try? png.write(to: URL(fileURLWithPath: a[4].replacingOccurrences(of: ".png", with: "-snapshot.png"))) }
    print(await js("return document.querySelector('.globe')?.className + ' ' + [...new Set(__log)].join('\\n')"))
    print(await js(probe))
    exit(0)
}
app.run()
