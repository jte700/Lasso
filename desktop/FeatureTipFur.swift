// The painted fur at the top of a tip's card: a speech bubble of some forty
// thousand short brush strokes in Lasso's blues, drawn by the graphics chip
// every frame, with the key to press spelled in pale fur across the middle.
// The strokes part round the pointer and spring back after it, a puff goes
// through them when the demo below presses its key, and one word grows out
// of another. With Reduce Motion it is drawn once and left still.

import Cocoa
import MetalKit
import SwiftUI

struct FeatureTipFur: NSViewRepresentable {
    let page: FeatureTipPage
    /// When the page opened: the same clock as the demo under it.
    let start: Date

    /// The bubble with the tip of its tail.
    static let size = CGSize(width: 360, height: 188)

    func makeNSView(context: Context) -> FeatureTipFurView { FeatureTipFurView(frame: CGRect(origin: .zero, size: Self.size)) }

    func updateNSView(_ view: FeatureTipFurView, context: Context) { view.show(page, since: start) }
}

/// One brush stroke, as the shader reads it.
private struct FurStroke {
    var root: SIMD2<Float>
    /// Angle, length, width and a number of its own from 0 to 1.
    var shape: SIMD4<Float>
    var color: SIMD4<Float>
}

private struct FurFrame {
    /// Width, height, time, and how far the new word has grown in.
    var stage: SIMD4<Float>
    /// The word's scale, the middle it is pressed about, and 1 while the word itself is drawn.
    var word: SIMD4<Float>
}

/// How far the strokes are pushed aside, on a coarse grid of springs.
private struct FurField {
    static let pitch: Float = 8
    static let columns = Int(FeatureTipFur.size.width) / 8 + 2
    static let rows = Int(FeatureTipFur.size.height) / 8 + 2
    private static let stiffness: Float = 70, damping: Float = 11

    private(set) var push = [SIMD2<Float>](repeating: .zero, count: columns * rows)
    private var speed = [SIMD2<Float>](repeating: .zero, count: columns * rows)

    mutating func step(_ seconds: Float, pointer: SIMD2<Float>?, moving: SIMD2<Float>) {
        // Short steps keep the springs steady through a slow frame.
        let steps = max(1, Int((seconds * 120).rounded(.up))), dt = seconds / Float(steps)
        for _ in 0..<steps {
            for index in push.indices {
                var force = -Self.stiffness * push[index] - Self.damping * speed[index]
                if let pointer {
                    let away = Self.place(index) - pointer
                    let distance = simd_length(away)
                    if distance < 70 {
                        let near = exp(-distance * distance / 900)
                        force += (away / max(distance, 4) * 85 + moving * 0.34) * near
                    }
                }
                speed[index] += force * dt
                push[index] += speed[index] * dt
            }
        }
    }

    /// A puff of air outward from `centre`, as a key lands.
    mutating func puff(from centre: SIMD2<Float>) {
        for index in push.indices {
            let away = Self.place(index) - centre
            let distance = simd_length(away)
            speed[index] += away / max(distance, 6) * 13 * exp(-distance * distance / 12_000)
        }
    }

    private static func place(_ index: Int) -> SIMD2<Float> {
        SIMD2(Float(index % columns), Float(index / columns)) * pitch
    }
}

final class FeatureTipFurView: MTKView, MTKViewDelegate {
    /// What every card shares once made: compiling the shader and laying out the strokes takes a moment.
    private final class Studio {
        static let shared = Studio()
        let device: MTLDevice
        let queue: MTLCommandQueue
        let pipeline: MTLRenderPipelineState
        let coat: MTLBuffer, coatCount: Int
        let letters: MTLBuffer, letterCount: Int

        private init?() {
            guard let device = MTLCreateSystemDefaultDevice(), let queue = device.makeCommandQueue(),
                  let library = try? device.makeLibrary(source: FeatureTipFurView.shader, options: nil) else { return nil }
            let description = MTLRenderPipelineDescriptor()
            description.vertexFunction = library.makeFunction(name: "fur_vertex")
            description.fragmentFunction = library.makeFunction(name: "fur_fragment")
            description.colorAttachments[0].pixelFormat = .bgra8Unorm
            description.rasterSampleCount = FeatureTipFurView.samples
            let coat = FurCoat.coat(), letters = FurCoat.letters()
            guard let pipeline = try? device.makeRenderPipelineState(descriptor: description),
                  let coatBuffer = device.makeBuffer(bytes: coat, length: MemoryLayout<FurStroke>.stride * coat.count),
                  let letterBuffer = device.makeBuffer(bytes: letters, length: MemoryLayout<FurStroke>.stride * letters.count)
            else { return nil }
            self.device = device
            self.queue = queue
            self.pipeline = pipeline
            self.coat = coatBuffer
            coatCount = coat.count
            self.letters = letterBuffer
            letterCount = letters.count
        }
    }

