// Creates two original H.264 sample clips locally using macOS AVFoundation.
// Run from the project root: swift scripts/generate_samples.swift
import AVFoundation
import CoreGraphics
import CoreVideo
import Foundation

let width = 640
let height = 360
let frameRate = 24
let frameCount = 144
let outputDirectory = URL(fileURLWithPath: "data/origin", isDirectory: true)
try FileManager.default.createDirectory(at: outputDirectory, withIntermediateDirectories: true)

func generate(_ name: String, hue: CGFloat) throws {
    let output = outputDirectory.appendingPathComponent(name)
    if FileManager.default.fileExists(atPath: output.path) {
        throw NSError(domain: "Samples", code: 1, userInfo: [NSLocalizedDescriptionKey: "Refusing to overwrite \(output.path)"])
    }
    let writer = try AVAssetWriter(outputURL: output, fileType: .mp4)
    let settings: [String: Any] = [
        AVVideoCodecKey: AVVideoCodecType.h264,
        AVVideoWidthKey: width,
        AVVideoHeightKey: height,
        AVVideoCompressionPropertiesKey: [AVVideoAverageBitRateKey: 500_000]
    ]
    let input = AVAssetWriterInput(mediaType: .video, outputSettings: settings)
    input.expectsMediaDataInRealTime = false
    guard writer.canAdd(input) else { throw NSError(domain: "Samples", code: 2) }
    writer.add(input)
    let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [
        kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
        kCVPixelBufferWidthKey as String: width,
        kCVPixelBufferHeightKey as String: height,
        kCVPixelBufferCGImageCompatibilityKey as String: true,
        kCVPixelBufferCGBitmapContextCompatibilityKey as String: true
    ])
    guard writer.startWriting() else { throw writer.error ?? NSError(domain: "Samples", code: 3) }
    writer.startSession(atSourceTime: .zero)

    for index in 0..<frameCount {
        while !input.isReadyForMoreMediaData {
            if writer.status == .failed { throw writer.error ?? NSError(domain: "Samples", code: 4) }
            Thread.sleep(forTimeInterval: 0.005)
        }
        var maybeBuffer: CVPixelBuffer?
        guard let pool = adaptor.pixelBufferPool,
              CVPixelBufferPoolCreatePixelBuffer(nil, pool, &maybeBuffer) == kCVReturnSuccess,
              let buffer = maybeBuffer else { throw NSError(domain: "Samples", code: 5) }
        CVPixelBufferLockBaseAddress(buffer, [])
        guard let context = CGContext(data: CVPixelBufferGetBaseAddress(buffer), width: width, height: height,
                                      bitsPerComponent: 8, bytesPerRow: CVPixelBufferGetBytesPerRow(buffer),
                                      space: CGColorSpaceCreateDeviceRGB(),
                                      bitmapInfo: CGBitmapInfo.byteOrder32Little.rawValue | CGImageAlphaInfo.premultipliedFirst.rawValue)
        else { throw NSError(domain: "Samples", code: 6) }
        let progress = CGFloat(index) / CGFloat(frameCount - 1)
        context.setFillColor(red: 0.025 + hue * 0.04, green: 0.05, blue: 0.11 + hue * 0.04, alpha: 1)
        context.fill(CGRect(x: 0, y: 0, width: width, height: height))
        for ring in (1...6).reversed() {
            let radius = CGFloat(ring) * 47
            context.setStrokeColor(red: 0.19 + hue * 0.4, green: 0.49 + hue * 0.1, blue: 0.85 - hue * 0.3, alpha: 0.15)
            context.setLineWidth(1.5)
            context.strokeEllipse(in: CGRect(x: 320 - radius, y: 180 - radius, width: radius * 2, height: radius * 2))
        }
        let x = 80 + progress * 480
        let y = 180 + sin(progress * .pi * 4) * 85
        context.setFillColor(red: 0.25 + hue * 0.6, green: 0.8 - hue * 0.25, blue: 1.0 - hue * 0.55, alpha: 1)
        context.fillEllipse(in: CGRect(x: x - 18, y: y - 18, width: 36, height: 36))
        context.setFillColor(red: 1, green: 1, blue: 1, alpha: 0.15)
        context.fill(CGRect(x: 60, y: 30, width: 520, height: 5))
        context.setFillColor(red: 0.4 + hue * 0.5, green: 0.8, blue: 1 - hue * 0.4, alpha: 1)
        context.fill(CGRect(x: 60, y: 30, width: 520 * progress, height: 5))
        CVPixelBufferUnlockBaseAddress(buffer, [])
        guard adaptor.append(buffer, withPresentationTime: CMTime(value: Int64(index), timescale: Int32(frameRate)))
        else { throw writer.error ?? NSError(domain: "Samples", code: 7) }
    }
    input.markAsFinished()
    let complete = DispatchSemaphore(value: 0)
    writer.finishWriting { complete.signal() }
    complete.wait()
    guard writer.status == .completed else { throw writer.error ?? NSError(domain: "Samples", code: 8) }
    print("Created \(output.path)")
}

try generate("sample.mp4", hue: 0)
try generate("second.mp4", hue: 1)
