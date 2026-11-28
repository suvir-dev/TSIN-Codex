// Plays a WAV through the default output while recording the default input,
// then writes the recording as a mono float WAV. Used for speaker-to-mic
// loopback measurements on macOS.
// Build: swiftc -O scripts/loopback-recorder.swift -o <dir>/loopback-recorder
// Usage: loopback-recorder <play.wav> <recording.wav> [tailSeconds]
import AVFoundation
import Foundation

let arguments = CommandLine.arguments
guard arguments.count >= 3 else {
  FileHandle.standardError.write("usage: loopback-recorder <play.wav> <recording.wav> [tailSeconds]\n".data(using: .utf8)!)
  exit(2)
}
let playURL = URL(fileURLWithPath: arguments[1])
let outputURL = URL(fileURLWithPath: arguments[2])
let tailSeconds = arguments.count > 3 ? (Double(arguments[3]) ?? 1.0) : 1.0

var granted = false
switch AVCaptureDevice.authorizationStatus(for: .audio) {
case .authorized:
  granted = true
case .notDetermined:
  let wait = DispatchSemaphore(value: 0)
  AVCaptureDevice.requestAccess(for: .audio) { ok in
    granted = ok
    wait.signal()
  }
  wait.wait()
default:
  granted = false
}
guard granted else {
  FileHandle.standardError.write("Microphone access was not granted.\n".data(using: .utf8)!)
  exit(3)
}

let engine = AVAudioEngine()
let input = engine.inputNode
let inputFormat = input.inputFormat(forBus: 0)
let file = try AVAudioFile(forReading: playURL)
let player = AVAudioPlayerNode()
engine.attach(player)
engine.connect(player, to: engine.mainMixerNode, format: file.processingFormat)

var recorded: [Float] = []
let lock = NSLock()
input.installTap(onBus: 0, bufferSize: 4096, format: inputFormat) { buffer, _ in
  guard let channels = buffer.floatChannelData else { return }
  let count = Int(buffer.frameLength)
  lock.lock()
  recorded.append(contentsOf: UnsafeBufferPointer(start: channels[0], count: count))
  lock.unlock()
}
try engine.start()
Thread.sleep(forTimeInterval: 0.4)
let finished = DispatchSemaphore(value: 0)
player.scheduleFile(file, at: nil, completionCallbackType: .dataPlayedBack) { _ in finished.signal() }
player.play()
finished.wait()
Thread.sleep(forTimeInterval: tailSeconds)
input.removeTap(onBus: 0)
engine.stop()

lock.lock()
let samples = recorded
lock.unlock()
let sampleRate = UInt32(inputFormat.sampleRate)
var data = Data()
func append32(_ value: UInt32) { var v = value.littleEndian; data.append(Data(bytes: &v, count: 4)) }
func append16(_ value: UInt16) { var v = value.littleEndian; data.append(Data(bytes: &v, count: 2)) }
let byteCount = UInt32(samples.count * 4)
data.append("RIFF".data(using: .ascii)!)
append32(36 + byteCount)
data.append("WAVEfmt ".data(using: .ascii)!)
append32(16)
append16(3)
append16(1)
append32(sampleRate)
append32(sampleRate * 4)
append16(4)
append16(32)
data.append("data".data(using: .ascii)!)
append32(byteCount)
samples.withUnsafeBufferPointer { data.append(Data(buffer: $0)) }
try data.write(to: outputURL)
let peak = samples.reduce(Float(0)) { max($0, abs($1)) }
print("{\"sampleRate\": \(sampleRate), \"inputChannels\": \(inputFormat.channelCount), \"frames\": \(samples.count), \"peak\": \(peak)}")