    private static let samples = 4
    /// The middle of the word, which the key press shrinks it toward.
    static let wordCentre = CGPoint(x: 180, y: 78)
    private static let widestWord: CGFloat = 250

    private let studio = Studio.shared
    private var page = FeatureTipPage.typing
    private var start = Date()
    private var field = FurField()
    private var masks: [String: MTLTexture] = [:]
    private var lastFrame: Date?
    private var pressesFelt = 0
    private var pressedAt: Date?
    private var pointer: SIMD2<Float>?
    private var lastPointer: SIMD2<Float>?
    private let still = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion

    init(frame: CGRect) {
        super.init(frame: frame, device: studio?.device)
        delegate = self
        colorPixelFormat = .bgra8Unorm
        sampleCount = Self.samples
        clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 0)
        layer?.isOpaque = false
        preferredFramesPerSecond = 60
        if still || studio == nil {
            isPaused = true
            enableSetNeedsDisplay = true
        }
        setAccessibilityElement(false)
    }

    required init(coder: NSCoder) { fatalError("The fur is only made in code.") }

    func show(_ page: FeatureTipPage, since start: Date) {
        guard page != self.page || start != self.start else { return }
        self.page = page
        self.start = start
        pressesFelt = 0
        pressedAt = nil
        if still { needsDisplay = true }
    }

    // MARK: The pointer

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        trackingAreas.forEach(removeTrackingArea)
        // The card never takes focus, so its panel is never the key window.
        addTrackingArea(NSTrackingArea(rect: bounds, options: [.mouseMoved, .mouseEnteredAndExited, .activeAlways],
                                       owner: self))
    }

    override func mouseMoved(with event: NSEvent) { follow(convert(event.locationInWindow, from: nil)) }
    override func mouseEntered(with event: NSEvent) { mouseMoved(with: event) }
    override func mouseExited(with event: NSEvent) {
        pointer = nil
        lastPointer = nil
    }

    /// `point` in the view's own coordinates, from its bottom left.
    func follow(_ point: CGPoint) { pointer = SIMD2(Float(point.x), Float(bounds.height - point.y)) }

    // MARK: Drawing

    func mtkView(_ view: MTKView, drawableSizeWillChange size: CGSize) {}

    func draw(in view: MTKView) {
        guard let studio, let pass = currentRenderPassDescriptor, let drawable = currentDrawable,
              let commands = studio.queue.makeCommandBuffer(),
              let encoder = commands.makeRenderCommandEncoder(descriptor: pass) else { return }
        let now = Date()
        let elapsed = still ? (page.greeting.map { $0.until + 1 } ?? 0) + page.still : now.timeIntervalSince(start)
        if !still { move(to: now, elapsed: elapsed) }
        let fur = page.fur(at: elapsed)
        guard let previous = mask(fur.previous), let word = mask(fur.word),
              let push = studio.device.makeBuffer(bytes: field.push, length: MemoryLayout<SIMD2<Float>>.stride * field.push.count)
        else { return encoder.endEncoding() }

        var frame = FurFrame(
            stage: SIMD4(Float(Self.bubble.width), Float(Self.bubble.height),
                         Float(elapsed.truncatingRemainder(dividingBy: 600)), Float(fur.grown)),
            word: SIMD4(Float(1 - 0.1 * pressed(at: now)), Float(Self.wordCentre.x), Float(Self.wordCentre.y), 0))
        encoder.setRenderPipelineState(studio.pipeline)
        encoder.setVertexBuffer(push, offset: 0, index: 2)
        encoder.setVertexTexture(previous, index: 0)
        encoder.setVertexTexture(word, index: 1)
        for (strokes, count, isWord) in [(studio.coat, studio.coatCount, false), (studio.letters, studio.letterCount, true)] {
            frame.word.w = isWord ? 1 : 0
            encoder.setVertexBuffer(strokes, offset: 0, index: 0)
            encoder.setVertexBytes(&frame, length: MemoryLayout<FurFrame>.stride, index: 1)
            encoder.drawPrimitives(type: .triangleStrip, vertexStart: 0, vertexCount: 8, instanceCount: count)
        }
        encoder.endEncoding()
        commands.present(drawable)
        commands.commit()
    }

    private static var bubble: CGSize { FeatureTipFur.size }

    private func move(to now: Date, elapsed: Double) {
        let seconds = Float(min(0.05, max(0.001, now.timeIntervalSince(lastFrame ?? now))))
        lastFrame = now
        var moving = SIMD2<Float>.zero
        if let pointer, let lastPointer {
            moving = (pointer - lastPointer) / seconds
            let speed = simd_length(moving)
            if speed > 500 { moving *= 500 / speed }
        }
        lastPointer = pointer
        field.step(seconds, pointer: pointer, moving: moving)
        let presses = page.pressCount(at: elapsed)
        if presses > pressesFelt {
            field.puff(from: SIMD2(Float(Self.wordCentre.x), Float(Self.wordCentre.y)))
            pressedAt = now
        }
        pressesFelt = presses
    }

    /// 1 with the key all the way down, back to 0 as it comes up.
    private func pressed(at now: Date) -> Double {
        guard let pressedAt else { return 0 }
        let time = now.timeIntervalSince(pressedAt)
        if time < 0.07 { return time / 0.07 }
        return max(0, 1 - (time - 0.07) / 0.24)
    }

    /// Where `word`'s letters are, white on black, kept once drawn.
    private func mask(_ word: String) -> MTLTexture? {
        if let known = masks[word] { return known }
        let scale = 2, width = Int(Self.bubble.width) * scale, height = Int(Self.bubble.height) * scale
        guard let device, let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width,
                                                  space: CGColorSpaceCreateDeviceGray(),
                                                  bitmapInfo: CGImageAlphaInfo.none.rawValue) else { return nil }
        context.scaleBy(x: CGFloat(scale), y: CGFloat(scale))
        func line(_ size: CGFloat) -> NSAttributedString {
            NSAttributedString(string: word, attributes: [.font: LoopLook.nsFont(size, .bold), .foregroundColor: NSColor.white,
                                                          .strokeColor: NSColor.white, .strokeWidth: -5])
        }
        var size: CGFloat = ["\\": 88, "\u{2192}": 118][word] ?? 70
        size *= min(1, Self.widestWord / line(size).size().width)
        let text = line(size), bounds = text.size(), font = LoopLook.nsFont(size, .bold)
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: false)
        // Set by the capitals' middle rather than the line's, which hangs low.
        let baseline = Self.bubble.height - Self.wordCentre.y - font.capHeight / 2
        text.draw(at: CGPoint(x: Self.wordCentre.x - bounds.width / 2, y: baseline + font.descender))
        NSGraphicsContext.restoreGraphicsState()
        let description = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .r8Unorm, width: width, height: height, mipmapped: false)
        guard let data = context.data, let texture = device.makeTexture(descriptor: description) else { return nil }
        texture.replace(region: MTLRegionMake2D(0, 0, width, height), mipmapLevel: 0, withBytes: data, bytesPerRow: width)
        masks[word] = texture
        return texture
    }

    private static let shader = """
    #include <metal_stdlib>
    using namespace metal;

    struct Stroke { float2 root; float4 shape; float4 color; };
    struct Frame { float4 stage; float4 word; };
    struct Point { float4 position [[position]]; float4 color; };

    constant int columns = \(FurField.columns);
    constant int rows = \(FurField.rows);
    constant float pitch = \(FurField.pitch);

    static float2 pushed(constant float2 *field, float2 at) {
        float2 cell = clamp(at / pitch, float2(0), float2(columns - 1.001, rows - 1.001));
        int2 low = int2(cell);
        float2 part = cell - float2(low);
        int index = low.y * columns + low.x;
        return mix(mix(field[index], field[index + 1], part.x),
                   mix(field[index + columns], field[index + columns + 1], part.x), part.y);
    }

    vertex Point fur_vertex(uint corner [[vertex_id]], uint which [[instance_id]],
                            constant Stroke *strokes [[buffer(0)]], constant Frame &frame [[buffer(1)]],
                            constant float2 *field [[buffer(2)]],
                            texture2d<float> before [[texture(0)]], texture2d<float> after [[texture(1)]]) {
        constexpr sampler linear(filter::linear, address::clamp_to_zero);
        Stroke stroke = strokes[which];
        float2 size = frame.stage.xy;
        float time = frame.stage.z, seed = stroke.shape.w;
        float grown = 1;
        if (frame.word.w > 0.5) {
            float2 uv = ((stroke.root - frame.word.yz) / frame.word.x + frame.word.yz) / size;
            float turn = clamp(frame.stage.w * 1.6 - seed * 0.6, 0.0, 1.0);
            float letter = mix(before.sample(linear, uv, level(0)).r, after.sample(linear, uv, level(0)).r, turn);
            grown = smoothstep(0.3, 0.75, letter);
        }
        float2 push = pushed(field, stroke.root);
        float angle = stroke.shape.x + 0.09 * sin(time * 1.1 + stroke.root.x * 0.022 + stroke.root.y * 0.03 + seed * 1.4);
        float2 along = normalize(float2(cos(angle), sin(angle)) + push * 1.25);
        float2 across = float2(-along.y, along.x);
        float reach = stroke.shape.y * grown;

        float t = float(corner / 2) / 3.0;
        float side = (corner & 1) ? 0.5 : -0.5;
        float taper = t < 0.1 ? 0.45 : (t < 0.4 ? 1.0 : (t < 0.8 ? 0.72 : 0.0));
        float bow = (seed - 0.5) * 0.28 * reach * t * t;
        float2 at = stroke.root + push * 6.0 + along * reach * (t - 0.35) + across * (bow + side * stroke.shape.z * taper * grown);

        Point point;
        point.position = float4(at.x / size.x * 2 - 1, 1 - at.y / size.y * 2, 0, 1);
        // Strokes bent over catch a little more light.
        point.color = float4(stroke.color.rgb * (0.94 + 0.12 * t + 0.1 * min(1.0, length(push))), 1);
        return point;
    }

    fragment float4 fur_fragment(Point point [[stage_in]]) { return point.color; }
    """
}

