import Foundation
import IOBluetooth

// StarLaser Studio Bluetooth SPP bridge.
// macOS's /dev/cu.<device> node for Bluetooth Classic devices can open without a
// working RFCOMM session (known macOS issue), so the app talks to IOBluetooth's
// RFCOMM channel directly through this helper: stdin -> RFCOMM, RFCOMM -> stdout.
// Diagnostics go to stderr only; stdout is pure device bytes.

let bootTime = Date()
func logErr(_ s: String) {
    let t = String(format: "%.2f", Date().timeIntervalSince(bootTime))
    if let d = ("[bt-spp " + t + "] " + s + "\n").data(using: .utf8) { FileHandle.standardError.write(d) }
}

let argv = CommandLine.arguments
guard argv.count >= 2 else {
    logErr("usage: bt-spp-bridge <device-name-or-address> [rfcomm-channel]")
    exit(2)
}
let target = argv[1]
let channelID = UInt8(argv.count > 2 ? argv[2] : "1") ?? 1

final class Delegate: NSObject, IOBluetoothRFCOMMChannelDelegate {
    let out = FileHandle.standardOutput
    func rfcommChannelData(_ ch: IOBluetoothRFCOMMChannel!, data ptr: UnsafeMutableRawPointer!, length len: Int) {
        guard len > 0 else { return }
        logErr("rx \(len) bytes")
        out.write(Data(bytes: ptr, count: len))
    }
    func rfcommChannelClosed(_ ch: IOBluetoothRFCOMMChannel!) {
        logErr("channel closed by peer")
        exit(3)
    }
    func rfcommChannelOpenComplete(_ ch: IOBluetoothRFCOMMChannel!, status err: IOReturn) {}
    func rfcommChannelWriteComplete(_ ch: IOBluetoothRFCOMMChannel!, refcon: UnsafeMutableRawPointer!, status err: IOReturn) {}
}

func findDevice() -> IOBluetoothDevice? {
    let devices = (IOBluetoothDevice.pairedDevices() ?? []).compactMap { $0 as? IOBluetoothDevice }
    let t = target.lowercased()
    if let d = devices.first(where: { ($0.addressString ?? "").lowercased() == t }) { return d }
    if let d = devices.first(where: { ($0.name ?? "").lowercased() == t }) { return d }
    return devices.first(where: { ($0.name ?? "").lowercased().contains(t) })
}

func spin(_ seconds: Double, until cond: () -> Bool) -> Bool {
    let deadline = Date().addingTimeInterval(seconds)
    while Date() < deadline {
        if cond() { return true }
        RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.04))
    }
    return cond()
}

guard let dev = findDevice() else {
    logErr("paired Bluetooth device not found: \(target)")
    exit(4)
}
logErr("target=\(dev.name ?? "?") address=\(dev.addressString ?? "?")")

let delegate = Delegate()
var channel: IOBluetoothRFCOMMChannel? = nil
var opened = false

for attempt in 1...2 {
    if dev.isConnected() { dev.closeConnection(); _ = spin(1.5) { !dev.isConnected() } }
    let cr = dev.openConnection()
    logErr("attempt \(attempt): openConnection=\(cr)")
    guard spin(6.0, until: { dev.isConnected() }) else {
        logErr("bluetooth link did not connect")
        if attempt == 2 { break }
        continue
    }
    var ch: IOBluetoothRFCOMMChannel? = nil
    let r = dev.openRFCOMMChannelSync(&ch, withChannelID: channelID, delegate: delegate)
    logErr("attempt \(attempt): openRFCOMMChannel(\(channelID))=\(r)")
    if r == kIOReturnSuccess, let c = ch { channel = c; opened = true; break }
}

guard opened, let chan = channel else {
    logErr("could not open RFCOMM channel")
    exit(5)
}
// Let the RFCOMM open complete notification be delivered on the run loop before any write.
_ = spin(0.5) { false }
logErr("READY")

// stdin is read on a background queue; the bytes are queued and written to the RFCOMM
// channel on the main thread, which also runs the run loop that delivers RX callbacks.
final class WriteQueue {
    private let lock = NSLock()
    private var chunks: [Data] = []
    private var eof = false
    func push(_ d: Data) { lock.lock(); chunks.append(d); lock.unlock() }
    func markEOF() { lock.lock(); eof = true; lock.unlock() }
    func drain() -> ([Data], Bool) {
        lock.lock()
        let c = chunks; chunks.removeAll(keepingCapacity: true)
        let e = eof
        lock.unlock()
        return (c, e)
    }
}
let wq = WriteQueue()
DispatchQueue(label: "stdin").async {
    let fh = FileHandle.standardInput
    while true {
        let data = fh.availableData
        if data.isEmpty { break }
        wq.push(data)
    }
    wq.markEOF()
}

while true {
    let (chunks, eof) = wq.drain()
    for data in chunks {
        let bytes = [UInt8](data)
        let total = bytes.count
        var off = 0
        while off < total {
            let n = min(total - off, 480)
            let st = bytes.withUnsafeBytes { (buf: UnsafeRawBufferPointer) -> IOReturn in
                guard let base = buf.baseAddress else { return kIOReturnError }
                return chan.writeSync(UnsafeMutableRawPointer(mutating: base).advanced(by: off), length: UInt16(n))
            }
            if st != kIOReturnSuccess {
                logErr("write failed status=\(st)")
                exit(6)
            }
            logErr("tx \(n) bytes: \(data.prefix(60).reduce(into: "") { $0 += String(format: "%02x", $1) })")
            off += n
        }
    }
    if eof {
        // Give the device a moment to finish answering what was already written.
        _ = spin(0.4) { false }
        logErr("stdin closed")
        chan.close()
        exit(0)
    }
    RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.02))
}
