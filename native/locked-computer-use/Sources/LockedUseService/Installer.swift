import Foundation
import Security
import LockedUseCore

enum Installer {
  static func readRule(_ name: String) throws -> [String: Any] {
    var value: CFDictionary?
    guard AuthorizationRightGet(name, &value) == errSecSuccess, let value = value as? [String: Any] else {
      throw LockedUseError.unavailable("Cannot read the macOS authorization policy.")
    }
    return value
  }

  static func writeRule(_ name: String, _ value: [String: Any]) throws {
    var auth: AuthorizationRef?
    guard AuthorizationCreate(nil, nil, [], &auth) == errSecSuccess, let auth else {
      throw LockedUseError.unavailable("Cannot authorize installation.")
    }
    defer { AuthorizationFree(auth, []) }
    guard AuthorizationRightSet(auth, name, value as CFDictionary, nil, nil, nil) == errSecSuccess else {
      throw LockedUseError.unavailable("Cannot update the macOS authorization policy.")
    }
  }

  static func installed(_ config: Configuration) -> Bool {
    guard (try? config.verify(config.installedPlugin, identifier: "\(config.hostID).locked-use.authorization")) != nil,
          let rules = try? readRule("system.login.screensaver")["rule"] as? [String], rules.contains(config.rule),
          let mechanisms = try? readRule(config.rule)["mechanisms"] as? [String] else { return false }
    return mechanisms == ["\(config.pluginName):allow,privileged"]
  }

  static func perform(_ action: String, config: Configuration) throws {
    guard geteuid() == 0, action == "install" || action == "remove" else {
      throw LockedUseError.unavailable("Administrator permission is required.")
    }
    try config.verify(config.bundle.bundleURL, identifier: "\(config.hostID).locked-use")
    let fm = FileManager.default
    try fm.createDirectory(at: config.support, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    let attributes = try fm.attributesOfItem(atPath: config.support.path)
    guard attributes[.type] as? FileAttributeType == .typeDirectory,
          attributes[.ownerAccountID] as? Int == 0,
          (attributes[.posixPermissions] as? Int ?? 0) & 0o022 == 0 else {
      throw LockedUseError.unavailable("The installer directory is not protected.")
    }
    let lock = open(config.support.appendingPathComponent("installer.lock").path, O_CREAT | O_RDWR | O_NOFOLLOW, 0o600)
    guard lock >= 0 else { throw LockedUseError.unavailable("Cannot lock installation.") }
    defer { close(lock) }
    guard flock(lock, LOCK_EX | LOCK_NB) == 0 else { throw LockedUseError.unavailable("An installation is already running.") }
    defer { flock(lock, LOCK_UN) }

    let before = try readRule("system.login.screensaver")
    let after = try action == "install"
      ? AuthorizationPolicy.adding(config.rule, to: before)
      : AuthorizationPolicy.removing(config.rule, from: before)
    if action == "remove" {
      // Detach first. A removal failure can leave inert files, never a dangling login hook.
      try writeRule("system.login.screensaver", after)
      guard !(try readRule("system.login.screensaver")["rule"] as? [String] ?? []).contains(config.rule) else {
        throw LockedUseError.unavailable("The authorization rule could not be removed.")
      }
      var auth: AuthorizationRef?
      if AuthorizationCreate(nil, nil, [], &auth) == errSecSuccess, let auth {
        _ = AuthorizationRightRemove(auth, config.rule)
        AuthorizationFree(auth, [])
      }
      if fm.fileExists(atPath: config.installedPlugin.path) { try fm.removeItem(at: config.installedPlugin) }
      return
    }

    let source = config.bundle.bundleURL.appendingPathComponent("Contents/PlugIns/\(config.pluginName).bundle")
    try config.verify(source, identifier: "\(config.hostID).locked-use.authorization")
    let backup = config.support.appendingPathComponent("authorization-before-install.plist")
    if !fm.fileExists(atPath: backup.path) {
      try PropertyListSerialization.data(fromPropertyList: before, format: .xml, options: 0).write(to: backup, options: .atomic)
    }
    let destinationParent = config.installedPlugin.deletingLastPathComponent()
    try fm.createDirectory(at: destinationParent, withIntermediateDirectories: true)
    let stage = destinationParent.appendingPathComponent(".\(config.pluginName)-\(UUID().uuidString).bundle")
    let previous = config.support.appendingPathComponent("previous.bundle")
    try fm.copyItem(at: source, to: stage)
    defer { try? fm.removeItem(at: stage) }
    try config.verify(stage, identifier: "\(config.hostID).locked-use.authorization")
    let oldCustomRule = try? readRule(config.rule)
    var movedPrevious = false
    do {
      if fm.fileExists(atPath: previous.path) { throw LockedUseError.unavailable("A previous installation needs recovery before updating.") }
      if fm.fileExists(atPath: config.installedPlugin.path) {
        try config.verify(config.installedPlugin, identifier: "\(config.hostID).locked-use.authorization")
        try fm.moveItem(at: config.installedPlugin, to: previous)
        movedPrevious = true
      }
      try fm.moveItem(at: stage, to: config.installedPlugin)
      // This mechanism has no UI. The anonymous UI host cannot resolve trustd
      // when it validates the broker's signature on supported test systems.
      try writeRule(config.rule, ["class": "evaluate-mechanisms", "mechanisms": ["\(config.pluginName):allow,privileged"], "tries": 1, "shared": false])
      try writeRule("system.login.screensaver", after)
      guard installed(config) else { throw LockedUseError.unavailable("Installation verification failed.") }
    } catch {
      // Restore the policy before removing a referenced bundle. If restoration fails,
      // leave the signed bundle intact for recovery and propagate that error.
      try writeRule("system.login.screensaver", before)
      if let oldCustomRule { try writeRule(config.rule, oldCustomRule) }
      if movedPrevious {
        try? fm.removeItem(at: config.installedPlugin)
        try fm.moveItem(at: previous, to: config.installedPlugin)
      }
      throw error
    }
    if movedPrevious { try fm.removeItem(at: previous) }
  }
}