/// Where the strokes grow and what colour each is, the same every time.
private enum FurCoat {
    private struct Dice: RandomNumberGenerator {
        var state: UInt64
        mutating func next() -> UInt64 {
            state = state &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407
            var mixed = state
            mixed = (mixed ^ (mixed >> 30)) &* 0xBF58_476D_1CE4_E5B9
            return mixed ^ (mixed >> 27)
        }
        mutating func unit() -> Float { Float.random(in: 0..<1, using: &self) }
    }

    // From the shadows to the light: Lasso's blues, then the rope's straw.
    private static let ramp: [(at: Float, color: SIMD3<Float>)] = [
        (0.00, rgb(0x0F3A68)), (0.28, rgb(0x1B5A98)), (0.50, rgb(0x3F8FD6)), (0.70, rgb(0x8EC5F4)),
        (0.86, rgb(0xDDEBDD)), (1.00, rgb(0xFCE48C)),
    ]

    static func coat() -> [FurStroke] {
        var dice = Dice(state: 7)
        var strokes: [FurStroke] = []
        let width = Float(FeatureTipFur.size.width)
        while strokes.count < 24_000 {
            let root = SIMD2(dice.unit() * (width + 36) - 18, dice.unit() * 196 - 16)
            guard grows(at: root) else { continue }
            let shade = light(at: root) + (dice.unit() - 0.5) * 0.2
            let angle = flow(at: root) + (dice.unit() - 0.5) * 0.34
            let color = colour(shade) * (0.9 + 0.2 * dice.unit())
            strokes.append(FurStroke(root: root, shape: SIMD4(angle, 13 + 13 * dice.unit(), 1.0 + 1.3 * dice.unit(), dice.unit()),
                                     color: SIMD4(color, 1)))
        }
        // Flecks of bare paper, as chalk leaves.
        for _ in 0..<1_500 {
            let root = SIMD2(dice.unit() * width, dice.unit() * 150)
            guard grows(at: root + SIMD2(0, 8)) else { continue }
            strokes.append(FurStroke(root: root, shape: SIMD4(flow(at: root), 0.8 + 1.1 * dice.unit(), 0.5 + 0.4 * dice.unit(), dice.unit()),
                                     color: SIMD4(rgb(0xE4F0F7), 1)))
        }
        return strokes
    }

