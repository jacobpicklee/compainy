// What only AppKit and Foundation can do, for compAIny's server: see index.ts, which builds and
// starts this. One JSON object a line comes in on stdin, one answer a line goes out on stdout. It
// has no window, opens no port, and ends when the server does (stdin closes).
//
// Ported from mac-commander (internal/actions/ops/macos_darwin.m). Asking an app to quit through
// NSRunningApplication needs no permission, unlike an Apple event.
import AppKit
import Security

struct Failure: Error {
    let message: String
    init(_ message: String) { self.message = message }
}

typealias Fields = [String: Any]

let output = DispatchQueue(label: "output")

func send(_ fields: Fields) {
    guard var line = try? JSONSerialization.data(withJSONObject: fields, options: [.withoutEscapingSlashes]) else { return }
    line.append(10)
    output.sync {
        line.withUnsafeBytes { bytes in
            var sent = 0
            while sent < bytes.count {
                let count = write(1, bytes.baseAddress! + sent, bytes.count - sent)
                if count > 0 { sent += count } else if errno != EINTR { exit(0) }
            }
        }
    }
}

func text(_ fields: Fields, _ name: String) throws -> String {
    guard let value = fields[name] as? String, !value.isEmpty else { throw Failure("\(name) is missing.") }
    return value
}

/// Microseconds since 1970, as the server reads it too.
func started(_ pid: pid_t) -> Int64? {
    var info = kinfo_proc()
    var size = MemoryLayout<kinfo_proc>.stride
    var name: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, pid]
    guard sysctl(&name, 4, &info, &size, nil, 0) == 0, size > 0, info.kp_proc.p_stat != SZOMB else { return nil }
    let start = info.kp_proc.p_un.__p_starttime
    return Int64(start.tv_sec) * 1_000_000 + Int64(start.tv_usec)
}

/// The app that was meant, or nil when it's gone. A process id can be another program's by now.
func app(_ fields: Fields) throws -> NSRunningApplication? {
    guard let pid = (fields["pid"] as? NSNumber)?.int32Value, let start = (fields["startedUs"] as? NSNumber)?.int64Value else {
        throw Failure("pid and startedUs are missing.")
    }
    let bundleId = try text(fields, "bundleId")
    guard started(pid) == start, let found = NSRunningApplication(processIdentifier: pid) else { return nil }
    guard found.bundleIdentifier == bundleId else { throw Failure("That process isn't \(bundleId).") }
    return found
}

func apps() -> [Fields] {
    let front = NSWorkspace.shared.frontmostApplication?.processIdentifier
    return NSWorkspace.shared.runningApplications.compactMap { app in
        guard app.processIdentifier > 0, let start = started(app.processIdentifier) else { return nil }
        let kind = switch app.activationPolicy {
        case .regular: "app"
        case .accessory: "menu bar"
        default: "background"
        }
        return [
            "pid": app.processIdentifier, "startedUs": start, "bundleId": app.bundleIdentifier ?? NSNull(),
            "name": app.localizedName ?? app.bundleIdentifier ?? "", "kind": kind, "path": app.bundleURL?.path ?? NSNull(),
            "front": app.processIdentifier == front, "hidden": app.isHidden,
            "launchedAt": app.launchDate.map { Int64($0.timeIntervalSince1970 * 1000) } ?? start / 1000,
        ]
    }
}

/// Asks an app to quit and says whether it did. One with unsaved work asks its own question and
/// stays; nothing here answers it.
func stop(_ fields: Fields, force: Bool, _ done: @escaping (Result<Fields, Failure>) -> Void) throws {
    let begin = Date()
    guard let app = try app(fields) else { return done(.success(["state": "gone", "waitedMs": 0])) }
    let timeout = min(60, max(0.1, (fields["timeoutMs"] as? Double ?? 10_000) / 1000))
    let (pid, start) = (app.processIdentifier, started(app.processIdentifier))
    let asked = force ? app.forceTerminate() : app.terminate()
    func look() {
        let waited = Date().timeIntervalSince(begin)
        let state = started(pid) != start || start == nil ? "quit" : !asked ? "refused" : waited >= timeout ? "still running" : nil
        guard let state else { return DispatchQueue.main.asyncAfter(deadline: .now() + 0.1, execute: look) }
        done(.success(["state": state, "waitedMs": Int(waited * 1000)]))
    }
    look()
}

func launch(_ fields: Fields, _ done: @escaping (Result<Fields, Failure>) -> Void) throws {
    let bundleId = try text(fields, "bundleId")
    guard let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleId) else { throw Failure("No app with the id \(bundleId) is installed.") }
    let how = NSWorkspace.OpenConfiguration()
    how.activates = !(fields["background"] as? Bool ?? false)
    how.addsToRecentItems = false
    how.promptsUserIfNeeded = false
    NSWorkspace.shared.openApplication(at: url, configuration: how) { app, error in
        guard let app else { return done(.failure(Failure(error?.localizedDescription ?? "The app didn't open."))) }
        done(.success(["pid": app.processIdentifier, "startedUs": started(app.processIdentifier) ?? 0]))
    }
}

