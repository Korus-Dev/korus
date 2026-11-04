import AppKit
import Security
import LockedUseCore
import LockedUseIPC

struct Configuration {
  let bundle: Bundle
  let hostID: String
  let name: String
  let team: String
  var pluginName: String { "\(hostID).LockedUseAuthorization" }
  var rule: String { "\(hostID).locked-use.remote" }
  var installedPlugin: URL { URL(fileURLWithPath: "/Library/Security/SecurityAgentPlugins/\(pluginName).bundle") }
  var support: URL { URL(fileURLWithPath: "/Library/Application Support/\(hostID).locked-use") }
  var socket: String { "/tmp/\(hostID).locked-\(getuid()).sock" }
  var serviceRequirement: String { requirement(identifier: "\(hostID).locked-use") }
  var hostRequirement: String { requirement(identifier: hostID) }

  init(bundle: Bundle = .main) throws {
    guard let hostID = bundle.object(forInfoDictionaryKey: "LockedUseHostID") as? String,
          hostID.range(of: "^[A-Za-z0-9.-]{3,60}$", options: .regularExpression) != nil else {
      throw LockedUseError.unavailable("Locked Computer Use must run from its signed app bundle.")
    }
    self.bundle = bundle
    self.hostID = hostID
    name = bundle.object(forInfoDictionaryKey: "LockedUseProductName") as? String ?? "Computer Use"
    var code: SecStaticCode?
    var info: CFDictionary?
    guard SecStaticCodeCreateWithPath(bundle.bundleURL as CFURL, [], &code) == errSecSuccess,
          let code, SecCodeCopySigningInformation(code, SecCSFlags(rawValue: kSecCSSigningInformation), &info) == errSecSuccess,
          let team = (info as? [String: Any])?[kSecCodeInfoTeamIdentifier as String] as? String,
          team.range(of: "^[A-Z0-9]{10}$", options: .regularExpression) != nil else {
      throw LockedUseError.unavailable("Locked Computer Use requires a Developer ID signed build.")
    }
    self.team = team
  }

  func requirement(identifier: String) -> String {
    "anchor apple generic and certificate leaf[subject.OU] = \"\(team)\" and identifier \"\(identifier)\""
  }

  func verify(_ url: URL, identifier: String) throws {
    var code: SecStaticCode?
    var requirement: SecRequirement?
    guard SecStaticCodeCreateWithPath(url as CFURL, [], &code) == errSecSuccess,
          SecRequirementCreateWithString(self.requirement(identifier: identifier) as CFString, [], &requirement) == errSecSuccess,
          let code, let requirement,
          SecStaticCodeCheckValidity(code, SecCSFlags(rawValue: kSecCSStrictValidate | kSecCSCheckAllArchitectures), requirement) == errSecSuccess else {
      throw LockedUseError.unavailable("The Locked Computer Use component has an invalid signature.")
    }
  }

  func verifyHost() throws {
    guard getuid() != 0, lu_process_matches(getppid(), hostRequirement) else {
      throw LockedUseError.unavailable("Only the signed desktop app can start locked-session access.")
    }
  }
}

func screenLockState() -> Bool? {
  SessionLockState.read(CGSessionCopyCurrentDictionary() as? [String: Any])
}
func screenLocked() -> Bool { screenLockState() != false }

enum ScreenLock {
  private typealias Lock = @convention(c) () -> Int32
  private static let function: Lock? = {
    guard let library = dlopen("/System/Library/PrivateFrameworks/login.framework/Versions/A/login", RTLD_NOW),
          let symbol = dlsym(library, "SACLockScreenImmediate") else { return nil }
    return unsafeBitCast(symbol, to: Lock.self)
  }()
  static var available: Bool { function != nil }
  static func lock() { _ = function?() }
}