    /// Short strokes all over where a word can be; the shader grows the ones inside its letters.
    static func letters() -> [FurStroke] {
        var dice = Dice(state: 19)
        return (0..<26_000).map { _ in
            let root = SIMD2(40 + dice.unit() * 280, 28 + dice.unit() * 100)
            let shade = noise(root / 46)
            let color = simd_mix(rgb(0xFFFCE9), rgb(0xCFE5F6), SIMD3(repeating: min(1, max(0, shade * 1.5 - 0.3))))
            return FurStroke(root: root, shape: SIMD4(flow(at: root) + (dice.unit() - 0.5) * 0.5, 4.5 + 3.5 * dice.unit(),
                                                      1.0 + 0.8 * dice.unit(), dice.unit()),
                             color: SIMD4(color * (0.95 + 0.07 * dice.unit()), 1))
        }
    }

    /// Inside the bubble: a ragged lower edge that lifts toward the corners, and the tail.
    private static func grows(at point: SIMD2<Float>) -> Bool {
        let middle = (point.x - 180) / 180
        let edge = 143 - 7 * middle * middle + 5 * (noise(SIMD2(point.x / 17, 3)) - 0.5) * 2
        if point.y < edge { return true }
        let down = (point.y - edge) / (170 - edge)
        guard down < 1 else { return false }
        return point.x > 158 + 12 * down && point.x < 202 - 29 * down
    }