func trash(_ fields: Fields) throws -> Fields {
    // Made from the path as it is, so a link is moved itself and never what it points to.
    let url = URL(fileURLWithFileSystemRepresentation: try text(fields, "path"), isDirectory: false, relativeTo: nil)
    var to: NSURL?
    do {
        try FileManager.default.trashItem(at: url, resultingItemURL: &to)
    } catch {
        throw Failure(error.localizedDescription)
    }
    return ["path": to?.path ?? NSNull()]
}

/// Who signed a program or an app: the team, and whether it's Apple's own. Only the signature is
/// checked and not every page, so this is quick.
func signer(_ path: String) -> Fields {
    var fields: Fields = ["signed": false, "team": NSNull(), "platform": false, "apple": false]
    var code: SecStaticCode?
    guard SecStaticCodeCreateWithPath(URL(fileURLWithPath: path) as CFURL, [], &code) == errSecSuccess, let code else { return fields }
    var found: CFDictionary?
    if SecCodeCopySigningInformation(code, SecCSFlags(rawValue: kSecCSSigningInformation), &found) == errSecSuccess, let info = found as? [CFString: Any] {
        fields["signed"] = info[kSecCodeInfoIdentifier] != nil
        fields["team"] = info[kSecCodeInfoTeamIdentifier] as? String ?? NSNull()
        fields["platform"] = (info[kSecCodeInfoPlatformIdentifier] as? NSNumber)?.intValue ?? 0 != 0
    }
    var apple: SecRequirement?
    let light = SecCSFlags(rawValue: kSecCSDoNotValidateExecutable | kSecCSDoNotValidateResources)
    if SecRequirementCreateWithString("anchor apple" as CFString, [], &apple) == errSecSuccess {
        fields["apple"] = SecStaticCodeCheckValidity(code, light, apple) == errSecSuccess
    }
    return fields
}

func screen() -> Fields {
    let session = CGSessionCopyCurrentDictionary() as? Fields
    // Every kind of input: kCGAnyInputEventType.
    let idle = CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: CGEventType(rawValue: ~0)!)
    return ["locked": session.map { $0["CGSSessionScreenIsLocked"] as? Bool ?? false } ?? NSNull(), "idleSeconds": idle.isFinite && idle >= 0 ? idle : NSNull()]
}

func footprint() -> UInt64 {
    var info = task_vm_info_data_t()
    var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<natural_t>.size)
    let result = withUnsafeMutablePointer(to: &info) {
        $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count) }
    }
    return result == KERN_SUCCESS ? info.phys_footprint : 0
}

let slow = DispatchQueue(label: "files", qos: .userInitiated, attributes: .concurrent)

func handle(_ fields: Fields) {
    guard let id = fields["id"] as? Int else { return }
    let done: (Result<Fields, Failure>) -> Void = { result in
        switch result {
        case .success(let answer): send(["id": id, "answer": answer])
        case .failure(let failure): send(["id": id, "error": failure.message])
        }
    }
    /// Off the main thread: a big move or a slow disk must not hold up the rest.
    func away(_ work: @escaping () throws -> Fields) {
        slow.async {
            autoreleasepool {
                do { done(.success(try work())) } catch { done(.failure(error as? Failure ?? Failure("\(error)"))) }
            }
        }
    }
    do {
        switch fields["do"] as? String {
        case "hello": done(.success(["pid": getpid(), "footprint": footprint()]))
        case "apps": done(.success(["apps": apps()]))
        case "installed":
            let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: try text(fields, "bundleId"))
            done(.success(["path": url?.path ?? NSNull()]))
        case "quit": try stop(fields, force: false, done)
        case "force quit": try stop(fields, force: true, done)
        case "launch": try launch(fields, done)
        case "trash": away { try trash(fields) }
        case "signer":
            let path = try text(fields, "path")
            away { signer(path) }
        case "screen": done(.success(screen()))
        default: throw Failure("The helper doesn't know that.")
        }
    } catch {
        done(.failure(error as? Failure ?? Failure("\(error)")))
    }
}

signal(SIGPIPE, SIG_IGN)
Thread.detachNewThread {
    while let line = readLine() {
        guard let data = line.data(using: .utf8), let fields = try? JSONSerialization.jsonObject(with: data) as? Fields else { continue }
        // AppKit's list of running apps is only kept up to date on the main thread.
        DispatchQueue.main.async { autoreleasepool { handle(fields) } }
    }
    exit(0)
}
RunLoop.main.run()
