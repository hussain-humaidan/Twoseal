// icon.swift LOGO OUT_DIR MENUBAR: writes Twoseal.iconset in the macOS icon shape, and the menu bar image.
import AppKit
let a = CommandLine.arguments
guard a.count == 4, let bar = NSImage(contentsOfFile: a[3]), let logo = NSImage(contentsOfFile: a[1]) else { fatalError("usage: icon LOGO OUT_DIR MENUBAR") }
let dir = URL(fileURLWithPath: a[2]).appendingPathComponent("Twoseal.iconset")
try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
for (pt, scale) in [16, 32, 128, 256, 512].flatMap({ p in [(p, 1), (p, 2)] }) {
    let px = pt * scale, s = CGFloat(px) / 1024
    let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: px, pixelsHigh: px, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    NSGraphicsContext.saveGraphicsState(); NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    NSGraphicsContext.current!.imageInterpolation = .high
    let r = NSRect(x: 100 * s, y: 100 * s, width: 824 * s, height: 824 * s)
    NSBezierPath(roundedRect: r, xRadius: 185 * s, yRadius: 185 * s).addClip()
    logo.draw(in: r); NSGraphicsContext.restoreGraphicsState()
    try rep.representation(using: .png, properties: [:])!.write(to: dir.appendingPathComponent("icon_\(pt)x\(pt)\(scale == 2 ? "@2x" : "").png"))
}
for scale in [1, 2] {
    let px = 18 * scale
    let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: px, pixelsHigh: px, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    NSGraphicsContext.saveGraphicsState(); NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    NSGraphicsContext.current!.imageInterpolation = .high
    bar.draw(in: NSRect(x: 0, y: 0, width: px, height: px)); NSGraphicsContext.restoreGraphicsState()
    try rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: a[2]).appendingPathComponent(scale == 2 ? "menubar@2x.png" : "menubar.png"))
}