    /// Which way the fur lies: down and to the left, with a slow swirl.
    private static func flow(at point: SIMD2<Float>) -> Float {
        2.2 + (noise(point / 64 + SIMD2(9, 4)) - 0.5) * 1.5
    }

    /// Dark behind the word, light in the lower corners and the tail.
    private static func light(at point: SIMD2<Float>) -> Float {
        func glow(_ x: Float, _ y: Float, _ wide: Float, _ tall: Float) -> Float {
            let off = (point - SIMD2(x, y)) / SIMD2(wide, tall)
            return exp(-simd_dot(off, off))
        }
        // Streaks run with the fur.
        let along = SIMD2(cos(Float(2.2)), sin(Float(2.2))), across = SIMD2(-along.y, along.x)
        let streak = noise(SIMD2(simd_dot(point, along) / 46, simd_dot(point, across) / 17))
        let cloud = noise(point / 58 + SIMD2(2, 7))
        var value = 0.3 + 0.5 * (streak - 0.5) + 0.75 * (cloud - 0.5)
        value += 0.3 * glow(60, 10, 70, 40) * cloud * 1.6 - 0.4 * glow(184, 70, 148, 46)
        value += 0.75 * glow(14, 124, 56, 40) + 0.68 * glow(350, 112, 44, 36) + 0.3 * glow(10, 20, 40, 50)
        value += 0.4 * glow(176, 162, 26, 22) + 0.22 * glow(250, 140, 50, 22)
        return value
    }

    private static func colour(_ shade: Float) -> SIMD3<Float> {
        let shade = min(1, max(0, shade))
        guard let upper = ramp.firstIndex(where: { $0.at >= shade }), upper > 0 else { return ramp[0].color }
        let from = ramp[upper - 1], to = ramp[upper]
        return simd_mix(from.color, to.color, SIMD3(repeating: (shade - from.at) / (to.at - from.at)))
    }

    private static func rgb(_ hex: Int) -> SIMD3<Float> {
        SIMD3(Float((hex >> 16) & 0xFF), Float((hex >> 8) & 0xFF), Float(hex & 0xFF)) / 255
    }

    /// Smooth noise, 0 to 1.
    private static func noise(_ point: SIMD2<Float>) -> Float {
        func corner(_ x: Int, _ y: Int) -> Float {
            var mixed = UInt32(truncatingIfNeeded: x &* 374_761_393 &+ y &* 668_265_263)
            mixed = (mixed ^ (mixed >> 13)) &* 1_274_126_177
            return Float((mixed ^ (mixed >> 16)) & 0xFFFF) / 65_535
        }
        let x = Int(point.x.rounded(.down)), y = Int(point.y.rounded(.down))
        let part = SIMD2(point.x - Float(x), point.y - Float(y))
        let ease = part * part * (3 - 2 * part)
        let top = corner(x, y) + (corner(x + 1, y) - corner(x, y)) * ease.x
        let low = corner(x, y + 1) + (corner(x + 1, y + 1) - corner(x, y + 1)) * ease.x
        return top + (low - top) * ease.y
    }
}
